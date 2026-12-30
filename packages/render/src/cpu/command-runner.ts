// A draw's commands named to native's raster kernel, each as the WebGL backend's run draws it: the
// layers and masks open on the target as they go, the runs of fills and what is drawn straight in a
// blend mode. It checks nothing: DrawSupport (support.ts) accepted the commands before, and must be
// told of whatever is drawn here anew.
import {
  RASTER_GL_ADD,
  RASTER_GL_ALPHA_MASK,
  RASTER_GL_MULTIPLY,
  RASTER_GL_OFF,
  RASTER_GL_OVER,
  RASTER_GL_SCREEN,
  RASTER_MESH,
  RASTER_MIRROR,
  RASTER_PLANE,
  RASTER_RADIAL,
  RASTER_REPEAT,
  RASTER_SMOOTH,
  RASTER_SNAP,
  type RasterBlend,
  type RasterKernel,
  type RasterRect,
  type RasterTexture,
} from "@swf2es/native/render";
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
  LAYER_SOLID,
  operandBelow,
  operandMode,
  operandSolid,
  RUN,
  STENCIL_POP,
  STENCIL_PUSH,
} from "../commands.js";
import { type Geometries, samplesStage } from "../geometry.js";
import type { Rows } from "../rows.js";
import {
  ADD,
  ALPHA_MASK,
  blendsDirect,
  DRAW,
  ERASE,
  MESH,
  MIRROR,
  MULTIPLY,
  NORMAL,
  PLANE,
  RADIAL_FILL,
  REPEAT,
  readsBelow,
  SCREEN,
  type SceneList,
  SHADED,
  SMOOTH,
  SNAP,
} from "../scene.js";
import type { Textures } from "../textures.js";
import type { LayerOutputs } from "./layer-outputs.js";
import type { TextureSources } from "./texture-sources.js";

/**
 * The most masks a sample's count holds, the eight bits of the WebGL
 * backend's stencil (draws.ts, STENCIL_MOST): masks pushed past it are left
 * out, and their pops with them, there as here.
 */
const STENCIL_MOST = 255;

/** The flags BLEND_FRONT takes from its uMode beside the mode (render's webgl/programs.ts). */
const FRESH = 64;
const SOLID_FRONT = 128;
const BELOW_STEP = 256;

/** A RUN's draws in ERASE: what they cover taken away, whatever layer they are in. */
const ERASING: RasterBlend = {
  gl: RASTER_GL_OFF,
  mode: ERASE,
  fresh: false,
  solid: false,
  below: 0,
  rows: null,
  row: 0,
};

/**
 * The target a draw's fills go into as the WebGL backend draws them: the
 * draw's own, or a layer on it (LAYER_PUSH, HELD), its rectangle of the
 * draw's samples; whether it is opaque throughout, as only the draw's may be
 * (Commands.opaqueStage), and a layer drawn for its blend mode alone
 * (SceneList.fresh); and the masks pushed on it, the count and those past
 * what a sample counts (the WebGL backend's Masks), each layer's from none.
 */
interface Level {
  x: number;
  y: number;
  width: number;
  height: number;
  opaque: boolean;
  fresh: boolean;
  /** How it reads what is below, and whether it is its filters' bitmap: its composite's. */
  below: number;
  solid: boolean;
  /** The samples a side it is halved to before it is composited (RasterKernel's composite). */
  coarse: number;
  depth: number;
  past: number;
}

/**
 * The commands of a draw, or of a filtered layer of it drawn alone, as
 * the kernel draws them.
 *
 * A mask is counted as the WebGL backend counts it in its stencil
 * (drawMask): its draws' triangles, whatever their colours, textures and
 * programs, raise the count of each sample they cover that all the masks
 * before it cover, once however they overlap, and lower it again as the
 * mask is popped; what is drawn between is drawn on the samples whose
 * count is that of the masks pushed. The kernel holds the counts a sample
 * of its band (RasterKernel's mask).
 */
