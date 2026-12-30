import { GlState } from "@swf2es/context3d/device";
import { type Backend, type Target, type Tint, tintFits } from "../backend.js";
import {
  CLEAR,
  COMPOSITE,
  type Commands,
  FILTER,
  HELD,
  HOLD_POP,
  HOLD_PUSH,
  holdsOneEntry,
  LAYER_FILTERED,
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
import type { Filters } from "../filters.js";
import type { Geometries } from "../geometry.js";
import type { Keeps } from "../keeps.js";
import type { Rows } from "../rows.js";
import { NORMAL, readsBelow, type SceneList } from "../scene.js";
import type { Textures } from "../textures.js";
import { GeometryAtlas } from "./atlas.js";
import { Backdrops } from "./backdrops.js";
import { Compositor } from "./composite.js";
import { Draws, type Masks } from "./draws.js";
import { FilterRunner } from "./filters.js";
import { GpuTextures } from "./gpu-textures.js";
import { HeldLayers } from "./holds.js";
import { KernelPrograms } from "./kernels.js";
import { LinkLosses } from "./losses.js";
import { ProgramQueue } from "./precompile.js";
import { RampBuilder } from "./ramps.js";
import { Stage } from "./stage.js";
import { StoreCompositor } from "./store-composite.js";
import { cutOf, type Layer, type Open, objectOf, TargetPool } from "./targets.js";
import { TexturePixels } from "./texture-pixels.js";

export type { Target } from "../backend.js";

/**
 * Executes a frame's commands on a WebGL 2 context it owns, through one
 * cache of its state. Every geometry is copied once into an atlas of a
 * vertex and an index buffer, and drawn from it a call an entry, the
 * buffers bound once and the entry told its row; rows go up once a frame
 * into a float texture. A geometry let go of leaves a hole, and the atlas
 * is packed again from the geometries' own arrays once the holes outweigh
 * what is live. Its parts, which it owns and makes again with the context:
 * the geometry atlas (atlas.ts), the textures and rows (gpu-textures.ts),
 * the entries' draws (draws.ts), the render targets (targets.ts), the held
 * layers (holds.ts), the composites (composite.ts) and the stage's way onto
 * the canvas (stage.ts).
 */
export class WebGLBackend implements Backend {
  readonly gl: WebGL2RenderingContext;
  readonly state: GlState;
  private readonly pool: TargetPool;
  private readonly stage: Stage;
  private readonly gpu: GpuTextures;
  private readonly pixels: TexturePixels;
  private readonly storeCompositor: StoreCompositor;
  /** Ramps built from their records into the lines' texture (Textures.addRamp). */
  private readonly ramps: RampBuilder;
  private readonly atlas: GeometryAtlas;
  private readonly compositor: Compositor;
  private readonly draws: Draws;
  private readonly holds: HeldLayers;
  /** Pixel Bender kernels' programs, which the filters, the compositor and the draws share. */
  private readonly kernels: KernelPrograms;
  /** The filters' passes, their programs linked ahead (programs). */
  private filters!: FilterRunner<Layer>;
  /** Programs linked and warmed over the frames after the first, ahead of their first use. */
  private programs!: ProgramQueue;
  /** The layers drawn into now, innermost last. */
  private layers: Open[] = [];
  /** The frame's filters being drawn, whose chains blend shaders' modes name (KERNEL). */
  private frameFilters: Filters | null = null;
  /**
   * Samples a pixel the stage and its layers are drawn with, 1 for none:
   * Flash's anti-aliasing by the quality, as the host sets it.
   */
  samples = 1;
  /** The masks pushed on the target drawn into now (execute). */
  private readonly masks: Masks = { depth: 0, past: 0 };
  /** A layer's rectangle, as blendDirect reads it. */
  private readonly rect = { x: 0, y: 0, width: 0, height: 0 };
  /** The blends drawn direct that share the copy of what is below made last (shareCopy). */
  private readonly backdrops = new Backdrops();
  /**
   * The blends drawn direct that shareCopy's look-ahead found, from command
   * `aheadFrom` to before `aheadTo`, one every three commands: where each
   * lies on its target (Compositor.cover), four numbers each in aheadPlaces
   * (x and y in its framebuffer, width and height, of no size off it). As
   * nothing draws between them but they, blendDirect takes these rather
   * than finding them again. This frame's commands alone (execute).
   */
  private aheadFrom = 0;
  private aheadTo = 0;
  private readonly aheadPlaces: number[] = [];
  /** The mask counts of the targets below the layers drawn into now, two numbers each. */
  private readonly below: number[] = [];
  /** Which failed links are a lost context's (gaveUp, and the kernels'). */
  private readonly losses: LinkLosses;
  /** Whether what the context holds is made (setUp): not after it was lost, till it is back. */
  private made = false;
  /** Whether frames draw: made, and no work given up on since (gaveUp). */
  private ready = false;
  /** The failure work was last given up on for, the context not flagged lost (resume). */
  private fault: unknown = null;
  /** The largest texture side the context makes (textureLimit). */
  private limit: number;
  /** Whether the backend made its context's canvas, and loses the context with itself (onCanvas). */
  private owned = false;
  /** What is told of the context's coming back (onRestore). */
  private restoredListener: (() => void) | null = null;

  /**
   * A backend on a WebGL 2 context of `canvas`, made with `attributes`, or
   * of a canvas of its own, whose context it then loses with itself
   * (destroy). Throws where the browser gives no WebGL 2.
   */
  static onCanvas(
    canvas: HTMLCanvasElement | undefined,
    attributes: WebGLContextAttributes,
  ): WebGLBackend {
    const gl = (canvas ?? document.createElement("canvas")).getContext("webgl2", attributes);
    if (!gl) {
      throw new Error("the renderer needs WebGL 2");
    }

    const backend = new WebGLBackend(gl);
    backend.owned = !canvas;

    return backend;
  }

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.state = new GlState(gl);
    this.losses = new LinkLosses(gl);
    this.kernels = new KernelPrograms(gl, this.state, this.losses);
    this.pool = new TargetPool(gl, this.state);
    this.stage = new Stage(gl, this.state, this.pool);
    this.gpu = new GpuTextures(gl, this.state);
    this.pixels = new TexturePixels(gl, this.state, this.gpu, this.pool);
    this.storeCompositor = new StoreCompositor(gl, this.state, this.gpu, this.pool, this.pixels);
    this.ramps = new RampBuilder(gl, this.state);
    this.atlas = new GeometryAtlas(gl, this.state);
    this.compositor = new Compositor(
      gl,
      this.state,
      {
        filters: () => this.frameFilters,
        texture: (id) => this.gpu.textures[id] ?? null,
        sampler: (bits) => this.gpu.sampler(bits),
      },
      this.kernels,
    );
    this.draws = new Draws(
      gl,
      this.state,
      this.atlas,
      this.gpu,
      this.pool,
      {
        filters: () => this.frameFilters,
        texture: (id) => this.gpu.textures[id] ?? null,
        sampler: (bits) => this.gpu.sampler(bits),
      },
      this.kernels,
    );
    this.holds = new HeldLayers(gl, this.state, this.pool, this.draws, this.compositor, this.gpu);
    // A context lost already gives up here, and is made again once it is restored.
    try {
      this.setUp();
      this.made = this.ready = true;
    } catch (e) {
      this.gaveUp(e);
    }

    // None of a context made lost, till it is restored.
    this.limit = (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number | null) ?? 0;

    const canvas: EventTarget = gl.canvas;
    canvas.addEventListener("webglcontextlost", this.contextLost);
    canvas.addEventListener("webglcontextrestored", this.contextRestored);
  }

  /** A lost context is asked back, as Flash's player would have it, by preventing the default. */
  private readonly contextLost = (event: Event) => {
    event.preventDefault();
  };

  /** The context came back: told, for the backend to be restored (restore) by what holds it. */
  private readonly contextRestored = () => {
    this.restoredListener?.();
  };

  /** `listener` told when the context is restored, in place of any told before. */
  onRestore(listener: () => void): void {
    this.restoredListener = listener;
  }

  /** The canvas made `width` by `height` pixels, which its drawing buffer follows as it may. */
  resize(width: number, height: number): void {
    const canvas = this.gl.canvas;
    canvas.width = width;
    canvas.height = height;
  }

  /** Whether the context is lost, till the browser restores it. */
  get lost(): boolean {
    return this.gl.isContextLost();
  }

  /**
   * The largest texture side the context makes: 0 for a context made lost,
   * till it is restored, and the first context's after that.
   */
  get textureLimit(): number {
    return this.limit;
  }

  /** The drawing buffer's size, which a browser may hold smaller than the canvas asks for. */
  get targetWidth(): number {
    return this.gl.drawingBufferWidth;
  }

  get targetHeight(): number {
    return this.gl.drawingBufferHeight;
  }

  /**
   * Whether the context draws on the CPU, by its renderer's name: Chrome's
   * SwiftShader, Mesa's llvmpipe or softpipe, or Windows' WARP. Not from a
   * lost context, whose name is gone.
   */
  get software(): boolean {
    const gl = this.gl;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    return /swiftshader|llvmpipe|softpipe|basic render/i.test(String(name));
  }

  /**
   * Whether frames wait (resume): the context was lost and is not back
   * yet, or work was given up on as lost before the browser said so.
   */
  get stale(): boolean {
    return !this.ready;
  }

  /**
   * Whether a stale backend draws again, the context not flagged lost: not
   * while a failure that said nothing may yet be a loss Chrome has not
   * flagged (LinkLosses); after that, it was the shaders' fault, and frames
   * draw on as before the failure, linking again what failed, which then
   * throws. Nothing is made again on a live context, whose objects are
   * all there, a BitmapData's newest pixels among them. Throws that
   * failure where the setUp it came from never finished.
   */
  resume(): boolean {
    if (this.ready) {
      return true;
    }

    if (this.gl.isContextLost() || !this.losses.expired) {
      return false;
    }

    if (!this.made) {
      throw this.fault;
    }

    this.losses.concede();
    this.ready = true;
    return true;
  }

  /** Whether frames draw: the context there, and what it holds made. */
  private get usable(): boolean {
    return this.ready && !this.gl.isContextLost();
  }

  /**
   * Whether what the context holds may be drawn into and read: made, and
   * not lost. Not stopped by a frame given up on as lost (stale): a
   * BitmapData's texture, whose pixels may be newer than its store's, is
   * read, filled and drawn into meanwhile as ever, unless that needs a
   * program that fails.
   */
  private get live(): boolean {
    return this.made && !this.gl.isContextLost();
  }

  /**
   * The context came back after it was lost: everything made again. The
   * geometries whose arrays the registry let go of are lost with it, which
   * their owners add again as they draw them, and those it keeps are copied
   * in again by the next frame (Geometries.lost). The textures were lost
   * too, which their owners add again (Textures.lost). Lost again
   * meanwhile, it stays stale, for the next restore.
   */
  restore(geometries: Geometries): void {
    this.losses.clear();
    this.made = this.ready = false;
    geometries.lost();
    // Lost again already: the atlas keeps the places and settling geometries of the context
    // before, naming ids Geometries.lost removed, till the next restore makes it anew (setUp).
    // Nothing reads them meanwhile, as no frame is drawn or planned while the context is lost.
    if (!this.gl.isContextLost()) {
      try {
        this.setUp();
        this.made = this.ready = true;
      } catch (e) {
        this.gaveUp(e);
      }
    }

    // Asked again only where the backend was made on a context lost already.
    this.limit ||= (this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number | null) ?? 0;
  }

  /**
   * Work that threw `e` given up on, where a program would not be made as
   * the context was lost (LinkLosses): frames wait (stale) till it is
   * restored, or till the failure turns out the shaders' (resume), with
   * nothing thrown. Anything else is thrown on.
   */
  private gaveUp(e: unknown): void {
    if (!this.losses.lost(e)) {
      throw e;
    }

    this.ready = false;
    this.fault = e;
  }

  /** Programs, buffers and textures made, as the context comes or comes back. */
  private setUp(): void {
    const gl = this.gl;
    this.state.forget();
    // WebGL takes a flat varying from a triangle's last vertex, Metal from its first. Where
    // they differ, Safari's ANGLE rewrites the indices of every indexed draw from a program
    // with flat varyings, as all of these have, into buffers of its own: thousands a frame
    // from one atlas, charged to the page's process, which iOS then kills. Every flat value
    // here is the same at a triangle's three corners (a draw's row, a glyph's quad), so with
    // the first vertex provoking nothing drawn changes, and nothing is rewritten.
    const provoking = gl.getExtension("WEBGL_provoking_vertex") as {
      provokingVertexWEBGL(mode: number): void;
      readonly FIRST_VERTEX_CONVENTION_WEBGL: number;
    } | null;
    provoking?.provokingVertexWEBGL(provoking.FIRST_VERTEX_CONVENTION_WEBGL);
    // Kernels' programs made again as first used, the context's own gone with it.
    this.kernels.clear();
    const textureMost = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    // A lost context's programs went with it: all queued again.
    this.programs = new ProgramQueue(gl, this.state);
    this.storeCompositor.setUp(this.programs, this.software);

    this.filters = new FilterRunner(
      gl,
      this.state,
      {
        take: (width, height) => this.pool.takeLayer(width, height, true),
        give: (layer) => this.pool.giveLayer(layer),
        texture: (id) => this.gpu.textures[id] ?? null,
        sampler: (bits) => this.gpu.sampler(bits),
      },
      this.kernels,
      this.programs,
    );
    this.holds.setUp(this.filters, textureMost);
    this.pool.setUp();
    this.layers = [];
    this.stage.setUp();
    this.atlas.setUp();
    this.gpu.setUp();
    this.ramps.setUp();
    // Linked last: a context lost meanwhile throws here (gaveUp), the rest made, for destroy.
    this.draws.setUp(textureMost);
    this.compositor.setUp();
    this.ramps.link();
  }

  /**
   * Draw a frame: what the geometries added and removed first, then the
   * rows, then the commands, onto the canvas. Nothing while the context is
   * lost; a frame the context is lost in midway is given up on (gaveUp).
   */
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
    if (!this.usable) {
      return;
    }

    try {
      this.run(commands, scene, rows, geometries, textures, filters, keeps, target, null);
      this.losses.endFrame();
    } catch (e) {
      this.gaveUp(e);
    }
  }

  /**
   * A frame drawn as `execute` draws it, onto the canvas or into `root`, a
   * layer the target's size, as BitmapData.draw's frames go.
   */
  private run(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    root: Layer | null,
  ): void {
    // A frame drawn into a layer, for BitmapData, is no frame of the canvas': idle layers are
    // counted in the canvas' frames.
    const counted = root === null;
    // Once the first frame is drawn, the programs not drawn with yet are made, a frame's share,
    // before this frame draws anything: Chrome clears a canvas it composited at the first draw
    // call after, into whatever framebuffer, and the stage's blit onto the canvas is none. A
    // warming draw after a frame that blitted and drew nothing else, as of a stage holding
    // nothing, wiped that frame, and the canvas showed black.
    if (counted) {
      this.programs.step();
    }

    const gl = this.gl;
    this.frameFilters = filters;
    this.atlas.place(geometries);
    this.uploadTextures(textures);
    for (const id of keeps.removed) {
      this.pool.release(id);
    }

    keeps.removed.length = 0;
    this.gpu.uploadRows(rows);
    this.draws.prepare(commands, scene);
    const state = this.state;
    state.scissor(null);
    state.colorMask(15);
    this.draws.useFill();
    // As many samples as the GPU takes; a BitmapData's frame supersamples instead, as Flash's draw
    // does. Its layers take the stage's, so that their edges are the stage's.
    const stage = root ? null : this.stage.stageBuffers(target.width, target.height, this.samples);
    // An erase or alpha blend outside any layer clears what it covers on the stage, as adl does,
    // which the blends after it read: an opaque canvas keeps no alpha, so such a frame is drawn
    // into a layer the canvas' size, then copied onto it. Multisampled buffers keep it already.
    const cleared =
      !root && !stage && !this.stage.canvasAlpha && commands.clearsTarget
        ? this.stage.stageAlpha(target.width, target.height)
        : null;
    const into = root ?? cleared;
    if (into) {
      // Its own stencil, for the masks drawn into it.
      this.pool.layerMsaa(into, 1);
    }

    this.pool.beginFrame(stage?.samples ?? 1);
    this.holds.drawHolds(commands, scene, filters, target);
    const canvas: Open = {
      layer: into,
      msaa: stage,
      x: 0,
      y: 0,
      width: target.width,
      height: target.height,
      opaque: commands.opaqueStage,
    };
    this.layers.length = 0;
    this.backdrops.begin(false);
    this.aheadFrom = 0;
    this.aheadTo = 0;
    this.draws.drawInto(canvas, target);

    this.draws.forgetRow();
    // The masks pushed on the target drawn into. A layer has a stencil of its own, and the
    // target below keeps its count meanwhile.
    const masks = this.masks;
    masks.depth = 0;
    masks.past = 0;
    const below = this.below;
    below.length = 0;
    state.stencil(null);
    const ops = commands.ops;
    for (let k = 0; k < commands.length; k++) {
      const at = k * 4;
      switch (ops[at]) {
        case CLEAR: {
          const p = commands.params;
          const from = ops[at + 1];
          gl.clearColor(p[from], p[from + 1], p[from + 2], p[from + 3]);
          gl.clearStencil(0);
          gl.stencilMask(0xff);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
          break;
        }

        case RUN:
          this.draws.drawRun(scene, ops[at + 1], ops[at + 1] + ops[at + 2], k, ops[at + 3]);
          break;
        case STENCIL_PUSH:
        case STENCIL_POP:
          this.draws.drawMask(
            scene,
            ops[at + 1],
            ops[at + 1] + ops[at + 2],
            ops[at] === STENCIL_PUSH,
            masks,
            k,
          );
          break;

        case HOLD_PUSH:
          // Drawn ahead of the stage (drawHolds).
          while (ops[k * 4] !== HOLD_POP) {
            k++;
          }

          break;
        case HELD:
          this.draws.maskBy(masks);
          this.holds.compositeHeld(
            ops[at + 1],
            this.layers.at(-1) ?? canvas,
            ops[at + 2],
            ops[at + 3],
          );
          break;

        case LAYER_PUSH: {
          if (this.blendDirect(commands, k, scene, canvas)) {
            // Its run and its pop with it.
            k += 2;
            break;
          }

          below.push(masks.depth, masks.past);
          masks.depth = 0;
          masks.past = 0;
          const p = commands.params;
          const from = ops[at + 1];
          const width = p[from + 2];
          const height = p[from + 3];
          const filtered = (ops[at + 2] & LAYER_FILTERED) !== 0;
          // A filtered one of the size its filters' targets take for it, which they read alike.
          const layer = this.pool.takeLayer(width, height, filtered);
          const open: Open = {
            layer,
            msaa: this.pool.layerMsaa(layer, this.pool.frameSamples),
            x: p[from],
            y: p[from + 1],
            width,
            height,
            object: objectOf(p, from + 4),
            cutLeft: cutOf(p, from + 4, 0),
            cutRight: cutOf(p, from + 4, 1),
            fresh: (ops[at + 3] & 1) === 1,
            below: ops[at + 3] >> 1,
            solid: (ops[at + 2] & LAYER_SOLID) !== 0,
          };
          this.layers.push(open);
          this.draws.drawInto(open, target);
          state.stencil(null);
          state.colorMask(15);
          gl.clearColor(0, 0, 0, 0);
          gl.clearStencil(0);
          gl.stencilMask(0xff);
          // Its rectangle alone, as a layer taken may be larger, unless filters read past it, as far
          // as they read.
          state.scissor(filtered ? [0, 0, layer.width, layer.height] : [0, 0, width, height]);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
          state.scissor(null);
          break;
        }

        case FILTER: {
          const open = this.layers.at(-1);
          if (open?.layer) {
            state.stencil(null);
            // Whole, as the filters read past its rectangle.
            this.pool.resolve(open, open.layer.width, open.layer.height);
            open.layer = this.filters.run(
              filters,
              ops[at + 1],
              open.layer,
              open.width,
              open.height,
              target.resolution,
              open.object,
              target.filterPixel,
              open.cutLeft,
              open.cutRight,
            );
          }

          break;
        }

        case LAYER_POP: {
          const open = this.layers.pop() as Open;
          masks.past = below.pop() as number;
          masks.depth = below.pop() as number;
          this.pool.resolve(open, open.width, open.height);
          const under = this.layers.at(-1) ?? canvas;
          this.draws.drawInto(under, target);
          // Composited where the masks on the target below let it be.
          this.draws.maskBy(masks);
          this.compositor.compositeLayer(open, under, ops[at + 1], ops[at + 2]);
          const keep = ops[at + 3];
          if (keep >= 0) {
            // Kept for the frames after, the output kept before given back.
            this.pool.keep(keep, open.layer as Layer);
          } else {
            this.pool.giveLayer(open.layer as Layer);
          }

          break;
        }

        case COMPOSITE: {
          const p = commands.params;
          const from = ops[at + 1];
          const layer = this.pool.keptLayer(p[from + 4]);
          if (layer) {
            const kept: Open = {
              layer,
              msaa: null,
              x: p[from],
              y: p[from + 1],
              width: p[from + 2],
              height: p[from + 3],
              below: operandBelow(ops[at + 2]),
              solid: operandSolid(ops[at + 2]),
            };
            this.draws.maskBy(masks);
            this.compositor.compositeLayer(
              kept,
              this.layers.at(-1) ?? canvas,
              operandMode(ops[at + 2]),
              ops[at + 3],
            );
          }

          break;
        }
      }
    }

    state.stencil(null);
    if (canvas.msaa) {
      this.stage.present(canvas.msaa);
    }

    if (cleared) {
      // Its rows run down, the canvas' up.
      this.stage.toCanvas(cleared.framebuffer, target.width, target.height, true);
    }

    this.holds.givePages();
    if (counted) {
      // The free layers, and the stage's (stageAlpha), undrawn into for LAYER_IDLE_FRAMES let go of.
      this.stage.dropIdleLayer();
      this.pool.endFrame();
    }
  }

  /**
   * A frame drawn into a layer `samples` times the size of a `width` by
   * `height` bitmap a side, as `execute` draws, then halved till a sample a
   * pixel, and read back: premultiplied RGBA bytes, a row at a time from
   * the top, as BitmapData.draw takes them.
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
    const gl = this.gl;
    const bytes = new Uint8Array(width * height * 4);
    if (!this.live) {
      return bytes;
    }

    try {
      const layer = this.drawSampled(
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
      this.state.bindFramebuffer(layer.framebuffer);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      this.pool.giveLayer(layer);
    } catch (e) {
      this.gaveUp(e);
    }

    return bytes;
  }

  /**
   * BitmapData.draw on the GPU: the commands drawn as `snapshot` draws
   * them, into a layer of their own (the object may show the texture
   * itself), then over texture `id` of the registry at (x, y), as Flash's
   * store composites source over (compositeOver), where it stays: nothing
   * is read back; `opaque` for an opaque store's texture. Pending
   * textures, the one drawn into among them, are uploaded first. Whether
   * it was drawn; not on a lost context or without the texture. With a
   * `margin`, the commands are drawn that much wider each way, as filters
   * near the edge of a tile of a larger draw read past it, and only what
   * lies within the margin is composited. With a `tint`, the layer is
   * tinted as it is composited, and it blends by `mode` (compositeOver).
   */
  drawIntoTexture(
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
    id: number,
    x: number,
    y: number,
    opaque: boolean,
    margin = 0,
    tint: Tint | null = null,
    mode = NORMAL,
  ): boolean {
    if (!this.live || (tint !== null && !tintFits(tint))) {
      return false;
    }

    try {
      const layer = this.drawSampled(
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
      const into = this.gpu.framebuffer(id);
      if (into) {
        this.storeCompositor.compositeOver(
          layer,
          into,
          x,
          y,
          width - 2 * margin,
          height - 2 * margin,
          opaque,
          margin,
          tint,
          mode,
        );
      }

      this.pool.giveLayer(layer);
      return into !== null;
    } catch (e) {
      this.gaveUp(e);
      return false;
    }
  }

  /** Texture `id`'s texels read back (TexturePixels); null too on a lost context. */
  readTexture(id: number, width: number, height: number): Uint8Array | null {
    return this.live ? this.pixels.readTexture(id, width, height) : null;
  }

  /** Several textures read back at once (TexturePixels); null too on a lost context. */
  readTextures(
    reads: readonly { id: number; width: number; height: number }[],
  ): readonly Uint8Array[] | null {
    return this.live ? this.pixels.readTextures(reads) : null;
  }

  /**
   * Texture `id`'s rectangle cleared to `pixel` (TexturePixels), pending
   * textures uploaded first; false too on a lost context.
   */
  fillTexture(
    textures: Textures,
    id: number,
    x: number,
    y: number,
    width: number,
    height: number,
    pixel: number,
  ): boolean {
    if (!this.live) {
      return false;
    }

    this.uploadTextures(textures);
    return this.pixels.fillTexture(id, x, y, width, height, pixel);
  }

  /**
   * The textures uploaded (GpuTextures' uploadTextures), then the lines set
   * from ramps' records built from them (RampBuilder).
   */
  private uploadTextures(textures: Textures): void {
    this.gpu.uploadTextures(textures, this.pixels.clearTexture);
    if (this.gpu.builds.length > 0) {
      this.ramps.build(this.gpu, this.gpu.sampler(0));
    }
  }

  /**
   * Texture `from`'s rectangle copied to (dx, dy) of texture `to`
   * (TexturePixels), pending textures uploaded first; false too on a lost
   * context.
   */
  copyTexture(
    textures: Textures,
    from: number,
    x: number,
    y: number,
    width: number,
    height: number,
    to: number,
    dx: number,
    dy: number,
  ): boolean {
    if (!this.live) {
      return false;
    }

    this.uploadTextures(textures);
    return this.pixels.copyTexture(from, x, y, width, height, to, dx, dy);
  }

  /**
   * A 3D object's bitmap drawn (PLANE): the commands, as `execute` draws
   * them, into a layer `samples` times the size of a `width` by `height`
   * bitmap a side, halved till a sample a texel, and kept as kept output
   * `keep` (Keeps), the one kept before given back. Called as the frame is
   * walked, before its own commands are drawn, which composite it.
   */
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
    if (!this.usable) {
      return;
    }

    try {
      const layer = this.drawSampled(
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
      // A halving pass can reuse a larger texture. The mesh program filters
      // within the bitmap's bounds, independently of the pool's previous user.
      layer.width = width;
      layer.height = height;
      this.pool.keep(keep, layer);
    } catch (e) {
      this.gaveUp(e);
    }
  }

  /**
   * The commands drawn, as `execute` draws them, into a layer `samples`
   * times the size of a `width` by `height` bitmap a side, halved till a
   * sample a pixel: the layer, its first `width` by `height` the bitmap.
   */
  private drawSampled(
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
  ): Layer {
    let layer = this.pool.takeLayer(width * samples, height * samples);
    this.run(commands, scene, rows, geometries, textures, filters, keeps, target, layer);
    for (let k = samples; k > 1; k /= 2) {
      const half = this.filters.halve(layer, (width * k) / 2, (height * k) / 2);
      this.pool.giveLayer(layer);
      layer = half;
    }

    return layer;
  }

  /** Advanced text's outlines uploaded (GpuTextures.uploadOutlines). */
  uploadOutlines(data: Float32Array, count: number, epoch: number): void {
    this.gpu.uploadOutlines(data, count, epoch);
  }

  /** What the backend made on the context, deleted, and the context lost if its canvas is the backend's own. */
  destroy(): void {
    const canvas: EventTarget = this.gl.canvas;
    canvas.removeEventListener("webglcontextlost", this.contextLost);
    canvas.removeEventListener("webglcontextrestored", this.contextRestored);
    this.restoredListener = null;

    this.draws.destroy();
    this.atlas.destroy();
    this.compositor.destroy();
    this.filters.destroy();
    this.programs.destroy();
    this.kernels.clear();
    for (const open of this.layers) {
      if (open.layer) {
        this.pool.deleteLayer(open.layer);
      }
    }

    this.pool.destroy();
    this.stage.destroy();
    this.storeCompositor.destroy();

    this.ramps.destroy();
    this.gpu.destroy();
    this.state.forget();
    if (this.owned && !this.gl.isContextLost()) {
      this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }

  /**
   * The layer pushed at command `k` drawn straight onto the target below,
   * if it may be: unfiltered, not grouped (SceneList.groups) and not kept,
   * one run of a flat geometry alone (Draws.blendable) drawn normally in
   * it, and a mode (blendsDirect) whose blend of the fill pixel by pixel,
   * its edges covering the pixels in part, is that of the layer's pixels
   * covered alike, as each is linear in what covers it (add short of its
   * sums' clamp); its colour on the quad's. Where fills of one shape meet
   * inside a pixel, each blended by what it covers there is as adl blends
   * them, not the pixel they make together, which a layer would blend. A
   * layer and its resolve and composite left out, what reads what is below
   * copies it as the composite would, or shares the copy made for one
   * drawn direct before it (shareCopy). Whether it was.
   */
  private blendDirect(commands: Commands, k: number, scene: SceneList, canvas: Open): boolean {
    const ahead = k - this.aheadFrom;
    const known = k < this.aheadTo && ahead >= 0 && ahead % 3 === 0;
    if (!known && !this.drawsDirect(commands, k, scene)) {
      return false;
    }

    const ops = commands.ops;
    const pop = k * 4 + 8;
    const under = this.layers.at(-1) ?? canvas;
    const mode = ops[pop + 1];
    const below = ops[k * 4 + 3] >> 1;
    const compositor = this.compositor;
    let fx: number;
    let fy: number;
    let width: number;
    let height: number;
    if (known) {
      const places = this.aheadPlaces;
      const at = (ahead / 3) * 4;
      fx = places[at];
      fy = places[at + 1];
      width = places[at + 2];
      height = places[at + 3];
    } else {
      const place = compositor.place;
      compositor.cover(this.rectAt(commands, k), under);
      fx = place.fx;
      fy = place.fy;
      width = place.width;
      height = place.height;
    }

    if (!(width > 0 && height > 0)) {
      return true;
    }

    // Drawn into already, as a kept output is composited (COMPOSITE); a copy of what is below
    // binds its framebuffer back.
    const reads = readsBelow(mode, under.opaque, below);
    let box = -1;
    if (reads) {
      // Shared only while the copy is the last made, which nothing but blends sharing it come
      // between.
      const backdrops = this.backdrops;
      box = backdrops.copy === compositor.copies ? backdrops.boxFor(k) : -1;
      if (box < 0) {
        box = this.shareCopy(commands, k, scene, under, fx, fy, width, height);
      } else {
        compositor.bindBack();
      }
    }

    this.draws.maskBy(this.masks);
    // Kept to the layer's rectangle, as the composite is, past which nothing below is copied.
    this.state.scissor([fx, fy, width, height]);
    this.draws.drawBlended(
      scene,
      ops[k * 4 + 5],
      mode,
      reads,
      under.fresh,
      below,
      ops[pop + 2],
      reads ? compositor.offsets[box * 2] : 0,
      reads ? compositor.offsets[box * 2 + 1] : 0,
    );
    this.state.scissor(null);
    return true;
  }

  /**
   * Whether the layer pushed at command `k` may be drawn straight onto the
   * target below (blendDirect): unfiltered, not kept, one run of a flat
   * geometry alone drawn normally in it, in a mode that blendsDirect.
   */
  private drawsDirect(commands: Commands, k: number, scene: SceneList): boolean {
    return holdsOneEntry(commands, k) && this.draws.blendable(scene, commands.ops[k * 4 + 5]);
  }

  /** The rectangle of the layer pushed at command `k`, into rect. */
  private rectAt(
    commands: Commands,
    k: number,
  ): { x: number; y: number; width: number; height: number } {
    const p = commands.params;
    const from = commands.ops[k * 4 + 1];
    const rect = this.rect;
    rect.x = p[from];
    rect.y = p[from + 1];
    rect.width = p[from + 2];
    rect.height = p[from + 3];
    return rect;
  }

  /**
   * What is below the blend drawn direct at command `k`, which reads it and
   * lies at `fx`, `fy`, `width` by `height` of its target's framebuffer,
   * copied once for it and for the blends drawn direct right after it that
   * may share the copy (Backdrops): the box that holds its rectangle. What
   * the look-ahead finds of those blends is kept for them (aheadPlaces).
   */
  private shareCopy(
    commands: Commands,
    k: number,
    scene: SceneList,
    under: Open,
    fx: number,
    fy: number,
    width: number,
    height: number,
  ): number {
    const compositor = this.compositor;
    const backdrops = this.backdrops;
    const place = compositor.place;
    const places = this.aheadPlaces;
    backdrops.begin(compositor.copiesWhereLying(under));
    // Drawn direct and placed already (blendDirect), and the first offered always takes the copy.
    backdrops.offer(k, fx, fy, width, height, true);
    places[0] = fx;
    places[1] = fy;
    places[2] = width;
    places[3] = height;
    let n = 1;

    for (let j = k + 3; j < commands.length && this.drawsDirect(commands, j, scene); j += 3) {
      const lies = compositor.cover(this.rectAt(commands, j), under);
      const at = n++ * 4;
      places[at] = place.fx;
      places[at + 1] = place.fy;
      places[at + 2] = place.width;
      places[at + 3] = place.height;
      if (
        lies &&
        !backdrops.offer(
          j,
          place.fx,
          place.fy,
          place.width,
          place.height,
          readsBelow(commands.ops[j * 4 + 9], under.opaque, commands.ops[j * 4 + 3] >> 1),
        )
      ) {
        break;
      }
    }

    this.aheadFrom = k;
    this.aheadTo = k + n * 3;
    compositor.copyBoxes(under, backdrops.boxes, backdrops.boxCount);
    backdrops.copy = compositor.copies;
    return backdrops.boxFor(k);
  }
}
