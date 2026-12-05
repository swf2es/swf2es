import { RASTER_SNAP, RasterKernel, type RasterKernelOptions } from "@swf2es/native/render";
import type { Backend, Target } from "../backend.js";
import { CLEAR, type Commands, RUN } from "../commands.js";
import type { Filters } from "../filters.js";
import { type Geometries, samplesStage } from "../geometry.js";
import type { Keeps } from "../keeps.js";
import type { Rows } from "../rows.js";
import { DRAW, NORMAL, type SceneList, SNAP } from "../scene.js";
import type { Textures } from "../textures.js";

/**
 * The widest or tallest target the raster kernel draws, in samples
 * (raster.zig's max_side): 8192 pixels at 4 samples a side. A draw's
 * samples are halved till its side fits, as for a GPU's texture limit
 * (RenderView's drawAlone).
 */
const TEXTURE_LIMIT = 32768;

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
   * where another backend of the same view takes them.
   */
  drainsRegistries?: boolean;
}

/**
 * A backend that draws on the CPU (the CPU rasterizer's design, #1013):
 * BitmapData's draws in native's raster kernel (RasterKernel), one call
 * into it a draw, with the arithmetic of the WebGL backend's fill program
 * as SwiftShader computes it, from the same scene list, rows and
 * geometries. It draws CLEAR, and RUN of untextured fills under their
 * rows' transforms and colour transforms; `supports` says whether a
 * frame's commands ask for no more, and a draw whose commands ask for more
 * is drawn as nothing. It draws no stage frames, holds no textures and
 * never loses what it draws on.
 */
export class CpuBackend implements Backend {
  /** The stage's samples a pixel, which no frame of its own is drawn with yet (execute). */
  samples = 1;
  readonly lost = false;
  readonly stale = false;
  readonly textureLimit: number;
  /** Draws whose commands ask for more than it draws (`supports`), drawn as nothing. */
  unsupported = 0;
  /** Draws the kernel could not take, out of memory or past its limits, drawn as nothing. */
  refused = 0;
  private width = 0;
  private height = 0;
  private readonly kernel: RasterKernel;
  private readonly drains: boolean;
  /** The fill program's uView for the draw begun, as the WebGL backend's drawInto sets it. */
  private readonly view = new Float32Array(4);
  private unit = 1;
  private drawWidth = 0;
  private drawHeight = 0;
  private drawSamples = 1;

  /** The raster kernel's options among `options`: SwiftShader's 4 sub-pixel bits by default. */
  constructor(options: CpuBackendOptions = {}) {
    const { textureLimit = TEXTURE_LIMIT, drainsRegistries = true, ...kernel } = options;
    if (!Number.isInteger(textureLimit) || textureLimit < 1 || textureLimit > TEXTURE_LIMIT) {
      throw new RangeError(`texture limit ${textureLimit} is not from 1 to ${TEXTURE_LIMIT}`);
    }

    this.textureLimit = textureLimit;
    this.drains = drainsRegistries;
    this.kernel = new RasterKernel(kernel);
  }

  /** Whether the kernel holds an instance, with its memory, which a draw makes as it needs one. */
  get held(): boolean {
    return this.kernel.held;
  }

  /**
   * The kernel's instance let go of, and its memory with it, for the next
   * draw to make another: what holds the backend calls it once draws stop
   * coming, as the player lets its draw kernel go once idle.
   */
  release(): void {
    this.kernel.release();
  }

  get targetWidth(): number {
    return this.width;
  }

  get targetHeight(): number {
    return this.height;
  }