export class CommandRunner {
  /** The target and the layers open on it, the draw's first, as run walks a draw. */
  private readonly levels: Level[] = [];
  private open = 0;
  /**
   * The held layers of the draw walked: where each one's content starts and
   * ends among the commands, and how many there are (findHolds).
   */
  readonly holdFirst: number[] = [];
  readonly holdEnd: number[] = [];
  holds = 0;
  /** The target of the draw walked. */
  target: Target | null = null;
  /** Whether the draw is a stage frame (CpuBackend.execute), not a bitmap's or a plane's. */
  presenting = false;
  private readonly layerView = new Float32Array(4);
  private readonly layerStage = new Float32Array(4);
  /** A filtered layer's own draw's view and stage (beginLayer), apart from its layers'. */
  private readonly filteredView = new Float32Array(4);
  private readonly filteredStage = new Float32Array(4);
  /**
   * Where the kernel's target lies on the draw's, in its samples: the draw's
   * own at none, or a filtered layer's drawn alone (beginLayer), which its
   * layers' rectangles are moved by.
   */
  private originX = 0;
  private originY = 0;
  private readonly rect: RasterRect = { x: 0, y: 0, width: 0, height: 0 };
  private readonly blend: RasterBlend = {
    gl: 0,
    mode: 0,
    fresh: false,
    solid: false,
    below: 0,
    rows: null,
    row: 0,
  };
  /** Advanced text's outlines (uploadOutlines), and how many segments they are. */
  outlines: Float32Array | null = null;
  segments = 0;
  /** The fill program's uView for the draw begun, as the WebGL backend's drawInto sets it. */
  private readonly view = new Float32Array(4);
  private unit = 1;
  private drawWidth = 0;
  private drawHeight = 0;
  private drawSamples = 1;
  /** The stage fill program's uStage for the draw begun. */
  private readonly stage = new Float32Array(4);

  constructor(
    private readonly kernel: RasterKernel,
    private readonly outputs: LayerOutputs,
    private readonly sources: TextureSources,
  ) {}

  /**
   * The draw's target and the views drawn through onto it, `width` by
   * `height` pixels at `samples` a side, before any of it is begun.
   */
  setDraw(target: Target, width: number, height: number, samples: number): void {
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
    this.target = target;
  }

  /** Nothing of the draw held on to, also after a refusal or exception. */
  endDraw(): void {
    this.target = null;
    this.blend.rows = null;
  }

  /** The draw's held layers found, which come before the rest: the first command after them. */
  findHolds(commands: Commands): number {
    const ops = commands.ops;
    let k = 0;
    let holds = 0;
    for (; k < commands.length && ops[k * 4] === HOLD_PUSH; k++, holds++) {
      this.holdFirst[holds] = k;
      while (ops[k * 4] !== HOLD_POP) {
        k++;
      }

      this.holdEnd[holds] = k;
    }

    this.holds = holds;
    return k;
  }

  /** The draw begun on its own target, clear, `opaque` throughout or not, and that opened. */
  beginTarget(opaque: boolean): void {
    const target = this.target as Target;
    this.open = 0;
    this.originX = 0;
    this.originY = 0;
    this.openLevel(0, 0, target.width, target.height, opaque, false, 0, false);
    this.begin(0);
  }

  /**
   * A filtered layer's own draw begun, over its rectangle of the target
   * alone at the draw's samples, clear, and that opened, `fresh` or not.
   */
  beginLayer(x: number, y: number, width: number, height: number, fresh: boolean): void {
    const target = this.target as Target;
    const n = target.filterPixel;
    layerViewOf(target, x, y, width, height, this.filteredView, this.filteredStage);
    this.kernel.begin({
      width: width / n,
      height: height / n,
      samples: n,
      pixel: target.pixel,
      view: this.filteredView,
      unit: this.unit,
      clear: 0,
      stage: this.filteredStage,
    });
    this.open = 0;
    this.originX = x;
    this.originY = y;
    this.openLevel(x, y, width, height, false, fresh, 0, false);
  }

