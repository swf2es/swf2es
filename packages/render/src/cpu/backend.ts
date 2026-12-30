import {
  type RasterDestination,
  RasterKernel,
  type RasterKernelOptions,
  type RasterTexture,
} from "@swf2es/native/render";
import type { Backend, Target } from "../backend.js";
import { type Commands, FILTER, LAYER_POP, LAYER_PUSH } from "../commands.js";
import type { Filters } from "../filters.js";
import type { Geometries } from "../geometry.js";
import type { Keeps } from "../keeps.js";
import type { Rows } from "../rows.js";
import type { SceneList } from "../scene.js";
import type { Textures } from "../textures.js";
import { CommandRunner, drawsDirect } from "./command-runner.js";
import { emptyChain } from "./filters.js";
import { asRgba, LayerOutputs, OUTPUT_BYTES } from "./layer-outputs.js";
import { DrawSupport, TEXTURE_LIMIT } from "./support.js";
import { readable, TEXTURE_SIDE, TextureSources } from "./texture-sources.js";

/** An optional source-over destination. The caller owns its pixels.
 * `written` stays undefined where a regular snapshot comes back. */
interface Destination extends RasterDestination {
  written: boolean | undefined;
  /** Supply private scratch (empty to start) to reuse the snapshot buffer. */
  scratch?: Uint32Array;
}

export interface CpuBackendOptions extends RasterKernelOptions {
  /**
   * The largest target side it says it draws (Backend.textureLimit), in
   * samples: the kernel's 32768 by default. A view that draws on a GPU as
   * well passes the GPU's, so that a draw takes the same samples on either:
   * at SwiftShader's 8192, a bitmap of 2049 to 8192 pixels a side is drawn
   * at 2 samples on the GPU, and would be at 4 here. Never past 32768.
   */
  textureLimit?: number;
  /**
   * Whether it takes what the registries list as added and removed, as a
   * backend that alone draws a view's frames must (true by default); false
   * where the GPU takes them. In a shared view Textures.read borrows
   * pixels from their owners and Textures.share forwards removals.
   */
  drainsRegistries?: boolean;
}

/**
 * A backend that draws on the CPU (the CPU rasterizer's design, #1013):
 * BitmapData's draws in native's raster kernel (RasterKernel), a draw set
 * up once and drawn a band at a time, with the arithmetic of the WebGL
 * backend's fill program as SwiftShader computes it, from the same scene
 * list, rows and geometries. It draws CLEAR, and RUN of fills of one colour, of
 * textures of their own (bitmap fills, as SwiftShader's sampler reads
 * them) and of gradients, linear and radial, under their rows' transforms
 * and colour transforms, within the masks STENCIL_PUSH pushes and
 * STENCIL_POP pops: masks, scroll rectangles and a text's gutter, each a
 * mask's draws to the view (scene/masks.ts); and layers, LAYER_PUSH to
 * LAYER_POP, composited in every blend mode but a shader's, alpha masks
 * among them, a layer of one flat fill in a mode that blendsDirect drawn
 * straight onto what is below as the WebGL backend does (blendDirect), and
 * held layers (HOLD_PUSH, HELD), drawn where they are composited. Filters
 * run on resolved layers at one texel a pixel. Advanced text reads the
 * outlines uploaded for the draw, even as a stencil. `supports` says whether a
 * frame's commands ask for no more, and a draw whose commands ask for more
 * is drawn as nothing. A stage frame gives its resolved pixels to the host
 * through `takeFrame`.
 *
 * Textures and gradients' ramps it reads as its registry holds them
 * (texture-sources.ts), of which the kernel keeps copies. The instance let
 * go of (release), the copies go with it, and the next draw copies in what
 * it names from the registry.
 */
