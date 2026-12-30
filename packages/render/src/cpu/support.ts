// Whether the CPU backend draws what a frame's commands ask for, asked before any of them is drawn:
// a view of both backends gives the GPU the rest. It must accept nothing the drawing leaves out, so
// the two change together: `supports` answers for CommandRunner's run (command-runner.ts),
// `runSupported` for its fillRun, `maskSupported` for its masks, and `chainRuns` for the chains
// `runChain` runs (filters.ts).
import type { Target } from "../backend.js";
import {
  CLEAR,
  COMPOSITE,
  type Commands,
  FILTER,
  HELD,
  HOLD_POP,
  HOLD_PUSH,
  LAYER_POP,
  LAYER_PUSH,
  operandMode,
  RUN,
  STENCIL_POP,
  STENCIL_PUSH,
} from "../commands.js";
import type { Filters } from "../filters.js";
import { type Geometries, samplesStage } from "../geometry.js";
import { ROW_FLOATS, type Rows } from "../rows.js";
import {
  DRAW,
  ERASE,
  KERNEL,
  MESH,
  MIRROR,
  NORMAL,
  PLANE,
  RADIAL_FILL,
  REPEAT,
  type SceneList,
  SMOOTH,
  SNAP,
} from "../scene.js";
import type { Textures } from "../textures.js";
import { type CommandRunner, drawsDirect } from "./command-runner.js";
import { chainRuns, emptyChain } from "./filters.js";
import { type LayerOutputs, OUTPUT_BYTES } from "./layer-outputs.js";
import { fits, readable, TEXTURE_SIDE, type TextureSources } from "./texture-sources.js";

/**
 * The widest or tallest target the raster kernel draws, in samples
 * (raster.zig's max_side): 8192 pixels at 4 samples a side. A draw's
 * samples are halved till its side fits, as for a GPU's texture limit
 * (the player's drawAlone, scene/snapshots.ts).
 */
export const TEXTURE_LIMIT = 32768;

/** How an entry reads its texture, which an entry of none says nothing by. */
const SAMPLING = SMOOTH | REPEAT | MIRROR;

/** Where a row holds the line its draws read their texture on, and a radial gradient's focal point. */
const ROW_LINE = 6;
const ROW_RADIAL = 7;

/**
 * Whether a frame's commands ask for no more than the backend draws, and
 * what drawing them takes besides: the textures whose owners must be asked
 * for their pixels first, and the bytes of its filtered layers.
 */
export class DrawSupport {
  /** Owners to ask for pixels only after the whole plan passed the feature probe. */
  readonly needed: number[] = [];
  /** Bytes the nonempty chains need together, counted before recovering any pixels. */
  outputBytes = 0;

  constructor(
    private readonly outputs: LayerOutputs,
    private readonly sources: TextureSources,
    private readonly runner: CommandRunner,
  ) {}