  /**
   * Commands `from` up to `end` of a draw named to the kernel, onto the
   * target or layer open: what each one draws, as the WebGL backend's run
   * draws it.
   */
  run(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    from: number,
    end: number,
  ): void {
    const kernel = this.kernel;
    const ops = commands.ops;
    const params = commands.params;
    for (let k = from; k < end; k++) {
      const at = k * 4;
      const level = this.levels[this.open - 1] as Level;
      switch (ops[at]) {
        case CLEAR: {
          // The whole target, whatever masks are pushed, and its samples' counts of them with it,
          // as the GPU clears its stencil: what was drawn before goes, masks' draws too. The masks
          // stay pushed, covering nothing.
          const p = ops[at + 1];
          this.begin(
            ((byteOf(params[p + 3]) << 24) |
              (byteOf(params[p]) << 16) |
              (byteOf(params[p + 1]) << 8) |
              byteOf(params[p + 2])) >>>
              0,
          );
          break;
        }

        case STENCIL_PUSH:
        case STENCIL_POP: {
          // A mask pushed or popped (drawMask): past the most a sample counts it is left out, and
          // its pop with it, so that what lies in it is drawn within the masks before it alone.
          const push = ops[at] === STENCIL_PUSH;
          if (push ? level.depth >= STENCIL_MOST || level.past > 0 : level.past > 0) {
            level.past += push ? 1 : -1;
            break;
          }

          level.depth -= push ? 0 : 1;
          for (let i = ops[at + 1], last = i + ops[at + 2]; i < last; i++) {
            const data = scene.kind[i] === DRAW ? geometries.get(scene.geometry[i]) : null;
            if (data?.glyphs) {
              kernel.glyphs(
                data.glyphs,
                data.indices,
                rows.data,
                scene.row[i],
                this.outlines as Float32Array,
                this.segments,
                level.depth,
                push,
              );
            } else if (data) {
              kernel.mask(
                data.positions,
                data.indices,
                rows.data,
                scene.row[i],
                scene.sampler[i] & SNAP ? RASTER_SNAP : 0,
                level.depth,
                push,
              );
            }
          }

          level.depth += push ? 1 : 0;
          break;
        }

        case RUN: {
          const erase = ops[at + 3] === ERASE;
          if (erase) {
            // The kernel blends within a scissor: all of what it draws into.
            const { rect } = this;
            rect.x = 0;
            rect.y = 0;
            rect.width = level.width;
            rect.height = level.height;
          }

          this.fillRun(
            scene,
            rows,
            geometries,
            textures,
            ops[at + 1],
            ops[at + 1] + ops[at + 2],
            level.depth,
            erase ? ERASING : null,
            erase ? this.rect : null,
          );
          break;
        }

        case LAYER_PUSH: {
          if (drawsDirect(commands, k, scene, geometries, textures, this.presenting)) {
            this.drawDirect(commands, k, scene, rows, geometries, textures, level);
            // Its run and its pop with it.
            k += 2;
            break;
          }

          const p = ops[at + 1];
          const output = this.outputs.layers.get(k);
          this.pushLayer(
            params[p],
            params[p + 1],
            params[p + 2],
            params[p + 3],
            (ops[at + 3] & 1) === 1,
            ops[at + 3] >> 1,
            (ops[at + 2] & LAYER_SOLID) !== 0,
            output ?? null,
          );
          // Filtered already, its output held from the start: on to its pop.
          if (output) {
            k = this.outputs.filterAt.get(k) as number;
          }

          break;
        }

        case FILTER:
          // Of no filters (supports), it halves the layer to the bitmap's pixels and back.
          level.coarse = (this.target as Target).filterPixel ?? 1;
          break;
        case LAYER_POP:
          this.popLayer(rows, ops[at + 1], ops[at + 2]);
          break;
        case COMPOSITE:
        case HELD: {
          // Its content drawn into a layer of its own here, halved as its chain is planned, then
          // composited as the WebGL backend composites its output (compositeHeld).
          const kept = ops[at] === COMPOSITE;
          const hold = ops[at + 1];
          const first = this.holdFirst[hold] as number;
          const p = kept ? hold : ops[first * 4 + 1];
          const operand = ops[at + 2];
          const output = kept
            ? (this.outputs.get(params[p + 4]) as RasterTexture)
            : (this.outputs.held[hold] ?? null);
          this.pushLayer(
            params[p],
            params[p + 1],
            params[p + 2],
            params[p + 3],
            false,
            operandBelow(operand),
            operandSolid(operand),
            output,
          );
          if (output) {
            this.popLayer(rows, operandMode(operand), ops[at + 3]);
            break;
          }

          this.run(
            commands,
            scene,
            rows,
            geometries,
            textures,
            first + 1,
            this.holdEnd[hold] as number,
          );
          (this.levels[this.open - 1] as Level).coarse = (this.target as Target).filterPixel ?? 1;
          this.popLayer(rows, operandMode(operand), ops[at + 3]);
          break;
        }
      }
    }
  }