export class CpuBackend implements Backend {
  /** The CPU resolves a grid of samples supplied by the view, without multisampling. */
  samples = 1;
  private framePixels: Uint32Array | null = null;
  private frameClears = false;
  readonly lost = false;
  readonly stale = false;
  readonly textureLimit: number;
  /** Draws whose commands ask for more than it draws (`supports`), drawn as nothing. */
  unsupported = 0;
  /**
   * The pixels of the filtered layers whose chains ran, of every draw, a
   * nested one's counted once: the area the checking drawer allows its
   * outliers in (docs/cpu-raster.md, section 5).
   */
  filteredPixels = 0;
  /**
   * The last draw's filtered layers whose chains ran, in its pixels: x, y,
   * width and height of each, a nested one's within its outer one's.
   */
  readonly filteredRects: number[] = [];
  /**
   * Draws the kernel could not take, drawn as nothing: past its limits, or
   * out of memory, as a draw is whose textures are more than its instance's
   * 128 MiB together (one past some 30 million texels, or several that
   * large), which a GPU with the memory draws.
   */
  refused = 0;
  private width = 0;
  private height = 0;
  private readonly kernel: RasterKernel;
  private readonly outputs: LayerOutputs;
  private readonly sources: TextureSources;
  private readonly runner: CommandRunner;
  private readonly support: DrawSupport;
  private readonly drains: boolean;

  /** The raster kernel's options among `options`: SwiftShader's 4 sub-pixel bits by default. */
  constructor(options: CpuBackendOptions = {}) {
    const { textureLimit = TEXTURE_LIMIT, drainsRegistries = true, ...kernel } = options;
    if (!Number.isInteger(textureLimit) || textureLimit < 1 || textureLimit > TEXTURE_LIMIT) {
      throw new RangeError(`texture limit ${textureLimit} is not from 1 to ${TEXTURE_LIMIT}`);
    }

    this.textureLimit = textureLimit;
    this.drains = drainsRegistries;
    this.kernel = new RasterKernel(kernel);
    this.outputs = new LayerOutputs(this.kernel);
    this.sources = new TextureSources(this.kernel, drainsRegistries);
    this.runner = new CommandRunner(this.kernel, this.outputs, this.sources);
    this.support = new DrawSupport(this.outputs, this.sources, this.runner);
  }

  /** A shared view needs the GPU to take the registry lists. */
  get drainsRegistries(): boolean {
    return this.drains;
  }

  /** A failed raster draw can leave the filter instance or shared buffers to release when idle. */
  get held(): boolean {
    return this.kernel.held || this.outputs.hasStorage || this.kernel.sharedBytes > 0;
  }

  /** The bytes of the textures' copies the kernel's instance holds. */
  get textureBytes(): number {
    return this.kernel.textureBytes;
  }

  /** How many times a texture's pixels were copied into the kernel's instance. */
  get textureCopies(): number {
    return this.kernel.textureCopies;
  }

  /** How many bands the kernel's threads drew (RasterKernelOptions.threads). */
  get threadBands(): number {
    return this.kernel.threadBands;
  }

  /** How many threads draw bands besides the caller's: those started that have loaded. */
  get threads(): number {
    return this.kernel.threads;
  }

  /** The kernel's threads started ahead of the first large draw: how many loaded (RasterKernel.startThreads). */
  startThreads(): Promise<number> {
    return this.kernel.startThreads();
  }

  /**
   * The kernel's instance let go of, and its memory with it, for the next
   * draw to make another: what holds the backend calls it once draws stop
   * coming, as the player lets its draw kernel go once idle.
   */
  release(): void {
    this.framePixels = null;
    this.outputs.release();
    this.runner.outlines = null;
    this.runner.segments = 0;
    this.sources.release();
    this.kernel.release();
  }

  get targetWidth(): number {
    return this.width;
  }

  get targetHeight(): number {
    return this.height;
  }

  /** The target's size in samples, including the host's supersampling grid. */
  resize(width: number, height: number): void {
    this.framePixels = null;
    this.width = width;
    this.height = height;
  }

  /** Never stale, so frames never wait on it. */
  resume(): boolean {
    return true;
  }

