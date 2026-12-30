import type { ProgramType } from "../agal.js";
import {
  type BlendFactor,
  type Buffer3D,
  type CompareMode,
  type Context3D,
  type CullFace,
  FRAGMENT_CONSTANTS,
  type Profile,
  type Program3D,
  SAMPLER_FILTERS,
  SAMPLER_MIPS,
  SAMPLER_SLOTS,
  SAMPLER_WRAPS,
  type SamplerFilter,
  type SamplerMip,
  type SamplerWrap,
  ScissorBoundsError,
  type StencilAction,
  type Texture3D,
  TextureBindingError,
  type TextureFormat,
  VERTEX_CONSTANTS,
  VERTEX_FORMATS,
  VERTEX_SLOTS,
  type VertexFormat,
  VertexOffsetError,
} from "../backend.js";
import { GlState } from "../device/state.js";
import type { DxtEncoder } from "../dxt.js";
import { Context3DError } from "../errors.js";

import { configureBackBuffer, presentBackBuffer, unconfigureBackBuffer } from "./back-buffer.js";
import { allocateBuffer, type BufferState, type VertexBinding } from "./buffers.js";
import { clearBuffers } from "./clearing.js";
import { attachOutputs, selectColorOutput } from "./color-outputs.js";
import { Gpu } from "./gpu.js";
import { Allocations, resourceLimits, type WebGLContext3DLimits } from "./limits.js";
import { seedTarget, targetFramebuffer } from "./multisample.js";
import {
  allocateProgram,
  type CopyProgram,
  type ProgramState,
  relinkForSamplerStates,
} from "./programs.js";
import { readBackBuffer } from "./readback.js";
import { samplerOf } from "./samplers.js";
import { placeScissor } from "./scissor.js";
import { BLEND_FUNCTIONS, DEPTH_FUNCTIONS, STENCIL_FUNCTIONS, StencilState } from "./state.js";
import { halveDrawn, selectRenderTarget } from "./targets.js";
import { allocateTexture, streamingBase, type TextureState } from "./textures.js";
import { range, validateIndices, validateVertices } from "./validation.js";
import { HighIndices } from "./wide-buffers.js";

/** What AGAL's sampler must name to read each texture format: RGBA, DXT1 or DXT5. */
const SAMPLER_FORMATS: Record<TextureFormat, number> = {
  bgra: 0,
  compressed: 1,
  compressedAlpha: 2,
  bgrPacked565: 0,
  bgraPacked4444: 0,
  rgbaHalfFloat: 0,
};

/** AGAL's wraps (clamp, repeat, clamp_u_repeat_v, repeat_u_clamp_v) as SAMPLER_WRAPS indices. */
const WRAPS = [0, 3, 2, 1];

interface Constants {
  data: Float32Array;
  bits: Uint32Array;
  versions: Float64Array;
  version: number;
  writing: number;
  /** How many, from the first, reach the last one ever set: those past it are still 0. */
  used: number;
}

function constants(registers: number): Constants {
  const data = new Float32Array(registers * 4);

  return {
    data,
    bits: new Uint32Array(data.buffer),
    versions: new Float64Array(registers),
    version: 0,
    writing: 0,
    used: 0,
  };
}

/**
 * An owned WebGL2 context, deliberately independent of the 2D renderer. The class has what is
 * bound and set, and the draw that reads it all; the rest of it is functions over it, in the
 * files beside this one, which its members that are neither private nor Context3D's are for.
 * The draw stays whole, with what every draw runs: cut into its steps it took a tenth longer.
 */
export class WebGLContext3D implements Context3D {
  readonly gl: WebGL2RenderingContext;
  width = 0;
  height = 0;
  disposed = false;
  samplerFormats = true;
  profile: Profile = "baseline";
  /** @internal */
  readonly gpu: Gpu;
  /** @internal */
  readonly drawState: GlState;
  /** @internal */
  readonly vao: WebGLVertexArrayObject;
  /** @internal */
  dxtEncoder: DxtEncoder | null = null;
  private readonly budgets: ReturnType<typeof resourceLimits>;
  /** @internal */
  ignoreResourceLimits = false;
  /** @internal */
  readonly allocated = new Allocations();