  /** The kernel's draw begun over, cleared to `clear`, premultiplied ARGB, with no fills. */
  private begin(clear: number): void {
    this.kernel.begin({
      width: this.drawWidth,
      height: this.drawHeight,
      samples: this.drawSamples,
      pixel: (this.target as Target).pixel,
      stageFrame: this.presenting,
      view: this.view,
      unit: this.unit,
      clear,
      stage: this.stage,
    });
  }

  /**
   * A level opened over a rectangle of the draw's target, opaque or not,
   * fresh or not, its composite reading what is below as `below` says and
   * of its filters' bitmap or not, with no masks pushed and drawn as it is.
   */
  private openLevel(
    x: number,
    y: number,
    width: number,
    height: number,
    opaque: boolean,
    fresh: boolean,
    below: number,
    solid: boolean,
  ): void {
    let level = this.levels[this.open];
    if (!level) {
      level = { x, y, width, height, opaque, fresh, below, solid, coarse: 1, depth: 0, past: 0 };
      this.levels[this.open] = level;
    }

    level.x = x;
    level.y = y;
    level.width = width;
    level.height = height;
    level.opaque = opaque;
    level.fresh = fresh;
    level.below = below;
    level.solid = solid;
    level.coarse = 1;
    level.depth = 0;
    level.past = 0;
    this.open++;
  }

  /**
   * A layer begun over a rectangle of the draw's target, as the WebGL
   * backend's LAYER_PUSH begins one: the view its fills are drawn through
   * the one drawInto sets for it, its rows running down from its corner.
   */
  private pushLayer(
    x: number,
    y: number,
    width: number,
    height: number,
    fresh: boolean,
    below: number,
    solid: boolean,
    output: RasterTexture | null = null,
  ): void {
    const target = this.target as Target;
    layerViewOf(target, x, y, width, height, this.layerView, this.layerStage);
    // On the kernel's target, which a filtered layer drawn alone moves.
    const rect = this.rect;
    rect.x = x - this.originX;
    rect.y = y - this.originY;
    rect.width = width;
    rect.height = height;
    this.openLevel(x, y, width, height, false, fresh, below, solid);
    // A filtered layer's output, a texel a pixel of the bitmap, as the GPU's draws it back.
    if (output) {
      this.outputs.name(output.id);
    }

    this.kernel.layer(rect, this.layerView, this.layerStage, output, target.filterPixel);
  }

  /**
   * The layer open composited onto the target or layer below it in blend
   * mode `mode`, coloured by row `row` (or -1), within the masks pushed
   * there (Compositor.compositeLayer, maskBy).
   */
  private popLayer(rows: Rows, mode: number, row: number): void {
    this.open--;
    const open = this.levels[this.open] as Level;
    const under = this.levels[this.open - 1] as Level;
    const blend = this.blendOf(mode, under, open.below, open.solid, rows, row);
    this.kernel.composite(blend, under.depth, open.coarse);
  }