  /**
   * Whether it draws every command of a frame as the GPU does: CLEAR, of
   * the draw's own target alone; STENCIL_PUSH and STENCIL_POP, including
   * meshes, which a mask covers as fills, and advanced text,
   * which covers its ink alone, each pop after a push on the same target.
   * RUN draws normal blends, including drawTriangles meshes, planes this
   * backend drew and advanced text with its outlines, and in ERASE takes away
   * what its draws cover. It excludes shader fills.
   * It draws entries whose
   * geometries' arrays are held or whose geometries are gone (the GPU
   * draws nothing for those), and whose
   * textures, where they name any, are gone (nothing again) or hold bytes,
   * one colour or a ramp's record here: no host image, no floats. A line of
   * the lines' texture, as a gradient's ramp is, must be read on its own
   * line by its row (Rows.line), unsmoothed and at no vertex the stage's
   * pixel (TARGET_TEXEL), and a record must hold 1 to RAMP_STOPS stops; a
   * textured entry whose row holds a focal point
   * (Rows.radial) must be a radial gradient's (RADIAL_FILL), as which
   * program draws it is else its run's to say. LAYER_PUSH and LAYER_POP,
   * each pop after a push of its own, in any blend mode but a shader's
   * (KERNEL), and HOLD_PUSH, HOLD_POP and HELD, a held layer's content its
   * draws, masks and the held layers before it. COMPOSITE draws a kept
   * output from the stage's earlier frame. Filters run at one texel
   * per pixel (chainRuns). A layer halved to whole pixels must lie on
   * whole pixels. False for any other command or flag, a geometry whose
   * arrays are released or a texture with no CPU source. What it accepts the
   * kernel may still refuse whole, as it reads the arrays: a fill whose
   * colours are not half its positions, an input past its 48 MiB, memory
   * it runs out of, layers nested deeper than its memory holds; such a
   * draw is drawn as nothing and counted (refused).
   */
  supports(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters | null = null,
    target: Target | null = null,
  ): boolean {
    this.needed.length = 0;
    this.outputBytes = 0;
    const ops = commands.ops;
    const params = commands.params;
    // A draw that says none halves nothing, as the WebGL backend's filters take it.
    const pixel = target?.filterPixel ?? 1;
    // The masks pushed and not popped on each target open, the draw's first, and where each
    // layer's params are; and the held layers.
    const pushed = [0];
    const rects = [0];
    let holds = 0;
    let ahead = true;
    for (let k = 0; k < commands.length; k++) {
      const at = k * 4;
      const op = ops[at];
      if (op !== HOLD_PUSH) {
        ahead = false;
      }

      switch (op) {
        case CLEAR:
          if (pushed.length > 1) {
            return false;
          }

          break;
        case STENCIL_PUSH:
        case STENCIL_POP: {
          // A pop with no push before it is no planner's: the GPU's count would go below nothing.
          const top = pushed.length - 1;
          pushed[top] += op === STENCIL_PUSH ? 1 : -1;
          if (
            pushed[top] < 0 ||
            !this.maskSupported(scene, geometries, ops[at + 1], ops[at + 1] + ops[at + 2])
          ) {
            return false;
          }

          break;
        }

        case RUN:
          if (
            (ops[at + 3] !== NORMAL && ops[at + 3] !== ERASE) ||
            !this.runSupported(
              scene,
              rows,
              geometries,
              textures,
              ops[at + 1],
              ops[at + 1] + ops[at + 2],
            )
          ) {
            return false;
          }

          break;
        case LAYER_PUSH:
          if (drawsDirect(commands, k, scene, geometries, textures, this.runner.presenting)) {
            if (
              !this.runSupported(scene, rows, geometries, textures, ops[at + 5], ops[at + 5] + 1)
            ) {
              return false;
            }

            // Its run and its pop with it.
            k += 2;
            break;
          }

          pushed.push(0);
          rects.push(ops[at + 1]);
          break;
        case FILTER:
          if (
            pushed.length === 1 ||
            !onPixels(params, rects[rects.length - 1], pixel) ||
            !this.chainRuns(filters, ops[at + 1], textures, target, params, rects[rects.length - 1])
          ) {
            return false;
          }

          break;
        case LAYER_POP:
          if (pushed.length === 1 || ops[at + 1] >= KERNEL) {
            return false;
          }

          pushed.pop();
          rects.pop();
          break;
        case HOLD_PUSH: {
          // Before anything else, as the planner puts them, each of draws, masks and the held
          // layers before it, and of no filters.
          if (!ahead || !onPixels(params, ops[at + 1], pixel)) {
            return false;
          }

          let masks = 0;
          let end = k + 1;
          for (; end < commands.length && ops[end * 4] !== HOLD_POP; end++) {
            const op = ops[end * 4];
            const first = ops[end * 4 + 1];
            const last = first + ops[end * 4 + 2];
            if (op === RUN) {
              if (
                ops[end * 4 + 3] !== NORMAL ||
                !this.runSupported(scene, rows, geometries, textures, first, last)
              ) {
                return false;
              }
            } else if (op === STENCIL_PUSH || op === STENCIL_POP) {
              masks += op === STENCIL_PUSH ? 1 : -1;
              if (masks < 0 || !this.maskSupported(scene, geometries, first, last)) {
                return false;
              }
            } else if (
              op !== HELD ||
              ops[end * 4 + 1] >= holds ||
              operandMode(ops[end * 4 + 2]) >= KERNEL
            ) {
              return false;
            }
          }

          const chain = ops[end * 4 + 1];
          if (
            end === commands.length ||
            !this.chainRuns(filters, chain, textures, target, params, ops[at + 1])
          ) {
            return false;
          }

          holds++;
          k = end;
          break;
        }

        case COMPOSITE: {
          const p = ops[at + 1];
          const output = this.outputs.get(params[p + 4]);
          if (
            !output ||
            operandMode(ops[at + 2]) >= KERNEL ||
            !onPixels(params, p, pixel) ||
            output.width * pixel !== params[p + 2] ||
            output.height * pixel !== params[p + 3]
          ) {
            return false;
          }

          this.outputBytes += output.width * output.height * 4;
          break;
        }

        case HELD:
          if (ops[at + 1] >= holds || operandMode(ops[at + 2]) >= KERNEL) {
            return false;
          }

          break;
        default:
          return false;
      }
    }

    return true;
  }

