import {
  RASTER_MIRROR,
  RASTER_RADIAL,
  RASTER_REPEAT,
  RASTER_SMOOTH,
  RASTER_SNAP,
  RasterKernel,
  type RasterKernelOptions,
  type RasterTexture,
} from "@swf2es/native/render";
import type { Backend, Target } from "../backend.js";
import { CLEAR, type Commands, RUN, STENCIL_POP, STENCIL_PUSH } from "../commands.js";
import type { Filters } from "../filters.js";
import { type Geometries, samplesStage } from "../geometry.js";
import type { Keeps } from "../keeps.js";
import { RAMP_BYTES, RAMP_COUNT, RAMP_STOPS, rampOf } from "../ramps.js";
import { ROW_FLOATS, type Rows } from "../rows.js";
import {
  DRAW,
  MIRROR,
  NORMAL,
  RADIAL_FILL,
  REPEAT,
  type SceneList,
  SMOOTH,
  SNAP,
} from "../scene.js";
import { LINE_TEXELS, type TextureData, type Textures } from "../textures.js";

/**
 * The widest or tallest target the raster kernel draws, in samples
 * (raster.zig's max_side): 8192 pixels at 4 samples a side. A draw's
 * samples are halved till its side fits, as for a GPU's texture limit
 * (RenderView's drawAlone).
 */
const TEXTURE_LIMIT = 32768;

/** The widest and tallest texture the kernel reads (raster.zig's max_texture). */
const TEXTURE_SIDE = 32767;

/**
 * The most masks a sample's count holds, the eight bits of the WebGL
 * backend's stencil (draws.ts, STENCIL_MOST): masks pushed past it are left
 * out, and their pops with them, there as here.
 */
const STENCIL_MOST = 255;

/** How an entry reads its texture, which an entry of none says nothing by. */
const SAMPLING = SMOOTH | REPEAT | MIRROR;

/** Where a row holds the line its draws read their texture on, and a radial gradient's focal point. */
const ROW_LINE = 6;
const ROW_RADIAL = 7;

/** Whether the machine keeps a word's low byte first, as a texel's red is in rampOf's swapped words. */
const LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