  /** Nothing of it is ever lost: nothing to make again, and no geometry to give back. */
  restore(_geometries: Geometries): void {}

  /** Never called: what it draws on is never lost, so no listener is kept. */
  onRestore(_listener: () => void): void {}

  /**
   * Take ownership of the last stage frame, top-down premultiplied ARGB.
   * Null after a failed draw, resize, release or an earlier take.
   */
  takeFrame(opaque = false): Uint32Array | null {
    const pixels = this.framePixels;
    this.framePixels = null;
    // Erase and alpha need the real alpha for later blends. Only the
    // final copy to an opaque surface discards it, as on a WebGL canvas.
    if (pixels && opaque && this.frameClears) {
      for (let i = 0; i < pixels.length; i++) {
        pixels[i] |= 0xff000000;
      }
    }

    return pixels;
  }

  /** Resolve the stage's sample grid in bands, as for a bitmap draw. */
  execute(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
  ): void {
    this.framePixels = null;
    this.frameClears = commands.clearsTarget;
    if (this.drains) {
      this.outputs.use(keeps);
    }

    this.runner.presenting = true;
    try {
      const { pixel, width, height } = target;
      const n =
        (pixel === 2 || pixel === 4) && width % pixel === 0 && height % pixel === 0 ? pixel : 1;
      if (
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width < 1 ||
        height < 1 ||
        Math.max(width, height) > this.textureLimit ||
        (width / n) * (height / n) * 4 > OUTPUT_BYTES
      ) {
        this.filteredRects.length = 0;
        this.take(geometries, textures, keeps);
        this.refused++;
        return;
      }

      this.framePixels = this.trySnapshotArgb(
        commands,
        scene,
        rows,
        geometries,
        textures,
        filters,
        keeps,
        target,
        width / n,
        height / n,
        n,
      );
    } finally {
      this.runner.presenting = false;
      // The view marked this frame's layers for reuse before the draw.
      // On failure their pixels may still be the previous frame's.
      if (!this.framePixels) {
        this.outputs.forgetKept();
      }
    }
  }

  /**
   * Whether it draws every command of a frame as the GPU does
   * (DrawSupport.supports). What it accepts the kernel may still refuse
   * whole, drawn as nothing and counted (refused).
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
    return this.support.supports(commands, scene, rows, geometries, textures, filters, target);
  }

  /**
   * The commands drawn at `samples` times the size of a `width` by `height`
   * bitmap a side, halved till a sample a pixel: premultiplied RGBA bytes, a
   * row at a time from the top, as Backend's snapshot gives them.
   */
  snapshot(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): Uint8Array {
    const words = this.snapshotArgb(
      commands,
      scene,
      rows,
      geometries,
      textures,
      filters,
      keeps,
      target,
      width,
      height,
      samples,
    );
    return asRgba(words);
  }

  /**
   * The commands drawn as `snapshot` draws them, as the kernel writes them:
   * premultiplied ARGB words, as BitmapData holds its pixels, with no swap
   * to RGBA and back. Clear where `supports` refuses the commands, or the
   * kernel the draw, each counted (unsupported, refused).
   */
  snapshotArgb(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): Uint32Array {
    const pixels = this.trySnapshotArgb(
      commands,
      scene,
      rows,
      geometries,
      textures,
      filters,
      keeps,
      target,
      width,
      height,
      samples,
    );
    return pixels ?? new Uint32Array(Math.max(0, width) * Math.max(0, height));
  }

  /**
   * As snapshotArgb, but null on refusal so a shared view can use its GPU.
   * If given a destination, try to composite over it in the kernel. On
   * success return its pixels and say whether any were written. Otherwise
   * return the snapshot for the caller to composite as usual.
   */
  trySnapshotArgb(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
    over?: Destination,
  ): Uint32Array | null {
    if (over) {
      over.written = undefined;
    }
    this.filteredRects.length = 0;
    this.take(geometries, textures, keeps);
    if (width <= 0 || height <= 0) {
      return new Uint32Array(0);
    }

    const result = this.snapshotResult(
      commands,
      scene,
      rows,
      geometries,
      textures,
      filters,
      target,
      width,
      height,
      samples,
      over,
    );
    if (result === undefined) {
      this.unsupported++;
      return null;
    }
    if (result === null) {
      this.refused++;
    }

    return result;
  }