  /**
   * How a layer, of its filters' bitmap or not (`solid`) and reading what is
   * below as `below` says, is composited onto `under` in blend mode `mode`,
   * as Compositor.compositeLayer sets it: through GL's blending where that
   * computes the mode, maskedCompositeFragment for an alpha mask, and
   * BLEND_FRONT for other modes that read the destination.
   */
  private blendOf(
    mode: number,
    under: Level,
    below: number,
    solid: boolean,
    rows: Rows,
    row: number,
  ): RasterBlend {
    const reads = mode !== ALPHA_MASK && readsBelow(mode, under.opaque, below);
    const uMode =
      (reads ? mode : NORMAL) +
      (under.fresh ? FRESH : 0) +
      (solid ? SOLID_FRONT : 0) +
      below * BELOW_STEP;
    const blend = this.blend;
    blend.gl = reads ? RASTER_GL_OFF : glBlendOf(mode);
    blend.mode = uMode & (FRESH - 1);
    blend.fresh = (uMode & FRESH) !== 0;
    blend.solid = (uMode & SOLID_FRONT) !== 0;
    blend.below = Math.trunc(uMode / BELOW_STEP);
    blend.rows = row >= 0 ? rows.data : null;
    blend.row = row >= 0 ? row : 0;
    return blend;
  }

  /**
   * The layer pushed at command `k`, drawsDirect, drawn as the WebGL
   * backend's blendDirect draws it: its fill onto `under`, within the
   * layer's rectangle cut to `under`'s, in its blend mode, coloured by the
   * layer's row, blended as the layer's pixel would be but of its colour
   * not rounded to a byte.
   */
  private drawDirect(
    commands: Commands,
    k: number,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    under: Level,
  ): void {
    const ops = commands.ops;
    const params = commands.params;
    const p = ops[k * 4 + 1];
    const pop = k * 4 + 8;
    // Where the layer lies on `under` (Compositor.cover): rows run down on any layer.
    const dx = params[p] - under.x;
    const dy = params[p + 1] - under.y;
    const rect = this.rect;
    rect.x = Math.max(0, dx);
    rect.y = Math.max(0, dy);
    rect.width = Math.min(under.width, dx + params[p + 2]) - rect.x;
    rect.height = Math.min(under.height, dy + params[p + 3]) - rect.y;
    if (!(rect.width > 0 && rect.height > 0)) {
      return;
    }

    // Not of its filters' bitmap: drawBlended's uMode has no such flag.
    const blend = this.blendOf(ops[pop + 1], under, ops[k * 4 + 3] >> 1, false, rows, ops[pop + 2]);
    const i = ops[k * 4 + 5];
    this.fillRun(scene, rows, geometries, textures, i, i + 1, under.depth, blend, rect);
  }

  /**
   * Entries `first` up to `end` of a RUN filled within `depth` masks, or one
   * drawn straight in a blend mode within a scissor: those the GPU draws
   * nothing for left out as it leaves them out (drawEntries).
   */
  private fillRun(
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    first: number,
    end: number,
    depth: number,
    blend: RasterBlend | null,
    scissor: RasterRect | null,
  ): void {
    const kernel = this.kernel;
    for (let i = first; i < end; i++) {
      const data = scene.kind[i] === DRAW ? geometries.get(scene.geometry[i]) : null;
      if (!data) {
        continue;
      }

      if (data.glyphs) {
        kernel.glyphs(
          data.glyphs,
          data.indices,
          rows.data,
          scene.row[i],
          this.outlines as Float32Array,
          this.segments,
          depth,
        );
        continue;
      }

      const sampler = scene.sampler[i];
      const snap = sampler & SNAP ? RASTER_SNAP : 0;
      const id = scene.texture[i];
      if (id < 0) {
        if (sampler & (MESH | PLANE)) {
          continue;
        }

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
          blend,
          scissor,
          geometries.key(scene.geometry[i]),
        );
        continue;
      }

      // A texture gone draws nothing, as on the GPU, which holds none for it then.
      const texture = sampler & PLANE ? this.outputs.get(id) : this.sources.textureOf(textures, id);
      if (texture) {
        kernel.fill(
          data.positions,
          data.depths ?? data.colors,
          data.indices,
          rows.data,
          scene.row[i],
          snap |
            (sampler & MESH ? RASTER_MESH : 0) |
            (sampler & PLANE ? RASTER_PLANE : 0) |
            (sampler & SMOOTH ? RASTER_SMOOTH : 0) |
            (sampler & REPEAT ? RASTER_REPEAT : 0) |
            (sampler & MIRROR ? RASTER_MIRROR : 0) |
            (sampler & RADIAL_FILL ? RASTER_RADIAL : 0),
          data.texels ?? null,
          texture,
          depth,
          blend,
          scissor,
          geometries.key(scene.geometry[i]),
        );
      }
    }
  }
}