  /**
   * Whether chain `chain` of `filters` runs on the CPU (chainRuns), in a
   * draw into a bitmap at a texel a pixel, whose filters run at its pixels
   * (`target`'s filterPixel its samples, at a unit a pixel).
   */
  private chainRuns(
    filters: Filters | null,
    chain: number,
    textures: Textures,
    target: Target | null,
    params: Float32Array,
    p: number,
  ): boolean {
    if (emptyChain(filters, chain)) {
      return true;
    }

    if (
      !filters ||
      !target ||
      !(chain >= 0 && chain + 1 < filters.chains.length) ||
      (target.planeUnits === undefined
        ? target.filterPixel !== target.pixel
        : target.filterPixel !== 1 ||
          !(target.planeUnits > 0 && target.planeUnits <= target.scale)) ||
      (!this.runner.presenting && target.scale !== target.pixel) ||
      target.resolution !== 1 ||
      !chainRuns(
        filters,
        chain,
        textures,
        this.needed,
        Math.fround(target.planeUnits ?? target.scale / target.pixel),
      )
    ) {
      return false;
    }

    // Even a tiny target can have a shadow many thousands of pixels away.
    // The full layer becomes an RGBA texture, however small its visible part.
    const w = params[p + 2] / target.filterPixel;
    const h = params[p + 3] / target.filterPixel;
    const side = Math.min(TEXTURE_SIDE, TEXTURE_LIMIT / target.filterPixel);
    this.outputBytes +=
      Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w <= side && h <= side
        ? w * h * 4
        : OUTPUT_BYTES;
    return true;
  }

  /**
   * Whether entries `first` up to `end`, a mask's, are covered as the GPU
   * covers them: by their triangles, as the fill program draws any of them
   * into the stencil whatever its texture and its sampling, a mesh's too.
   * Advanced text needs its outlines even here. A geometry whose arrays
   * its registry let go of must first be rebuilt.
   */
  private maskSupported(
    scene: SceneList,
    geometries: Geometries,
    first: number,
    end: number,
  ): boolean {
    for (let i = first; i < end; i++) {
      if (scene.kind[i] !== DRAW) {
        continue;
      }

      const id = scene.geometry[i];
      const data = geometries.get(id);
      if (data ? data.glyphs && !this.runner.outlines : geometries.holds(id)) {
        return false;
      }
    }

    return true;
  }

  /** Whether entries `first` up to `end` of a RUN are all drawn as `supports` says. */
  private runSupported(
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    first: number,
    end: number,
  ): boolean {
    for (let i = first; i < end; i++) {
      if (scene.kind[i] !== DRAW) {
        continue;
      }

      const sampler = scene.sampler[i];
      const mesh = (sampler & (MESH | PLANE)) !== 0;
      const allowed =
        sampler & PLANE ? PLANE : mesh ? MESH | REPEAT | SMOOTH : SNAP | SAMPLING | RADIAL_FILL;
      if (sampler & ~allowed) {
        return false;
      }

      const id = scene.geometry[i];
      const data = geometries.get(id);
      if (!data) {
        if (geometries.holds(id)) {
          return false;
        }

        continue;
      }

      if (mesh) {
        if (
          !data.depths ||
          data.depths.length * 2 !== data.positions.length ||
          data.texels?.length !== data.positions.length ||
          data.glyphs
        ) {
          return false;
        }
      } else if ((data.glyphs && !this.runner.outlines) || data.depths) {
        return false;
      }

      if (sampler & PLANE) {
        // Keeps and Textures number their entries independently.
        const output = this.outputs.get(scene.texture[i]);
        if (output === undefined) {
          return false;
        }

        if (output === null) {
          this.outputBytes = OUTPUT_BYTES;
        }

        continue;
      }

      const texture = scene.texture[i] < 0 ? null : textures.get(scene.texture[i]);
      if (!texture) {
        continue;
      }

      if (!fits(texture) || (mesh && texture.line !== undefined)) {
        return false;
      }
      if (!texture.pixels && texture.fill === null && texture.recover) {
        if (!this.sources.deferred(textures, scene.texture[i])) {
          this.needed.push(scene.texture[i]);
        }
      } else if (!readable(texture)) {
        return false;
      }

      // A row that holds a focal point is a radial gradient's to the radial fill program alone,
      // which draws a run with a radial gradient's fill in it: without the flag, the entry's
      // neighbours decide how the GPU reads it.
      const at = scene.row[i] * ROW_FLOATS;
      const along = rows.data[at + ROW_LINE];
      const focal = along < 0 ? 0 : Math.abs(rows.data[at + ROW_RADIAL]);
      if (focal > 0 && !(sampler & RADIAL_FILL)) {
        return false;
      }

      // A line is the kernel's as a texture of its own: the GPU's too only read on its own
      // line, texel by texel, a radial gradient's at a place (a least entry of 0 or more), and
      // never at the stage's pixel, which the GPU reads the lines' texture at, another's line.
      const line = texture.line;
      if (
        line !== undefined &&
        (sampler & SMOOTH ||
          Math.abs(along) !== line + 0.5 ||
          (focal > 0 && focal < 1) ||
          samplesStage(data))
      ) {
        return false;
      }
    }

    return true;
  }
}

/**
 * Whether the rectangle at params `from` lies on whole pixels of `pixel`
 * samples a side, which a filtered layer is halved to (planChain).
 */
function onPixels(params: Float32Array, from: number, pixel: number): boolean {
  return (
    pixel === 1 ||
    ((pixel === 2 || pixel === 4) &&
      params[from] % pixel === 0 &&
      params[from + 1] % pixel === 0 &&
      params[from + 2] % pixel === 0 &&
      params[from + 3] % pixel === 0)
  );
}