  /** A plane is a pass of a larger draw. Leave counting an unsupported
   * source (undefined) or a refusal (null) to that draw. */
  private snapshotResult(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    target: Target,
    width: number,
    height: number,
    samples: number,
    over?: Destination,
  ): Uint32Array | null | undefined {
    try {
      if (!this.support.supports(commands, scene, rows, geometries, textures, filters, target)) {
        return undefined;
      }

      if (this.support.outputBytes >= OUTPUT_BYTES) {
        return null;
      }

      // Only now may a source trigger a GPU readback. A later feature
      // sending the draw to WebGL must leave earlier sources there.
      for (const id of this.support.needed) {
        const texture = textures.read(id);
        if (!texture || !readable(texture)) {
          return undefined;
        }
      }

      this.sources.beginDraw(textures);
      return this.drawArgb(
        commands,
        scene,
        rows,
        geometries,
        textures,
        filters,
        target,
        width,
        height,
        samples,
        over,
      );
    } catch (error) {
      // The walk or the destination allocation can fail after begin and
      // before finish has a chance to release the geometry and textures.
      this.kernel.cancel();
      throw error;
    } finally {
      // There may never be another draw to replace a filtered layer or
      // drain the registry's removals. Drop these references even on refusal.
      this.runner.endDraw();
      this.outputs.endDraw();
      this.sources.endDraw(textures);
    }
  }

  private drawArgb(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    target: Target,
    width: number,
    height: number,
    samples: number,
    over?: Destination,
  ): Uint32Array | null {
    const kernel = this.kernel;
    const runner = this.runner;
    runner.setDraw(target, width, height, samples);
    // The held layers, ahead of the rest, drawn where they are composited (HELD).
    const from = runner.findHolds(commands);

    // The filtered layers whose chains run, each drawn and filtered first, as the GPU's are.
    if (!this.filterAll(commands, scene, rows, geometries, textures, filters, runner.holds, from)) {
      return null;
    }

    // The draw's own target first, a layer the target's size to the WebGL backend (`canvas`).
    runner.beginTarget(commands.opaqueStage);
    runner.run(commands, scene, rows, geometries, textures, from, commands.length);
    // Every source, including the destination itself, is taken by
    // the kernel before any of the store's pixels can be overwritten.
    let pixels: Uint32Array | undefined;
    if (over) {
      const written = kernel.tryOver(over);
      if (written !== null) {
        over.written = written;
        pixels = over.readable;
      }
    }
    let drawn = true;
    if (!pixels) {
      const size = width * height;
      if (over?.scratch) {
        if (over.scratch.length < size) {
          over.scratch = new Uint32Array(size);
        }

        pixels = over.scratch.length === size ? over.scratch : over.scratch.subarray(0, size);
      } else {
        pixels = new Uint32Array(size);
      }

      drawn = kernel.finish(pixels);
    }
    this.filteredPixels += this.outputs.coveredPixels(this.filteredRects, width, height);
    return drawn ? pixels : null;
  }

  /**
   * The output of every filtered layer of the draw whose chain runs (its
   * holds `holds` held layers, the stage's commands from `from`): its
   * content drawn alone, resolved to the bitmap's pixels and filtered there
   * (filtered), held layers first, and a layer's under FILTER before the
   * layers it lies in, as the commands end them. False where a draw or a
   * filter was refused.
   */
  private filterAll(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    holds: number,
    from: number,
  ): boolean {
    const ops = commands.ops;
    for (let h = 0; h < holds; h++) {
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
      this.filteredRects.push(x / n, y / n, w, h);
    }

    return output;
  }

