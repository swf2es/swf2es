// A draw's filtered layers on the CPU: each drawn alone and its chain run over its pixels before
// the draw that composites it begins, as the kernel draws one target at a time. The textures they
// become are LayerOutputs' (layer-outputs.ts), the chains filters.ts'.
import type { RasterTexture } from "@swf2es/native/render";
import type { Target } from "../backend.js";
import { type Commands, FILTER, LAYER_POP, LAYER_PUSH } from "../commands.js";
import type { Filters } from "../filters.js";
import type { Geometries } from "../geometry.js";
import type { Rows } from "../rows.js";
import type { SceneList } from "../scene.js";
import type { Textures } from "../textures.js";
import { type CommandRunner, drawsDirect } from "./command-runner.js";
import { emptyChain } from "./filters.js";
import type { LayerOutputs } from "./layer-outputs.js";

/** Draws and filters the filtered layers of a draw that CommandRunner is set to. */
export class FilteredLayers {
  /**
   * The last draw's filtered layers whose chains ran, in its pixels: x, y,
   * width and height of each, a nested one's within its outer one's.
   */
  readonly rects: number[] = [];

  constructor(
    private readonly outputs: LayerOutputs,
    private readonly runner: CommandRunner,
  ) {}

  /**
   * The output of every filtered layer of the draw whose chain runs (the
   * held layers findHolds found, then the stage's commands from `from`): its
   * content drawn alone, resolved to the bitmap's pixels and filtered there
   * (filtered), held layers first, and a layer's under FILTER before the
   * layers it lies in, as the commands end them. False where a draw or a
   * filter was refused.
   */
  filterAll(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    from: number,
  ): boolean {
    const ops = commands.ops;
    for (let h = 0; h < this.runner.holds; h++) {
      const first = this.runner.holdFirst[h] as number;
      const end = this.runner.holdEnd[h] as number;
      const chain = ops[end * 4 + 1];
      this.outputs.held[h] = null;
      if (emptyChain(filters, chain)) {
        continue;
      }

      const output = this.filtered(
        commands,
        scene,
        rows,
        geometries,
        textures,
        filters,
        ops[first * 4 + 1],
        false,
        first + 1,
        end,
        chain,
      );
      if (!output) {
        return false;
      }

      this.outputs.held[h] = output;
    }

    const pushes: number[] = [];
    for (let k = from; k < commands.length; k++) {
      const at = k * 4;
      switch (ops[at]) {
        case LAYER_PUSH:
          if (drawsDirect(commands, k, scene, geometries, textures, this.runner.presenting)) {
            k += 2;
          } else {
            pushes.push(k);
          }

          break;
        case LAYER_POP: {
          const push = pushes.pop() as number;
          const keep = ops[at + 3];
          if (this.runner.presenting && keep >= 0) {
            this.outputs.keepLayer(keep, push);
          }

          break;
        }
        case FILTER: {
          const chain = ops[at + 1];
          const push = pushes[pushes.length - 1] as number;
          if (emptyChain(filters, chain)) {
            break;
          }

          const output = this.filtered(
            commands,
            scene,
            rows,
            geometries,
            textures,
            filters,
            ops[push * 4 + 1],
            (ops[push * 4 + 3] & 1) === 1,
            push + 1,
            k,
            chain,
          );
          if (!output) {
            return false;
          }

          this.outputs.setLayer(push, k, output);
          break;
        }
      }
    }

    return true;
  }

  /**
   * A filtered layer's output, as the WebGL backend's planChain makes it in
   * a draw at a texel a pixel: its content, commands `from` up to `end`,
   * drawn alone over its rectangle, params from `p`, at the draw's samples,
   * fresh or not, and halved to the bitmap's pixels as the draw's output is
   * (the kernel's resolve, each halving a half up); chain `chain` of
   * `filters` run over those at a unit a pixel by native's kernels, as
   * applyFilter runs them (runChain); as a texture of RGBA bytes, which a
   * layer then begins holding, a texel a pixel. Null where the kernel
   * refused the draw or a filter.
   */
  private filtered(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    p: number,
    fresh: boolean,
    from: number,
    end: number,
    chain: number,
  ): RasterTexture | null {
    const target = this.runner.target as Target;
    const params = commands.params;
    const n = target.filterPixel;
    const x = params[p];
    const y = params[p + 1];
    const width = params[p + 2];
    const height = params[p + 3];
    const w = width / n;
    const h = height / n;
    this.runner.beginLayer(x, y, width, height, fresh);
    this.runner.run(commands, scene, rows, geometries, textures, from, end);

    // How much of a layer that is no whole one the target cut off (plan.ts, layerParams).
    const cut = params[p + 6] < 0;
    const output = this.outputs.finish(
      filters,
      chain,
      textures,
      w,
      h,
      cut ? params[p + 4] / n : 0,
      cut ? params[p + 5] / n : 0,
    );
    // Inside a plane these are local supersampled texels. They give
    // no rectangle in the pixels the checking drawer compares.
    if (output && target.planeUnits === undefined) {
      this.rects.push(x / n, y / n, w, h);
    }

    return output;
  }
}