/**
 * Whether the layer pushed at command `k` is drawn straight onto the
 * target below, as the WebGL backend's drawsDirect finds: unfiltered, not
 * kept, one run of a flat geometry alone drawn normally in it, in a mode
 * that blendsDirect, of no mesh, plane or shader fill, no glyphs, at no
 * vertex the stage's pixel, and of no texture gone (Draws.blendable).
 */
export function drawsDirect(
  commands: Commands,
  k: number,
  scene: SceneList,
  geometries: Geometries,
  textures: Textures,
  presenting: boolean,
): boolean {
  const ops = commands.ops;
  const at = k * 4;
  const run = at + 4;
  const pop = at + 8;
  if (
    !(
      k + 2 < commands.length &&
      ops[at + 2] === 0 &&
      ops[run] === RUN &&
      ops[run + 2] === 1 &&
      ops[run + 3] === NORMAL &&
      ops[pop] === LAYER_POP &&
      ops[pop + 3] < 0 &&
      blendsDirect(ops[pop + 1])
    )
  ) {
    return false;
  }

  const i = ops[run + 1];
  if (scene.kind[i] !== DRAW || scene.sampler[i] & (MESH | PLANE | SHADED)) {
    return false;
  }

  const id = scene.geometry[i];
  const data = geometries.get(id);
  const texture = scene.texture[i];
  return (
    !!data &&
    geometries.flat(id) &&
    // BitmapData can mark shared geometry flat between stage frames.
    // Keep rounding its layer to bytes as on the first frame.
    !(presenting && data.multipleFills) &&
    !data.glyphs &&
    !samplesStage(data) &&
    (texture < 0 || !!textures.get(texture))
  );
}

/**
 * The view the WebGL backend's drawInto sets for a layer over `x`, `y`,
 * `width` and `height` of `target`'s samples, into `view`, and its stage,
 * into `stage`: its rows running down from its corner.
 */
function layerViewOf(
  target: Target,
  x: number,
  y: number,
  width: number,
  height: number,
  view: Float32Array,
  stage: Float32Array,
): void {
  view[0] = (2 * target.scale) / width;
  view[1] = (2 * target.scale) / height;
  view[2] = -1 + (2 * (target.x - x)) / width;
  view[3] = -(1 - (2 * (target.y - y)) / height);
  stage[0] = x - target.x;
  stage[1] = y - target.y;
  stage[2] = 1;
  stage[3] = 1 / target.scale;
}

/** A clear colour's channel, 0 to 1, as a byte: GL's conversion of a float to a normalized byte. */
function byteOf(channel: number): number {
  return Math.round(Math.min(1, Math.max(0, channel)) * 255);
}

/** The WebGL backend's fixed blending and its separate alpha mask program. */
function glBlendOf(mode: number): number {
  switch (mode) {
    case ADD:
      return RASTER_GL_ADD;
    case SCREEN:
      return RASTER_GL_SCREEN;
    case MULTIPLY:
      return RASTER_GL_MULTIPLY;
    case ALPHA_MASK:
      return RASTER_GL_ALPHA_MASK;
    default:
      return RASTER_GL_OVER;
  }
}