/** A ramp built from its record (rampOf): its 256 texels, RGBA bytes, as of the texture's version. */
interface BuiltRamp {
  bytes: Uint8Array;
  words: Uint32Array;
  version: number;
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
   * where another backend of the same view takes them. It then draws no
   * textured fill: the other backend lets a texture's pixels go as it
   * uploads them, and the lists that say when they changed are not its own.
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
 * mask's draws to the view (scene/masks.ts). `supports` says whether a
 * frame's commands ask for no more, and a draw whose commands ask for more
 * is drawn as nothing. It draws no stage frames and never loses what it
 * draws on.
 *
 * A mask is counted as the WebGL backend counts it in its stencil
 * (drawMask): its draws' triangles, whatever their colours, textures and
 * programs, raise the count of each sample they cover that all the masks
 * before it cover, once however they overlap, and lower it again as the
 * mask is popped; what is drawn between is drawn on the samples whose
 * count is that of the masks pushed. The kernel holds the counts a sample
 * of its band (RasterKernel's mask).
 *
 * A gradient's ramp, a line of the lines' texture on the GPU, built there
 * from its record (Textures.addRamp), is built here from the same record
 * by rampOf, the GPU's entries byte for byte, and given to the kernel as a
 * texture of its own, 256 texels by 1, which the row's line reads the one
 * row of; a radial gradient's fill reads it at each sample's own place
 * (the kernel's RASTER_RADIAL).
 *
 * A texture's pixels stay its registry's: it never lets them go as a GPU
 * does once it has uploaded them (TextureData's pixels), and the kernel's
 * instance keeps a copy of each texture a draw named, made again only for
 * pixels the registry listed as set since (pending), counted here as the
 * texture's version, and let go of as the registry lists it removed. The
 * instance let go of (release), the copies go with it, and the next draw
 * copies in what it names from the registry.
 */
export class CpuBackend implements Backend {
  /** The stage's samples a pixel, which no frame of its own is drawn with yet (execute). */
  samples = 1;
  readonly lost = false;
  readonly stale = false;
  readonly textureLimit: number;
  /** Draws whose commands ask for more than it draws (`supports`), drawn as nothing. */
  unsupported = 0;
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
  private readonly drains: boolean;
  /** The fill program's uView for the draw begun, as the WebGL backend's drawInto sets it. */
  private readonly view = new Float32Array(4);
  private unit = 1;
  private drawWidth = 0;
  private drawHeight = 0;
  private drawSamples = 1;
  /** The stage fill program's uStage for the draw begun. */
  private readonly stage = new Float32Array(4);
  /** How many times each texture's pixels were added or set, by id: its version to the kernel. */
  private readonly versions: number[] = [];
  /** Each texture as the kernel is told of it, by id: one object a texture, filled as it is named. */
  private readonly named: (RasterTexture | undefined)[] = [];
  /** The ramps built from their records, by their textures' ids. */
  private readonly ramps: (BuiltRamp | undefined)[] = [];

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

  /** The bytes of the textures' copies the kernel's instance holds. */
  get textureBytes(): number {
    return this.kernel.textureBytes;
  }

  /** How many times a texture's pixels were copied into the kernel's instance. */
  get textureCopies(): number {
    return this.kernel.textureCopies;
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
   * Whether it draws every command of a frame as the GPU does: CLEAR;
   * STENCIL_PUSH and STENCIL_POP of entries that are no advanced text,
   * meshes among them, which a mask covers as fills, each pop after a push
   * of its own; and
   * RUN in the normal blend of entries that are no mesh, plane, shader
   * fill or advanced text, whose geometries' arrays are held or whose
   * geometries are gone (the GPU draws nothing for those), and whose
   * textures, where they name any, are gone (nothing again) or hold bytes,
   * one colour or a ramp's record here: no host image, no floats. A line of
   * the lines' texture, as a gradient's ramp is, must be read on its own
   * line by its row (Rows.line), unsmoothed and at no vertex the stage's
   * pixel (TARGET_TEXEL), and a record must hold 1 to RAMP_STOPS stops; a
   * textured entry whose row holds a focal point
   * (Rows.radial) must be a radial gradient's (RADIAL_FILL), as which
   * program draws it is else its run's to say. False for any other command
   * or flag, for a geometry whose arrays its registry let go of once a GPU
   * copied them (Geometries.release), and for any texture where another
   * backend takes the registries (drainsRegistries). What it accepts the
   * kernel may still refuse whole, as it reads the arrays: a fill whose
   * colours are not half its positions, an input past its 48 MiB, memory
   * it runs out of; such a draw is drawn as nothing and counted (refused).
   */
  supports(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
  ): boolean {
    const ops = commands.ops;
    // The masks pushed and not popped, those past what a sample counts too.
    let pushed = 0;
    for (let k = 0; k < commands.length; k++) {
      const at = k * 4;
      switch (ops[at]) {
        case CLEAR:
          break;
        case STENCIL_PUSH:
        case STENCIL_POP:
          // A pop with no push before it is no planner's: the GPU's count would go below nothing.
          pushed += ops[at] === STENCIL_PUSH ? 1 : -1;
          if (
            pushed < 0 ||
            !this.maskSupported(scene, geometries, ops[at + 1], ops[at + 1] + ops[at + 2])
          ) {
            return false;
          }

          break;
        case RUN:
          if (
            ops[at + 3] !== NORMAL ||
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

    if (!this.supports(commands, scene, rows, geometries, textures)) {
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
    // And its uStage: a sample's place in the stage's pixels, which a collapsed fill reads its
    // texture by (TARGET_TEXEL).
    const stage = this.stage;
    stage[0] = -target.x;
    stage[1] = -target.y;
    stage[2] = 1;
    stage[3] = 1 / target.scale;
    this.drawWidth = width;
    this.drawHeight = height;
    this.drawSamples = samples;

    const kernel = this.kernel;
    const ops = commands.ops;
    const params = commands.params;
    // The masks pushed, and those pushed past what a sample counts, as the WebGL backend's Masks.
    let depth = 0;
    let past = 0;
    this.begin(0);
    for (let k = 0; k < commands.length; k++) {
      const at = k * 4;
      if (ops[at] === CLEAR) {
        // The whole target, whatever masks are pushed, and its samples' counts of them with it,
        // as the GPU clears its stencil: what was drawn before goes, masks' draws too. The masks
        // stay pushed, covering nothing.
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

      if (ops[at] !== RUN) {
        // A mask pushed or popped (drawMask): past the most a sample counts it is left out, and
        // its pop with it, so that what lies in it is drawn within the masks before it alone.
        const push = ops[at] === STENCIL_PUSH;
        if (push ? depth >= STENCIL_MOST || past > 0 : past > 0) {
          past += push ? 1 : -1;
          continue;
        }

        depth -= push ? 0 : 1;
        for (let i = ops[at + 1], end = i + ops[at + 2]; i < end; i++) {
          const data = scene.kind[i] === DRAW ? geometries.get(scene.geometry[i]) : null;
          if (data) {
            kernel.mask(
              data.positions,
              data.indices,
              rows.data,
              scene.row[i],
              scene.sampler[i] & SNAP ? RASTER_SNAP : 0,
              depth,
              push,
            );
          }
        }

        depth += push ? 1 : 0;
        continue;
      }

      // RUN: entries the GPU draws nothing for left out as it leaves them out (drawEntries).
      for (let i = ops[at + 1], end = i + ops[at + 2]; i < end; i++) {
        const data = scene.kind[i] === DRAW ? geometries.get(scene.geometry[i]) : null;
        if (!data) {
          continue;
        }

        const sampler = scene.sampler[i];
        const snap = sampler & SNAP ? RASTER_SNAP : 0;
        const id = scene.texture[i];
        if (id < 0) {
          kernel.fill(
            data.positions,
            data.colors,
            data.indices,
            rows.data,
            scene.row[i],
            snap,
            null,
            null,
            depth,
          );
          continue;
        }

        // A texture gone draws nothing, as on the GPU, which holds none for it then.
        const texture = this.textureOf(textures, id);
        if (texture) {
          kernel.fill(
            data.positions,
            data.colors,
            data.indices,
            rows.data,
            scene.row[i],
            snap |
              (sampler & SMOOTH ? RASTER_SMOOTH : 0) |
              (sampler & REPEAT ? RASTER_REPEAT : 0) |
              (sampler & MIRROR ? RASTER_MIRROR : 0) |
              (sampler & RADIAL_FILL ? RASTER_RADIAL : 0),
            data.texels ?? null,
            texture,
            depth,
          );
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

  /** Its textures are the registry's pixels, which whoever set them holds: none are read from it. */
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
   * draws, and keeps no copy to update; a texture's pixels it reads there
   * too, the kernel's copy of them made again for one set since, and let go
   * of for one removed. Unless another backend takes them.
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
    // Removed first: an id let go of and given to another texture since is in both lists.
    const removed = textures.removed;
    for (let k = 0; k < removed.length; k++) {
      this.kernel.dropTexture(removed[k]);
      this.named[removed[k]] = undefined;
      this.ramps[removed[k]] = undefined;
    }

    // A version for every time a texture's pixels were set, never begun over, so that an id's
    // next texture does not come to a version the kernel holds of the one before.
    const pending = textures.pending;
    const versions = this.versions;
    for (let k = 0; k < pending.length; k++) {
      versions[pending[k]] = (versions[pending[k]] ?? 0) + 1;
    }

    removed.length = 0;
    pending.length = 0;
    keeps.removed.length = 0;
  }

  /**
   * Texture `id` as the kernel takes it, its pixels where the registry holds
   * them now, or for a ramp's record the ramp built from it; null for one
   * that is gone.
   */
  private textureOf(textures: Textures, id: number): RasterTexture | null {
    const data = textures.get(id);
    if (!data) {
      return null;
    }

    let texture = this.named[id];
    if (!texture) {
      texture = { id, generation: 0, version: 0, width: 0, height: 0, pixels: null, fill: 0 };
      this.named[id] = texture;
    }

    texture.generation = textures.generation(id);
    texture.version = this.versions[id] ?? 0;
    texture.width = data.width;
    texture.height = data.height;
    texture.pixels = data.ramp
      ? this.builtRamp(id, data.pixels as Uint8Array, texture.version)
      : (data.pixels as Uint8Array | null);
    texture.fill = data.fill ?? 0;
    return texture;
  }

  /**
   * The ramp `record` holds, texture `id`'s as of `version`, as the 256
   * texels the GPU builds of it: built by rampOf once a version, straight
   * into the bytes as words where the machine is little-endian.
   */
  private builtRamp(id: number, record: Uint8Array, version: number): Uint8Array {
    let ramp = this.ramps[id];
    if (!ramp) {
      const bytes = new Uint8Array(LINE_TEXELS * 4);
      ramp = { bytes, words: new Uint32Array(bytes.buffer), version: -1 };
      this.ramps[id] = ramp;
    }

    if (ramp.version !== version) {
      ramp.version = version;
      const { bytes, words } = ramp;
      rampOf(record, words, LITTLE_ENDIAN);
      if (!LITTLE_ENDIAN) {
        // ARGB words there: each read before its bytes are written over it.
        for (let i = 0; i < LINE_TEXELS; i++) {
          const pixel = words[i];
          bytes[i * 4] = pixel >>> 16;
          bytes[i * 4 + 1] = pixel >>> 8;
          bytes[i * 4 + 2] = pixel;
          bytes[i * 4 + 3] = pixel >>> 24;
        }
      }
    }

    return ramp.bytes;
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
      stage: this.stage,
    });
  }

  /**
   * Whether entries `first` up to `end`, a mask's, are covered as the GPU
   * covers them: by their triangles, as the fill program draws any of them
   * into the stencil whatever its texture and its sampling, a mesh's too.
   * Not advanced text's glyphs, whose program covers their shapes alone,
   * nor a geometry whose arrays its registry let go of.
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
      if (data ? data.glyphs : geometries.holds(id)) {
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

      // MESH, PLANE and SHADED are other programs' draws.
      const sampler = scene.sampler[i];
      if (sampler & ~(SNAP | SAMPLING | RADIAL_FILL)) {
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

      if (data.glyphs || data.depths) {
        return false;
      }

      const texture = scene.texture[i] < 0 ? null : textures.get(scene.texture[i]);
      if (!texture) {
        continue;
      }

      if (!(this.drains && readable(texture))) {
        return false;
      }

      // A row that holds a focal point is a radial gradient's to the radial fill program alone,
      // which draws a run with a radial gradient's fill in it: without the flag, the entry's
      // neighbours decide how the GPU reads it.
      const at = scene.row[i] * ROW_FLOATS;
      const focal = rows.data[at + ROW_RADIAL];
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
          rows.data[at + ROW_LINE] !== line + 0.5 ||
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
 * Whether the kernel reads `texture` from what its registry holds: bytes
 * for its size or one colour, within the kernel's limit, or a ramp's
 * record of 1 to RAMP_STOPS stops, which the backend builds the texels of.
 * A line is one of the lines' texture's only at its size, as it is added.
 */
function readable(texture: TextureData): boolean {
  const { width, height, pixels } = texture;
  if (texture.source) {
    return false;
  }

  if (texture.line !== undefined && (width !== LINE_TEXELS || height !== 1)) {
    return false;
  }

  if (texture.ramp) {
    return (
      pixels instanceof Uint8Array &&
      pixels.length >= RAMP_BYTES &&
      pixels[RAMP_COUNT] >= 1 &&
      pixels[RAMP_COUNT] <= RAMP_STOPS
    );
  }

  if (!(width >= 1 && height >= 1 && width <= TEXTURE_SIDE && height <= TEXTURE_SIDE)) {
    return false;
  }

  return pixels
    ? pixels instanceof Uint8Array && pixels.length >= width * height * 4
    : texture.fill !== null;
}

/** A clear colour's channel, 0 to 1, as a byte: GL's conversion of a float to a normalized byte. */
function byteOf(channel: number): number {
  return Math.round(Math.min(1, Math.max(0, channel)) * 255);
}