  // What it has made: buffers, programs and textures while they are not disposed.
  /** @internal */
  readonly buffers = new Map<Buffer3D, BufferState>();
  /** @internal */
  readonly programs = new Map<Program3D, ProgramState>();
  /** @internal */
  readonly textures = new Map<Texture3D, TextureState>();
  /** @internal Every texture it made, disposed or not. */
  readonly textureOwners = new WeakSet<Texture3D>();
  /** @internal GL's samplers by packed state (samplerOf). */
  readonly samplers: (WebGLSampler | null)[] = new Array(96).fill(null);
  /** @internal */
  copy2D: CopyProgram | null = null;
  /** @internal */
  copyCube: CopyProgram | null = null;
  private highIndices: HighIndices | null = null;

  // The back buffer.
  /**
   * @internal Its storage's size: its own, or less where the GPU allows less. The SWF still
   * sees the size it asked for, drawn at this one and stretched to it when presented.
   */
  drawnWidth = 0;
  /** @internal */
  drawnHeight = 0;
  /** @internal Its pixels to a CSS pixel and to a scissor rectangle's unit. */
  scale = 1;
  /** @internal */
  antiAlias = 0;
  /** @internal */
  framebuffer: WebGLFramebuffer | null = null;
  /** @internal */
  texture: WebGLTexture | null = null;
  /** @internal */
  depthBuffer: WebGLRenderbuffer | null = null;
  /** @internal Its multisampled colour, which resolveFramebuffer resolves into its texture. */
  colorBuffer: WebGLRenderbuffer | null = null;
  /** @internal */
  resolveFramebuffer: WebGLFramebuffer | null = null;
  /** @internal */
  resolveDirty = false;
  /** @internal */
  pixels = new Uint8Array(0);
  /** @internal */
  topDown = new Uint8Array(0);

  // The texture draws go to instead of it.
  /** @internal */
  renderTexture: Texture3D | null = null;
  /** @internal */
  renderDepth = false;
  /** @internal */
  renderFace = 0;
  /** @internal Colour outputs 1 to 3, drawn into with renderTexture, and their cube faces. */
  readonly outputs: (Texture3D | null)[] = [null, null, null];
  /** @internal */
  readonly outputFaces = new Uint8Array(3);
  /** @internal */
  outputsChanged = false;
  /** @internal Whether any of outputs is bound, so that a draw alone into its target looks at none. */
  outputsBound = false;

  // What draws read, and what of it GL has already.
  /** @internal */
  selected: Program3D | null = null;
  /** @internal */
  readonly vertices: (VertexBinding | null)[] = new Array(VERTEX_SLOTS).fill(null);
  private enabledAttributes = 0;
  /** @internal */
  indexBuffer: WebGLBuffer | null = null;
  /** @internal */
  readonly textureSlots: (Texture3D | null)[] = new Array(SAMPLER_SLOTS).fill(null);
  /** @internal */
  textureMask = 0;
  /** @internal Each slot's wrap, filter and mip filter packed in a byte (samplerOf). */
  readonly samplerStates = new Uint8Array(16);
  /** @internal */
  readonly texturesApplied = new Uint8Array(SAMPLER_SLOTS);
  private readonly vertexConstants = constants(VERTEX_CONSTANTS);
  private readonly fragmentConstants = constants(FRAGMENT_CONSTANTS);

  // How draws are written.
  /** @internal */
  depthWrite = true;
  private depthCompare: CompareMode = "less";
  /** @internal */
  blendEnabled = false;
  private blendSource: BlendFactor = "one";
  private blendDestination: BlendFactor = "zero";
  /** @internal */
  cullFace: CullFace = "none";
  /** @internal */
  colorWrite = 15;
  private readonly stencilFront = new StencilState();
  private readonly stencilBack = new StencilState();
  /** @internal */
  stencilEnabled = false;
  private stencilReference = 0;
  private stencilRead = 255;
  /** @internal */
  stencilWrite = 255;
  /** @internal */
  scissor = false;
  /** @internal */
  scissorLeft = 0;
  /** @internal */
  scissorTop = 0;
  /** @internal */
  scissorRight = 0;
  /** @internal */
  scissorBottom = 0;
  /** @internal Whether the rectangle has nothing of the target, which a draw is refused for. */
  scissorOutside = false;

  // Room that uploads of Numbers are copied through.
  /** @internal */
  uploadFloats = new Float32Array(0);
  /** @internal */
  uploadIndices = new Uint16Array(0);

  /** @internal */
  get limits(): Readonly<WebGLContext3DLimits> {
    return this.ignoreResourceLimits ? this.budgets.host : this.budgets.profile;
  }

  setIgnoreResourceLimits(ignore: boolean): void {
    this.ignoreResourceLimits = ignore;
  }