  /** Kept for the stage's frames, which are drawn nowhere yet: no canvas holds them smaller. */
  resize(width: number, height: number): void {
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
   * A stage's frame: presented nowhere, as it draws BitmapData's draws
   * alone so far. What the registries added and removed is taken, as a
   * frame on the GPU takes it, so that their lists do not grow.
   */
  execute(
    _commands: Commands,
    _scene: SceneList,
    _rows: Rows,
    geometries: Geometries,
    textures: Textures,
    _filters: Filters,
    keeps: Keeps,
    _target: Target,
  ): void {
    this.take(geometries, textures, keeps);
  }

  /**
   * Whether it draws every command of a frame as the GPU does: CLEAR, and
   * RUN in the normal blend of entries that sample no texture, are no
   * mesh, plane, shader fill, radial gradient or advanced text, nor
   * sample the stage's pixel, and whose geometries' arrays are held or
   * whose geometries are gone (the GPU draws nothing for those). False for
   * any other command or flag, and for a geometry whose arrays its registry
   * let go of once a GPU copied them (Geometries.release). What it accepts
   * the kernel may still refuse whole, as it reads the arrays: a fill whose
   * colours are not half its positions, an input past its 48 MiB, memory
   * it runs out of; such a draw is drawn as nothing and counted (refused).
   */
  supports(commands: Commands, scene: SceneList, geometries: Geometries): boolean {
    const ops = commands.ops;
    for (let k = 0; k < commands.length; k++) {
      const at = k * 4;
      switch (ops[at]) {
        case CLEAR:
          break;
        case RUN:
          if (
            ops[at + 3] !== NORMAL ||
            !runSupported(scene, geometries, ops[at + 1], ops[at + 1] + ops[at + 2])
          ) {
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
    const bytes = new Uint8Array(words.length * 4);
    for (let i = 0, at = 0; i < words.length; i++, at += 4) {
      const pixel = words[i];
      bytes[at] = pixel >>> 16;
      bytes[at + 1] = pixel >>> 8;
      bytes[at + 2] = pixel;
      bytes[at + 3] = pixel >>> 24;
    }

    return bytes;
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
    _filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): Uint32Array {
    this.take(geometries, textures, keeps);
    const pixels = new Uint32Array(Math.max(0, width) * Math.max(0, height));
    if (pixels.length === 0) {
      return pixels;
    }

    if (!this.supports(commands, scene, geometries)) {
      this.unsupported++;
      return pixels;
    }

    // The view the WebGL backend's drawInto sets for a draw's layer, the target's size, its
    // corner the stage's origin moved by the target's x and y. The target is the draw's samples,
    // `width` by `height` times `samples` (drawAlone), which the kernel's grid is too.
    const view = this.view;
    view[0] = (2 * target.scale) / target.width;
    view[1] = (2 * target.scale) / target.height;
    view[2] = -1 + (2 * target.x) / target.width;
    view[3] = -(1 - (2 * target.y) / target.height);
    this.unit = target.scale / target.pixel;
    this.drawWidth = width;
    this.drawHeight = height;
    this.drawSamples = samples;

    const kernel = this.kernel;
    const ops = commands.ops;
    const params = commands.params;
    this.begin(0);
    for (let k = 0; k < commands.length; k++) {
      const at = k * 4;
      if (ops[at] === CLEAR) {
        // The whole target, as nothing is scissored or masked yet: what was drawn before goes.
        const from = ops[at + 1];
        this.begin(
          ((byteOf(params[from + 3]) << 24) |
            (byteOf(params[from]) << 16) |
            (byteOf(params[from + 1]) << 8) |
            byteOf(params[from + 2])) >>>
            0,
        );
        continue;
      }

      // RUN: entries the GPU draws nothing for left out as it leaves them out (drawEntries).
      for (let i = ops[at + 1], end = i + ops[at + 2]; i < end; i++) {
        const data = scene.kind[i] === DRAW ? geometries.get(scene.geometry[i]) : null;
        if (data) {
          const flags = scene.sampler[i] & SNAP ? RASTER_SNAP : 0;
          kernel.fill(data.positions, data.colors, data.indices, rows.data, scene.row[i], flags);
        }
      }
    }

    if (!kernel.finish(pixels)) {
      this.refused++;
    }

    return pixels;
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

  /** It holds no textures to read. */
  readTexture(_id: number, _width: number, _height: number): Uint8Array | null {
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

  /** A 3D object's bitmap is never drawn: PLANE, which would composite it, is not supported. */
  drawPlane(
    _keep: number,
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
  ): void {
    this.take(geometries, textures, keeps);
  }

  /** Not kept: advanced text, which reads them, is not supported. */
  uploadOutlines(_data: Float32Array, _count: number, _epoch: number): void {}

  /** The kernel's instance let go of, and its memory with it, as `release` lets it go. */
  destroy(): void {
    this.release();
  }

  /**
   * What the registries added, changed and removed since a backend last
   * looked, taken: the CPU reads a geometry's arrays from its registry as it
   * draws, and keeps no copy to update. Unless another backend takes them.
   */
  private take(geometries: Geometries, textures: Textures, keeps: Keeps): void {
    // TODO(cpu-raster phase 5): a view holding both backends must not let this one empty the
    // lists, or the GPU's atlas and textures never see what was added and removed: it is made
    // with drainsRegistries false, or the lists are shared between the two.
    if (!this.drains) {
      return;
    }

    geometries.added.length = 0;
    geometries.updated.length = 0;
    geometries.flattened.length = 0;
    geometries.removed.length = 0;
    textures.pending.length = 0;
    textures.removed.length = 0;
    keeps.removed.length = 0;
  }

  /** The kernel's draw begun over, cleared to `clear`, premultiplied ARGB, with no fills. */
  private begin(clear: number): void {
    this.kernel.begin({
      width: this.drawWidth,
      height: this.drawHeight,
      samples: this.drawSamples,
      view: this.view,
      unit: this.unit,
      clear,
    });
  }
}

/** Whether entries `first` up to `end` of a RUN are all drawn as `supports` says. */
function runSupported(
  scene: SceneList,
  geometries: Geometries,
  first: number,
  end: number,
): boolean {
  for (let i = first; i < end; i++) {
    if (scene.kind[i] !== DRAW) {
      continue;
    }

    // Untextured: SMOOTH, REPEAT and MIRROR, which sample a texture, and MESH, PLANE, SHADED and
    // RADIAL_FILL refused with it.
    if (scene.texture[i] >= 0 || scene.sampler[i] & ~SNAP) {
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

    if (data.glyphs || data.depths || samplesStage(data)) {
      return false;
    }
  }

  return true;
}

/** A clear colour's channel, 0 to 1, as a byte: GL's conversion of a float to a normalized byte. */
function byteOf(channel: number): number {
  return Math.round(Math.min(1, Math.max(0, channel)) * 255);
}