  /** Not drawn into a texture, which it holds none of: the caller composites a snapshot. */
  drawIntoTexture(
    _commands: Commands,
    _scene: SceneList,
    _rows: Rows,
    geometries: Geometries,
    textures: Textures,
    _filters: Filters,
    keeps: Keeps,
    _target: Target,
    _width: number,
    _height: number,
    _samples: number,
    _id: number,
    _x: number,
    _y: number,
    _opaque: boolean,
    _margin?: number,
  ): boolean {
    this.take(geometries, textures, keeps);
    return false;
  }

  /** Its textures are the registry's pixels, which whoever set them holds: none are read from it. */
  readTexture(_id: number, _width: number, _height: number): Uint8Array | null {
    return null;
  }

  readTextures(): null {
    return null;
  }

  fillTexture(
    _textures: Textures,
    _id: number,
    _x: number,
    _y: number,
    _width: number,
    _height: number,
    _pixel: number,
  ): boolean {
    return false;
  }

  copyTexture(
    _textures: Textures,
    _from: number,
    _x: number,
    _y: number,
    _width: number,
    _height: number,
    _to: number,
    _dx: number,
    _dy: number,
  ): boolean {
    return false;
  }

  /** Draw the object in its own space. The outer pass samples this
   * bitmap through its projected quad, possibly on later frames too. */
  drawPlane(
    keep: number,
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): void {
    this.take(geometries, textures, keeps);
    // In a shared view only WebGL owns the plane. Leave the entire
    // draw to it instead of reading back the plane through a texture id.
    if (!this.drains || !keeps.holds(keep)) {
      return;
    }

    if (
      !this.outputs.beginPlane(keeps, keep, width, height) ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      height < 1 ||
      (samples !== 1 && samples !== 2 && samples !== 4) ||
      Math.max(width, height) > TEXTURE_SIDE ||
      Math.max(width, height) * samples > this.textureLimit
    ) {
      this.outputs.setPlane(keep, null, width, height);
      return;
    }

    this.filteredRects.length = 0;
    const pixels = this.snapshotResult(
      commands,
      scene,
      rows,
      geometries,
      textures,
      filters,
      target,
      width,
      height,
      samples,
    );
    if (pixels !== undefined) {
      this.outputs.setPlane(keep, pixels, width, height);
    }
  }

  /** The player's current outlines. The kernel copies just those used by each draw. */
  uploadOutlines(data: Float32Array, count: number, _epoch: number): void {
    this.runner.outlines = count > 0 ? data : null;
    this.runner.segments = count;
  }

  /** The kernel's instance let go of, and its memory with it, as `release` lets it go. */
  destroy(): void {
    this.release();
    this.sources.forget();
    this.kernel.dispose();
  }

  /**
   * What the registries added, changed and removed since a backend last
   * looked, taken: the CPU reads a geometry's arrays from its registry as it
   * draws, and keeps no copy to update; a texture's pixels it reads there
   * too, the kernel's copy of them made again for one set since, and let go
   * of for one removed. Unless another backend takes them.
   */
  private take(geometries: Geometries, textures: Textures, keeps: Keeps): void {
    this.sources.follow(textures);

    // A companion CPU backend sees writes by version and removals through
    // Textures.share. Only the GPU may empty the lists the stage will use.
    if (!this.drains) {
      geometries.compactChanges();
      textures.compactChanges();
      keeps.compactChanges();
      return;
    }

    this.outputs.take(keeps);

    geometries.added.length = 0;
    geometries.updated.length = 0;
    geometries.flattened.length = 0;
    geometries.removed.length = 0;
    // Removed first: an id let go of and given to another texture since is in both lists.
    const removed = textures.removed;
    for (let k = 0; k < removed.length; k++) {
      this.sources.drop(removed[k]);
    }

    removed.length = 0;
    textures.pending.length = 0;
    keeps.removed.length = 0;
  }

  /** A texture let go of by either a shared registry or the CPU's own. */
  dropTexture(id: number): void {
    this.sources.drop(id);
  }
}