  /** The host's whole-level encoder; a refusal retains the TypeScript path. */
  setDxtEncoder(encoder: DxtEncoder): void {
    this.dxtEncoder = encoder;
  }

  constructor(gl: WebGL2RenderingContext, limits: Partial<WebGLContext3DLimits> = {}) {
    this.budgets = resourceLimits(limits);
    this.gl = gl;
    if (gl.getContextAttributes()?.antialias) {
      throw new Context3DError(
        "unsupported",
        "Context3D requires a WebGL2 context with antialias: false",
      );
    }

    this.gpu = new Gpu(gl);
    this.drawState = new GlState(gl);
    const vao = gl.createVertexArray();
    if (!vao) {
      throw new Context3DError("operation", "Context3D experiment: cannot create vertex array");
    }

    this.vao = vao;
    gl.bindVertexArray(vao);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.colorMask(true, true, true, true);
    gl.disable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.ALWAYS, 0, 255);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    gl.stencilMask(255);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    // Stage3D front faces are clockwise in clip-space XY.
    gl.frontFace(gl.CW);
    gl.disable(gl.DITHER);
  }

  /** @internal */
  alive(): void {
    if (this.disposed || this.gl.isContextLost()) {
      throw new Context3DError("disposed", "Context3D experiment: context disposed or lost");
    }
  }

  /** @internal */
  target(back = false, discardColor = false): void {
    this.alive();
    if (!this.framebuffer) {
      throw new Context3DError(
        "backBuffer",
        "Context3D experiment: configure the back buffer first",
      );
    }

    const texture = back ? null : this.renderTexture;
    const state = texture && this.textureState(texture);
    if (texture && state?.samples && state.multisample && !state.multisample.valid) {
      if (discardColor) {
        state.multisample.valid = true;
      } else {
        seedTarget(this, texture, state);
      }
    }
    this.drawState.bindFramebuffer(state ? targetFramebuffer(state) : this.framebuffer);
    if (this.outputsChanged || state?.outputs) {
      attachOutputs(this, state);
    }
    this.drawState.viewport(
      0,
      0,
      texture?.width ?? this.drawnWidth,
      texture?.height ?? this.drawnHeight,
    );
  }

  /** Temporary attachments and separate READ/DRAW bindings bypass the hot target cache. */
  /** @internal */
  bindFramebuffer(target: number, framebuffer: WebGLFramebuffer | null): void {
    this.drawState.forget();
    this.gl.bindFramebuffer(target, framebuffer);
  }

  configure(
    width: number,
    height: number,
    depth = false,
    antiAlias = 0,
    scale = 1,
    initialAlpha = 1,
  ): void {
    configureBackBuffer(this, width, height, depth, antiAlias, scale, initialAlpha);
  }

  unconfigure(): void {
    unconfigureBackBuffer(this);
  }

  clear(
    red: number,
    green: number,
    blue: number,
    alpha: number,
    depth = 1,
    mask = 0xffffffff,
    stencil = 0,
  ): void {
    this.target(false, (mask & 1) !== 0);
    if (mask & 1) {
      this.changedTarget();
    }

    const hasDepth = this.renderTexture ? this.renderDepth : this.depthBuffer !== null;
    clearBuffers(this, red, green, blue, alpha, depth, mask, stencil, hasDepth);
  }

  setStencilActions(
    face: CullFace,
    compare: CompareMode,
    pass: StencilAction,
    depthFail: StencilAction,
    stencilFail: StencilAction,
  ): void {
    this.alive();
    const gl = this.gl;
    if (face === "front" || face === "frontAndBack") {
      this.stencilFace(gl.FRONT, this.stencilFront, compare, pass, depthFail, stencilFail);
    }
    if (face === "back" || face === "frontAndBack") {
      this.stencilFace(gl.BACK, this.stencilBack, compare, pass, depthFail, stencilFail);
    }

    const enabled = this.stencilFront.active || this.stencilBack.active;
    if (enabled !== this.stencilEnabled) {
      this.stencilEnabled = enabled;
      if (enabled) {
        gl.enable(gl.STENCIL_TEST);
      } else {
        gl.disable(gl.STENCIL_TEST);
      }
    }
  }

  private stencilFace(
    face: number,
    state: StencilState,
    compare: CompareMode,
    pass: StencilAction,
    depthFail: StencilAction,
    stencilFail: StencilAction,
  ): void {
    const gl = this.gl;
    if (state.compare !== compare) {
      state.compare = compare;
      gl.stencilFuncSeparate(
        face,
        gl[DEPTH_FUNCTIONS[compare]],
        this.stencilReference,
        this.stencilRead,
      );
    }
    if (state.pass !== pass || state.depthFail !== depthFail || state.stencilFail !== stencilFail) {
      state.pass = pass;
      state.depthFail = depthFail;
      state.stencilFail = stencilFail;
      gl.stencilOpSeparate(
        face,
        gl[STENCIL_FUNCTIONS[stencilFail]],
        gl[STENCIL_FUNCTIONS[depthFail]],
        gl[STENCIL_FUNCTIONS[pass]],
      );
    }
  }

  setStencilReference(reference: number, readMask: number, writeMask: number): void {
    this.alive();
    reference &= 255;
    readMask &= 255;
    writeMask &= 255;
    const gl = this.gl;
    if (reference !== this.stencilReference || readMask !== this.stencilRead) {
      this.stencilReference = reference;
      this.stencilRead = readMask;
      gl.stencilFuncSeparate(
        gl.FRONT,
        gl[DEPTH_FUNCTIONS[this.stencilFront.compare]],
        reference,
        readMask,
      );
      gl.stencilFuncSeparate(
        gl.BACK,
        gl[DEPTH_FUNCTIONS[this.stencilBack.compare]],
        reference,
        readMask,
      );
    }
    if (writeMask !== this.stencilWrite) {
      this.stencilWrite = writeMask;
      gl.stencilMask(writeMask);
    }
  }

  setColorMask(red: boolean, green: boolean, blue: boolean, alpha: boolean): void {
    this.alive();
    const mask = (red ? 1 : 0) | (green ? 2 : 0) | (blue ? 4 : 0) | (alpha ? 8 : 0);
    if (mask === this.colorWrite) {
      return;
    }

    this.colorWrite = mask;
    this.applyColorMask();
  }

  /** @internal */
  applyColorMask(): void {
    const mask = this.colorWrite;
    this.gl.colorMask((mask & 1) !== 0, (mask & 2) !== 0, (mask & 4) !== 0, (mask & 8) !== 0);
  }

  setDepth(write: boolean, compare: CompareMode): void {
    this.alive();
    if (this.depthWrite !== write) {
      this.depthWrite = write;
      this.gl.depthMask(write);
    }

    if (this.depthCompare !== compare) {
      this.depthCompare = compare;
      this.gl.depthFunc(this.gl[DEPTH_FUNCTIONS[compare]]);
    }
  }

  setScissor(x: number | null, y = 0, width = 0, height = 0): void {
    placeScissor(this, x, y, width, height);
  }

  setBlend(source: BlendFactor, destination: BlendFactor): void {
    this.alive();
    if (this.blendSource === source && this.blendDestination === destination) {
      return;
    }

    const gl = this.gl;
    const enabled = this.blendEnabled;
    this.blendSource = source;
    this.blendDestination = destination;
    this.blendEnabled = source !== "one" || destination !== "zero";
    if (!this.blendEnabled) {
      gl.disable(gl.BLEND);
    } else {
      gl.blendFunc(gl[BLEND_FUNCTIONS[source]], gl[BLEND_FUNCTIONS[destination]]);
      if (!enabled) {
        gl.enable(gl.BLEND);
      }
    }
  }

  setCulling(face: CullFace): void {
    this.alive();
    const previous = this.cullFace;
    if (previous === face) {
      return;
    }

    const gl = this.gl;
    this.cullFace = face;
    if (face === "none") {
      gl.disable(gl.CULL_FACE);
      return;
    }

    if (previous === "none") {
      gl.enable(gl.CULL_FACE);
    }
    switch (face) {
      case "back":
        gl.cullFace(gl.BACK);
        break;
      case "front":
        gl.cullFace(gl.FRONT);
        break;
      case "frontAndBack":
        gl.cullFace(gl.FRONT_AND_BACK);
        break;
    }
  }

  createBuffer(count: number, stride: number, dynamic = false): Buffer3D {
    return allocateBuffer(this, count, stride, dynamic);
  }

  /** @internal */
  buffer(buffer: Buffer3D): BufferState {
    const state = this.buffers.get(buffer);
    if (!state) {
      throw new Context3DError(
        "disposed",
        "Context3D experiment: buffer disposed or from another context",
      );
    }

    return state;
  }

  createProgram(): Program3D {
    return allocateProgram(this);
  }

  /** @internal */
  program(program: Program3D): ProgramState {
    const state = this.programs.get(program);
    if (!state) {
      throw new Context3DError(
        "disposed",
        "Context3D experiment: program disposed or from another context",
      );
    }

    return state;
  }

  createTexture(
    width: number,
    height: number,
    cube = false,
    format: TextureFormat = "bgra",
    streaming = 0,
  ): Texture3D {
    return allocateTexture(this, width, height, cube, false, format, streaming);
  }

  createRectangleTexture(width: number, height: number, format: TextureFormat = "bgra"): Texture3D {
    return allocateTexture(this, width, height, false, true, format);
  }

  /** @internal */
  textureState(texture: Texture3D): TextureState {
    const state = this.textures.get(texture);
    if (!state) {
      throw new Context3DError(
        "disposed",
        "Context3D experiment: texture disposed or from another context",
      );
    }

    return state;
  }

  setRenderTarget(texture: Texture3D | null, depth = false, face = 0, antiAlias = 0): void {
    selectRenderTarget(this, texture, depth, face, antiAlias);
  }

  setColorOutput(index: number, texture: Texture3D | null, face = 0): void {
    selectColorOutput(this, index, texture, face);
  }

  setTexture(index: number, texture: Texture3D | null): void {
    this.alive();
    range(index, 1, SAMPLER_SLOTS);
    if (texture && !this.textureOwners.has(texture)) {
      throw new Context3DError("disposed", "Context3D experiment: texture from another context");
    }

    // AIR accepts a disposed texture binding and reports 3663 when drawing.
    if (this.textureSlots[index] !== texture) {
      this.texturesApplied[index] = 0;
    }
    this.textureSlots[index] = texture;
    this.textureMask = (this.textureMask & ~(1 << index)) | (texture ? 1 << index : 0);
    if (!texture) {
      this.texturesApplied[index] = 0;
      this.gl.activeTexture(this.gl.TEXTURE0 + index);
      this.gl.bindTexture(this.gl.TEXTURE_2D, null);
      this.gl.bindTexture(this.gl.TEXTURE_CUBE_MAP, null);
      this.gl.bindSampler(index, null);
    }
  }

  setSampler(index: number, wrap: SamplerWrap, filter: SamplerFilter, mip: SamplerMip): void {
    this.alive();
    range(index, 1, this.samplerStates.length);
    const w = SAMPLER_WRAPS.indexOf(wrap);
    const f = SAMPLER_FILTERS.indexOf(filter);
    const m = SAMPLER_MIPS.indexOf(mip);
    if (w < 0 || f < 0 || m < 0) {
      throw new Context3DError("operation", "Context3D experiment: invalid sampler state");
    }

    this.setSamplerState(index, w | (f << 2) | (m << 5));
  }

  private setSamplerState(index: number, state: number): void {
    if (this.samplerStates[index] !== state) {
      this.samplerStates[index] = state;
      this.texturesApplied[index] = 0;
    }
  }

  setProgram(program: Program3D | null): void {
    this.alive();
    if (!program) {
      this.selected = null;
      return;
    }

    const state = this.program(program);
    this.selected = program;
    for (let i = 0; i < state.samplers.length; i++) {
      const source = state.samplers[i].source;
      if (!source.ignore) {
        this.setSamplerState(
          source.index,
          WRAPS[source.wrap] | (source.filter << 2) | (source.mip << 5),
        );
      }
    }
  }

  setVertex(index: number, buffer: Buffer3D | null, offset: number, format: VertexFormat): void {
    this.alive();
    range(index, 1, VERTEX_SLOTS);
    if (buffer === null) {
      this.vertices[index] = null;
      return;
    }

    this.buffer(buffer);
    const packed = format === "bytes4";
    const size = packed ? 4 : VERTEX_FORMATS.indexOf(format) + 1;
    range(1, size - 1, 4);
    if (!Number.isInteger(offset)) {
      throw new Context3DError(
        "operation",
        "Context3D experiment: vertex offset must be an integer",
      );
    }

    // AIR reports stride overruns at draw time, including on an existing binding.
    const valid = offset >= 0 && offset <= buffer.stride - (packed ? 1 : size);
    const previous = this.vertices[index];
    if (previous) {
      if (
        previous.buffer !== buffer ||
        previous.offset !== offset ||
        previous.size !== size ||
        previous.packed !== packed
      ) {
        previous.applied = false;
      }

      if (previous.buffer !== buffer) {
        previous.checkedIndex = null;
      }
      previous.buffer = buffer;
      previous.offset = offset;
      previous.size = size;
      previous.packed = packed;
      previous.valid = valid;
    } else {
      this.vertices[index] = {
        buffer,
        offset,
        size,
        packed,
        valid,
        applied: false,
        packedVersion: -1,
        checkedIndex: null,
        checkedIndexVersion: -1,
        checkedVertexVersion: -1,
        checkedFirst: 0,
        checkedCount: 0,
      };
    }
  }

  setConstants(stage: ProgramType, first: number, values: ArrayLike<number>, count: number): void {
    this.alive();
    const dest = stage === "vertex" ? this.vertexConstants : this.fragmentConstants;
    range(first, count, dest.data.length / 4);
    range(0, count * 4, values.length);

    dest.writing++;
    if (count) {
      dest.used = Math.max(dest.used, first + count);
    }
    try {
      for (let i = 0; i < count * 4; i++) {
        dest.data[first * 4 + i] = values[i];
      }
    } finally {
      // Source getters can draw, nest setters or throw after partially writing the bank.
      dest.writing--;
      if (count) {
        dest.versions.fill(++dest.version, first, first + count);
      }
    }
  }

  draw(indices: Buffer3D, first: number, triangles: number): void {
    this.target();
    if (this.scissorOutside) {
      throw new ScissorBoundsError("Scissor rectangle does not intersect the target");
    }

    const index = this.buffer(indices);
    if (!index.indices) {
      throw new Context3DError("indexBuffer", "Context3D draw needs an index buffer");
    }
    if (!this.selected) {
      throw new Context3DError("program", "Context3D draw needs a program");
    }

    const state = this.program(this.selected);
    if (!state.handle) {
      throw new Context3DError("program", "Context3D draw needs an uploaded program");
    }

    const unused = this.textureMask & ~state.samplerMask;
    if (unused) {
      throw new TextureBindingError("unused", 31 - Math.clz32(unused & -unused));
    }
    if (state.level) {
      relinkForSamplerStates(this, state);
    }

    for (let i = 0; i < state.samplers.length; i++) {
      const source = state.samplers[i].source;
      const texture = this.textureSlots[source.index];
      for (let j = i + 1; texture && j < state.samplers.length; j++) {
        const other = state.samplers[j].source;
        if (
          this.textureSlots[other.index] === texture &&
          this.samplerStates[source.index] !== this.samplerStates[other.index]
        ) {
          throw new TextureBindingError("conflicting", source.index, other.index);
        }
      }
    }

    // -1 is every triangle the buffer has, from wherever: past a first index above 0 there are
    // not as many.
    const count = triangles === -1 ? Math.floor(indices.count / 3) * 3 : triangles * 3;
    if (!Number.isInteger(first) || !Number.isInteger(count) || first < 0 || count < 0) {
      throw new Context3DError("triangleCount", "Context3D draw has invalid triangle parameters", [
        triangles,
        first,
      ]);
    }
    if (first > indices.count - count) {
      throw new Context3DError("drawRange", "Context3D draw exceeds its index buffer", [
        count / 3,
        first,
        indices.count,
      ]);
    }
    if (count % 3 !== 0) {
      throw new Context3DError("triangleCount", "Context3D experiment: incomplete triangle");
    }

    const maximum = validateIndices(index, first, count);

    const gl = this.gl;
    this.drawState.bindVertexArray(this.vao);
    // The streams enabled that the program does not read, highest first.
    let stale = this.enabledAttributes & ~state.attributeMask;
    while (stale) {
      const i = 31 - Math.clz32(stale);
      gl.disableVertexAttribArray(i);
      stale &= ~(1 << i);
    }
    this.enabledAttributes &= state.attributeMask;

    for (let i = 0; i < state.attributes.length; i++) {
      const slot = state.attributes[i];
      const binding = this.vertices[slot];
      if (!binding) {
        throw new Context3DError("vertexBinding", "Context3D experiment: missing vertex binding", [
          slot,
        ]);
      }

      const buffer = this.buffer(binding.buffer);
      if (!binding.valid) {
        throw new VertexOffsetError("Vertex attribute exceeds its stride", slot);
      }

      validateVertices(buffer, index, binding, slot, first, count, maximum);

      if (!binding.applied || (buffer.wide && binding.packedVersion !== buffer.version)) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer.handle);
        const offset = buffer.wide
          ? buffer.wide.pack(gl, slot, binding.offset, binding.packed ? 1 : binding.size)
          : binding.offset * 4;
        gl.vertexAttribPointer(
          slot,
          binding.size,
          binding.packed ? gl.UNSIGNED_BYTE : gl.FLOAT,
          binding.packed,
          buffer.wide ? 0 : binding.buffer.stride * 4,
          offset,
        );
        binding.applied = true;
        binding.packedVersion = buffer.version;
      }

      const bit = 1 << slot;
      if (!(this.enabledAttributes & bit)) {
        gl.enableVertexAttribArray(slot);
        this.enabledAttributes |= bit;
      }
    }

    this.drawState.useProgram(state.handle);
    const targetY = this.renderTexture ? -1 : 1;
    if (state.targetYValue !== targetY) {
      gl.uniform1f(state.targetY, targetY);
      state.targetYValue = targetY;
    }
    for (let i = 0; i < state.samplers.length; i++) {
      const binding = state.samplers[i];
      const slot = binding.source.index;
      const texture = this.textureSlots[slot];
      if (
        texture &&
        (texture === this.renderTexture ||
          (this.outputsBound &&
            (texture === this.outputs[0] ||
              texture === this.outputs[1] ||
              texture === this.outputs[2])))
      ) {
        throw new TextureBindingError("feedback", slot);
      }
      const resource = texture && this.textures.get(texture);
      if (!resource || !texture) {
        throw new TextureBindingError("missing", slot);
      }
      if (texture.cube !== binding.source.cube) {
        // One with nothing uploaded yet is refused for that first.
        const uploaded = resource.uploaded.some((levels) => levels !== 0);
        throw new TextureBindingError(uploaded ? "dimension" : "unuploaded", slot);
      }
      if ((texture.cube || texture.rectangle) && (this.samplerStates[slot] & 3) !== 0) {
        throw new TextureBindingError("wrap", slot);
      }
      if (texture.rectangle && this.samplerStates[slot] >> 5 !== 0) {
        throw new TextureBindingError("rectangleMip", slot);
      }
      if (texture.cube) {
        let uploaded = 0;
        for (let face = 0; face < 6; face++) {
          uploaded |= resource.uploaded[face];
        }
        if (!uploaded) {
          throw new TextureBindingError("unuploaded", slot);
        }
      }
      const base = texture.streaming ? streamingBase(this, texture, resource, slot) : 0;
      for (let face = 0; !texture.streaming && face < resource.uploaded.length; face++) {
        if (!texture.cube && !(resource.uploaded[face] & 1)) {
          throw new TextureBindingError("unuploaded", slot);
        }
        // AIR requires every cube face and mip even with mip filtering disabled.
        if (
          (texture.cube || this.samplerStates[slot] >>> 5 !== 0) &&
          resource.uploaded[face] !== (1 << texture.levels) - 1
        ) {
          throw new TextureBindingError("mipmaps", slot);
        }
      }
      // AGAL must say a compressed texture is one, and which: AIR reads nothing otherwise.
      if (this.samplerFormats && binding.source.format !== SAMPLER_FORMATS[texture.format]) {
        throw new TextureBindingError("format", slot);
      }

      if (!resource.mipsRead && this.samplerStates[slot] >>> 5 !== 0) {
        resource.mipsRead = true;
        halveDrawn(this, resource, slot);
      }
      if (!this.texturesApplied[slot]) {
        gl.activeTexture(gl.TEXTURE0 + slot);
        gl.bindTexture(texture.cube ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D, resource.handle);
        gl.bindSampler(slot, samplerOf(this, this.samplerStates[slot]));
        this.texturesApplied[slot] = 1;
      }
      if (resource.base !== base) {
        const target = texture.cube ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D;
        gl.activeTexture(gl.TEXTURE0 + slot);
        gl.bindTexture(target, resource.handle);
        gl.texParameteri(target, gl.TEXTURE_BASE_LEVEL, base);
        resource.base = base;
      }
      if (!state.samplersSet) {
        gl.uniform1i(binding.location, slot);
      }
    }

    state.samplersSet = true;

    // Skip even the register scan until a setter touches this stage. A source
    // getter can draw partway through a setter, before it advances the version.
    if (this.vertexConstants.writing || state.vertexVersion !== this.vertexConstants.version) {
      const { data, used } = this.vertexConstants;
      if (!state.vertexBank) {
        this.uniforms(state.vertex, this.vertexConstants, state.vertexVersions, state.vertexValues);
      } else if (used) {
        gl.uniform4fv(state.vertexBank, data, 0, used * 4);
      }
      state.vertexVersion = this.vertexConstants.version;
    }
    if (
      this.fragmentConstants.writing ||
      state.fragmentVersion !== this.fragmentConstants.version
    ) {
      this.uniforms(
        state.fragment,
        this.fragmentConstants,
        state.fragmentVersions,
        state.fragmentValues,
      );
      state.fragmentVersion = this.fragmentConstants.version;
    }
    if (maximum === 0xffff && index.indices) {
      this.indexBuffer = null;
      this.highIndices ??= new HighIndices(gl);
      this.highIndices.draw(gl, index.indices, first, count);
    } else {
      if (this.indexBuffer !== index.handle) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index.handle);
        this.indexBuffer = index.handle;
      }
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, first * 2);
    }
    this.changedTarget();
  }

  /** Notes that what draws go to has changed: it is to be resolved, and halved, once it is read. */
  private changedTarget(): void {
    for (let i = 0; this.outputsBound && i < this.outputs.length; i++) {
      const output = this.outputs[i];
      if (output) {
        this.textureState(output).dirty = true;
      }
    }
    if (this.renderTexture) {
      const state = this.textureState(this.renderTexture);
      state.dirty = true;
      if (state.multisample) {
        if (state.samples) {
          state.multisample.dirty = true;
        } else {
          state.multisample.valid = false;
        }
      }
    } else {
      this.resolveDirty = true;
    }
  }

  private uniforms(
    locations: (WebGLUniformLocation | null)[],
    bank: Constants,
    previous: Float64Array,
    values: Uint32Array,
  ): void {
    let first = -1;
    for (let i = 0; i < locations.length; i++) {
      if (locations[i] && (bank.writing || previous[i] !== bank.versions[i])) {
        const offset = i * 4;
        const a = bank.bits[offset];
        const b = bank.bits[offset + 1];
        const c = bank.bits[offset + 2];
        const d = bank.bits[offset + 3];
        const fresh = previous[i] < 0;
        previous[i] = bank.versions[i];
        // Compare float32 bits so signed zero and NaN payloads keep reaching GL unchanged.
        if (
          fresh ||
          values[offset] !== a ||
          values[offset + 1] !== b ||
          values[offset + 2] !== c ||
          values[offset + 3] !== d
        ) {
          if (first < 0) {
            first = i;
          }
          values[offset] = a;
          values[offset + 1] = b;
          values[offset + 2] = c;
          values[offset + 3] = d;
          continue;
        }
      }

      if (first >= 0) {
        this.gl.uniform4fv(locations[first], bank.data, first * 4, (i - first) * 4);
        first = -1;
      }
    }
    if (first >= 0) {
      this.gl.uniform4fv(locations[first], bank.data, first * 4, (locations.length - first) * 4);
    }
  }

  read(width = this.width, height = this.height): Uint8Array {
    return readBackBuffer(this, width, height);
  }

  present(): void {
    presentBackBuffer(this);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    if (this.highIndices) {
      this.gl.deleteBuffer(this.highIndices.handle);
      this.highIndices = null;
    }
    for (const buffer of this.buffers.keys()) {
      buffer.dispose();
    }
    for (const program of this.programs.keys()) {
      program.dispose();
    }
    for (const texture of this.textures.keys()) {
      texture.dispose();
    }
    this.textureSlots.fill(null);
    this.textureMask = 0;
    for (let i = 0; i < this.samplers.length; i++) {
      this.gl.deleteSampler(this.samplers[i]);
      this.samplers[i] = null;
    }
    this.gl.bindVertexArray(null);
    this.gl.useProgram(null);
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, null);
    this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, null);
    this.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    this.gl.bindTexture(this.gl.TEXTURE_2D, null);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteFramebuffer(this.framebuffer);
    this.gl.deleteFramebuffer(this.resolveFramebuffer);
    this.gl.deleteRenderbuffer(this.colorBuffer);
    this.gl.deleteProgram(this.copy2D?.handle ?? null);
    this.gl.deleteProgram(this.copyCube?.handle ?? null);
    this.copy2D = null;
    this.copyCube = null;
    this.gl.deleteTexture(this.texture);
    this.gl.deleteRenderbuffer(this.depthBuffer);
    this.framebuffer = null;
    this.resolveFramebuffer = null;
    this.colorBuffer = null;
    this.texture = null;
    this.depthBuffer = null;
    this.pixels = new Uint8Array(0);
    this.topDown = new Uint8Array(0);
    this.uploadFloats = new Float32Array(0);
    this.uploadIndices = new Uint16Array(0);
    this.texturesApplied.fill(0);
    this.indexBuffer = null;
    this.drawState.forget();
  }
}
