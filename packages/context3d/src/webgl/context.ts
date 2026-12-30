import type { ProgramType } from "../agal.js";
import {
  type BlendFactor,
  type Buffer3D,
  type CompareMode,
  type Context3D,
  type CullFace,
  compressedFormat,
  FRAGMENT_CONSTANTS,
  MOST_CUBE,
  type Profile,
  type Program3D,
  profileLimits,
  SAMPLER_FILTERS,
  SAMPLER_MIPS,
  SAMPLER_SLOTS,
  SAMPLER_WRAPS,
  type SamplerFilter,
  type SamplerMip,
  type SamplerWrap,
  ScissorBoundsError,
  type StencilAction,
  TEXEL_BYTES,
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
import { blockBytes, type DxtEncoder } from "../dxt.js";
import { Context3DError } from "../errors.js";

import { configureBackBuffer, presentBackBuffer, unconfigureBackBuffer } from "./back-buffer.js";
import { allocateBuffer, type BufferState, type VertexBinding } from "./buffers.js";
import { clearBuffers } from "./clearing.js";
import { attachOutputs, detachOutputs, outputMask, selectColorOutput } from "./color-outputs.js";
import { constants, uploadConstants, writeConstants } from "./constants.js";
import { resourceLimits, type WebGLContext3DLimits } from "./limits.js";
import { releaseMultisample, seedTarget, targetFramebuffer } from "./multisample.js";
import {
  allocateProgram,
  type CopyProgram,
  type ProgramState,
  relinkForSamplerStates,
} from "./programs.js";
import { readBackBuffer } from "./readback.js";
import { samplerOf } from "./samplers.js";
import { applyScissor, placeScissor } from "./scissor.js";
import {
  BLEND_FUNCTIONS,
  DEPTH_FUNCTIONS,
  range,
  STENCIL_FUNCTIONS,
  StencilState,
} from "./state.js";
import { changedTarget, halveDrawn, selectRenderTarget } from "./targets.js";
import { uploadCompressedLevel, uploadTexture, uploadTextureBytes } from "./texture-uploads.js";
import { storageFormat, type TextureState } from "./textures.js";
import { validateIndices, validateVertices } from "./validation.js";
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

/**
 * An owned WebGL2 context, deliberately independent of the 2D renderer. Its members that are
 * neither private nor Context3D's are for back-buffer.ts, buffers.ts and readback.ts, which
 * hold parts of it as functions over it.
 */
export class WebGLContext3D implements Context3D {
  private highIndices: HighIndices | null = null;
  readonly gl: WebGL2RenderingContext;
  /** @internal */
  readonly drawState: GlState;
  width = 0;
  height = 0;
  /**
   * The back buffer's storage: its size, or less where the GPU allows less. The SWF still
   * sees the size it asked for, drawn at this one and stretched to it when presented.
   */
  /** @internal */
  drawnWidth = 0;
  /** @internal */
  drawnHeight = 0;
  /** @internal */
  gpuMost: Int32Array | null = null;
  disposed = false;
  samplerFormats = true;
  profile: Profile = "baseline";
  /** @internal */
  readonly buffers = new Map<Buffer3D, BufferState>();
  /** @internal */
  vertexBuffers = 0;
  /** @internal */
  bufferBytes = 0;
  /** @internal */
  vertexBufferBytes = 0;
  /** @internal */
  readonly programs = new Map<Program3D, ProgramState>();
  /** @internal */
  readonly textures = new Map<Texture3D, TextureState>();
  private readonly textureCounts = new Float64Array(3);
  private readonly textureQuotaBytes = new Float64Array(3);
  private readonly textureOwners = new WeakSet<Texture3D>();
  private textureBytes = 0;
  /** @internal */
  targetDepthBytes = 0;
  /** @internal */
  targetColorBytes = 0;
  /** @internal */
  copy2D: CopyProgram | null = null;
  /** @internal */
  copyCube: CopyProgram | null = null;
  /** @internal */
  readonly targetSamples = new Int8Array(10).fill(-1);
  /** @internal */
  renderTexture: Texture3D | null = null;
  /** @internal */
  renderDepth = false;
  /** @internal */
  renderFace = 0;
  /** Colour outputs 1 to 3, drawn into with renderTexture, and their cube faces. */
  /** @internal */
  readonly outputs: (Texture3D | null)[] = [null, null, null];
  /** @internal */
  readonly outputFaces = new Uint8Array(3);
  /** @internal */
  outputsChanged = false;
  /** Whether any of outputs is bound, so that a draw alone into its target looks at none. */
  /** @internal */
  outputsBound = false;
  /** @internal */
  floatTargets: boolean | undefined;
  private readonly textureSlots: (Texture3D | null)[] = new Array(SAMPLER_SLOTS).fill(null);
  private textureMask = 0;
  /** @internal */
  readonly samplers: (WebGLSampler | null)[] = new Array(96).fill(null);
  // Two wrap bits, three filter bits and two mip bits fit each slot in one byte.
  /** @internal */
  readonly samplerStates = new Uint8Array(16);
  /** @internal */
  anisotropy: EXT_texture_filter_anisotropic | null | undefined;
  private s3tc: WEBGL_compressed_texture_s3tc | null | undefined;
  /** @internal */
  maxAnisotropy = 1;
  /** @internal */
  readonly vertices: (VertexBinding | null)[] = new Array(VERTEX_SLOTS).fill(null);
  private enabledAttributes = 0;
  /** @internal */
  indexBuffer: WebGLBuffer | null = null;
  /** @internal */
  readonly texturesApplied = new Uint8Array(SAMPLER_SLOTS);
  /** @internal */
  selected: Program3D | null = null;
  /** @internal */
  framebuffer: WebGLFramebuffer | null = null;
  /** @internal */
  texture: WebGLTexture | null = null;
  /** @internal */
  resolveFramebuffer: WebGLFramebuffer | null = null;
  /** @internal */
  colorBuffer: WebGLRenderbuffer | null = null;
  /** @internal */
  resolveDirty = false;
  /** @internal */
  depthBuffer: WebGLRenderbuffer | null = null;
  /** @internal */
  antiAlias = 0;
  /** The back buffer's pixels to a CSS pixel and to a scissor rectangle's unit. */
  /** @internal */
  scale = 1;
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
  /** @internal */
  scissorOutside = false;
  private readonly vertexConstants = constants(VERTEX_CONSTANTS);
  private readonly fragmentConstants = constants(FRAGMENT_CONSTANTS);
  /** @internal */
  pixels = new Uint8Array(0);
  /** @internal */
  topDown = new Uint8Array(0);
  /** @internal */
  uploadFloats = new Float32Array(0);
  /** @internal */
  uploadIndices = new Uint16Array(0);
  /** @internal */
  readonly vao: WebGLVertexArrayObject;
  private readonly budgets: ReturnType<typeof resourceLimits>;
  /** @internal */
  ignoreResourceLimits = false;
  private rectangleLimit: number | undefined;

  /** @internal */
  get limits(): Readonly<WebGLContext3DLimits> {
    return this.ignoreResourceLimits ? this.budgets.host : this.budgets.profile;
  }

  setIgnoreResourceLimits(ignore: boolean): void {
    this.ignoreResourceLimits = ignore;
  }

  private dxtEncoder: DxtEncoder | null = null;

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
      changedTarget(this);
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
    return this.allocateTexture(width, height, cube, false, format, streaming);
  }

  createRectangleTexture(width: number, height: number, format: TextureFormat = "bgra"): Texture3D {
    return this.allocateTexture(width, height, false, true, format);
  }

  /** GL's internal format for a compressed texture's S3TC, or 0 where the context takes none. */
  private s3tcFormat(format: TextureFormat): number {
    if (this.s3tc === undefined) {
      this.s3tc = this.gl.getExtension("WEBGL_compressed_texture_s3tc");
    }
    if (!this.s3tc || !compressedFormat(format)) {
      return 0;
    }

    // AIR's DXT1 has DXT1's one bit of alpha: a block of three colours has transparent black.
    return format === "compressed"
      ? this.s3tc.COMPRESSED_RGBA_S3TC_DXT1_EXT
      : this.s3tc.COMPRESSED_RGBA_S3TC_DXT5_EXT;
  }

  /**
   * Bytes a mip chain of `format` takes, its faces' every level: S3TC's
   * blocks for a compressed texture whatever its storage, as AIR counts
   * them, so that a GPU without S3TC allocates no less than one with it.
   */
  private chainBytes(
    width: number,
    height: number,
    levels: number,
    faces: number,
    format: TextureFormat,
  ): number {
    let size = 0;
    for (let level = 0; level < levels; level++) {
      const w = Math.max(1, width >> level);
      const h = Math.max(1, height >> level);
      size += compressedFormat(format)
        ? blockBytes(w, h, format === "compressedAlpha")
        : w * h * (TEXEL_BYTES[format] ?? 4);
    }

    return size * faces;
  }

  private allocateTexture(
    width: number,
    height: number,
    cube: boolean,
    rectangle: boolean,
    format: TextureFormat,
    streaming = 0,
  ): Texture3D {
    this.alive();
    const limits = profileLimits(this.profile);
    const most = rectangle ? limits.rectangleSize : limits.textureSize;
    const relaxed = this.ignoreResourceLimits && most !== 0;
    range(1, width - 1, relaxed ? 0x7fffffff : most);
    range(1, height - 1, relaxed ? 0x7fffffff : most);
    if (cube && width !== height) {
      throw new Context3DError("textureShape", "Context3D cube faces must be square");
    }
    if (!relaxed && cube && width > MOST_CUBE) {
      throw new Context3DError("textureSize", "Context3D cube faces must be at most 1024");
    }

    const faces = cube ? 6 : 1;
    const levels = rectangle ? 1 : 1 + Math.floor(Math.log2(Math.max(width, height)));
    range(streaming, 1, levels);
    if (!rectangle && ((width & (width - 1)) !== 0 || (height & (height - 1)) !== 0)) {
      throw new Context3DError(
        "texturePowerOfTwo",
        "Context3D texture size must be a power of two",
      );
    }
    const oversized = width > most || height > most || (cube && width > MOST_CUBE);
    if (relaxed && oversized) {
      // AIR can back larger rectangles. For mipped and cube textures it reports a
      // texture creation failure at the profile's backing size even with quotas off.
      if (rectangle) {
        this.rectangleLimit ??= this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
      }
      if (!rectangle || Math.max(width, height) > (this.rectangleLimit ?? 0)) {
        throw new Context3DError("textureAllocation", "Context3D cannot back this texture size");
      }
    }
    if (compressedFormat(format) && rectangle) {
      throw new Context3DError("unsupported", "Context3D rectangle textures are not compressed");
    }

    const gl = this.gl;
    // WebGL stores whole blocks alone at level 0, so a smaller texture is held decoded.
    const blocks = width >= 4 && height >= 4;
    const storage = (blocks && this.s3tcFormat(format)) || storageFormat(gl, format);
    const size = this.chainBytes(width, height, levels, faces, format);
    const kind = cube ? 2 : rectangle ? 1 : 0;
    const countLimit = cube
      ? this.limits.maxCubeTextures
      : rectangle
        ? this.limits.maxRectangleTextures
        : this.limits.max2DTextures;
    const byteLimit = cube
      ? this.limits.maxCubeTextureBytes
      : rectangle
        ? this.limits.maxRectangleTextureBytes
        : this.limits.max2DTextureBytes;
    // AIR reserves half the base size for mips, independently of the exact
    // chain storage, and charges DXT1 an eighth of BGRA and DXT5 a quarter.
    const quotaBytes =
      (width * height * faces * (rectangle ? 4 : 6) * (TEXEL_BYTES[format] ?? 4)) /
      4 /
      (format === "compressed" ? 8 : format === "compressedAlpha" ? 4 : 1);
    if (
      this.textures.size >= this.limits.maxTextures ||
      this.textureCounts[kind] >= countLimit ||
      this.textureQuotaBytes[kind] + quotaBytes > byteLimit ||
      this.textureBytes + size > this.limits.maxTextureBytes
    ) {
      throw new Context3DError("limit", "Context3D experiment: texture count or memory limit");
    }

    const handle = gl.createTexture();
    if (!handle) {
      throw new Context3DError("textureAllocation", "Context3D experiment: cannot create texture");
    }

    this.texturesApplied[0] = 0;
    gl.activeTexture(gl.TEXTURE0);
    const target = cube ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D;
    gl.bindTexture(target, handle);
    gl.texStorage2D(target, levels, storage, width, height);
    if (oversized && !gl.getTexParameter(target, gl.TEXTURE_IMMUTABLE_FORMAT)) {
      gl.deleteTexture(handle);
      throw new Context3DError("textureAllocation", "Context3D cannot back this texture size");
    }

    const state: TextureState = {
      handle,
      storage,
      bytes: new Uint8Array(0),
      uploaded: new Uint16Array(faces),
      framebuffer: null,
      depthBuffer: null,
      dirty: false,
      halvingDue: false,
      mipsRead: false,
      face: 0,
      mipFramebuffer: null,
      depthAttached: false,
      multisample: null,
      samples: 0,
      antiAlias: 0,
      outputs: 0,
      output: false,
      base: 0,
    };
    const texture: Texture3D = {
      width,
      height,
      levels,
      cube,
      rectangle,
      format,
      streaming,
      upload: (pixels, level = 0, face = 0, sourceWidth, sourceHeight) => {
        this.alive();
        this.textureState(texture);
        halveDrawn(this, state, 0);
        try {
          uploadTexture(
            gl,
            texture,
            state,
            pixels,
            level,
            face,
            sourceWidth,
            sourceHeight,
            this.dxtEncoder,
          );
        } finally {
          // An encoder can draw before the upload replaces unit zero's binding.
          this.texturesApplied[0] = 0;
        }
      },
      uploadBytes: (data, offset, level = 0, face = 0) => {
        this.alive();
        this.textureState(texture);
        halveDrawn(this, state, 0);
        try {
          uploadTextureBytes(gl, texture, state, data, offset, level, face, this.dxtEncoder);
        } finally {
          this.texturesApplied[0] = 0;
        }
      },
      uploadCompressed: (blocks, level = 0, face = 0) => {
        this.alive();
        this.textureState(texture);
        if (!compressedFormat(format)) {
          throw new Context3DError(
            "textureUpload",
            "Context3D experiment: uncompressed texture given blocks",
          );
        }

        try {
          uploadCompressedLevel(gl, texture, state, blocks, level, face);
        } finally {
          this.texturesApplied[0] = 0;
        }
      },
      dispose: () => {
        if (!this.textures.delete(texture)) {
          return;
        }

        this.textureCounts[kind]--;
        this.drawState.forget();
        this.textureQuotaBytes[kind] -= quotaBytes;

        if (this.renderTexture === texture) {
          this.renderTexture = null;
          this.renderDepth = false;
          this.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
          gl.frontFace(gl.CW);
          applyScissor(this);
        }
        gl.deleteFramebuffer(state.framebuffer);
        gl.deleteFramebuffer(state.mipFramebuffer);
        gl.deleteRenderbuffer(state.depthBuffer);
        if (state.multisample) {
          releaseMultisample(this, texture, state.multisample);
          state.multisample = null;
        }
        if (state.depthBuffer) {
          this.targetDepthBytes -= width * height * 4;
        }
        state.framebuffer = null;
        state.mipFramebuffer = null;
        state.depthBuffer = null;

        for (let i = 0; i < this.outputs.length; i++) {
          if (this.outputs[i] === texture) {
            this.outputs[i] = null;
            this.outputsChanged = true;
            this.outputsBound = outputMask(this) !== 0;
          }
        }
        if (state.output) {
          detachOutputs(this);
        }
        for (let i = 0; i < this.textureSlots.length; i++) {
          if (this.textureSlots[i] === texture) {
            this.texturesApplied[i] = 0;
            this.textureSlots[i] = null;
            this.textureMask &= ~(1 << i);
            gl.activeTexture(gl.TEXTURE0 + i);
            gl.bindTexture(target, null);
            gl.bindSampler(i, null);
          }
        }

        gl.deleteTexture(handle);
        state.bytes = new Uint8Array(0);
        this.textureBytes -= size;
      },
    };
    this.textures.set(texture, state);
    this.textureCounts[kind]++;
    this.textureQuotaBytes[kind] += quotaBytes;
    this.textureOwners.add(texture);
    this.textureBytes += size;

    return texture;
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
    const bank = stage === "vertex" ? this.vertexConstants : this.fragmentConstants;
    writeConstants(bank, first, values, count);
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
      const base = texture.streaming ? this.streamingBase(texture, resource, slot) : 0;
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
        uploadConstants(
          gl,
          state.vertex,
          this.vertexConstants,
          state.vertexVersions,
          state.vertexValues,
        );
      } else if (used) {
        gl.uniform4fv(state.vertexBank, data, 0, used * 4);
      }
      state.vertexVersion = this.vertexConstants.version;
    }
    if (
      this.fragmentConstants.writing ||
      state.fragmentVersion !== this.fragmentConstants.version
    ) {
      uploadConstants(
        gl,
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
    changedTarget(this);
  }

  /**
   * The level a streaming texture is drawn from, as AIR 51 draws one: with mip filtering, the
   * finest whose levels down to the smallest are uploaded on every face, which must reach its
   * streaming level (#3700 before); without, its level 0 alone (#3713), as a texture that
   * does not stream.
   */
  private streamingBase(texture: Texture3D, resource: TextureState, slot: number): number {
    const faces = resource.uploaded.length;
    let uploaded = 0;
    for (let face = 0; face < faces; face++) {
      uploaded |= resource.uploaded[face];
    }
    if (!uploaded) {
      throw new TextureBindingError("unuploaded", slot);
    }
    if (this.samplerStates[slot] >>> 5 === 0) {
      for (let face = 0; face < faces; face++) {
        if (!(resource.uploaded[face] & 1)) {
          throw new TextureBindingError("streaming", slot);
        }
      }

      return 0;
    }

    let base = texture.levels;
    while (base > 0) {
      let whole = true;
      for (let face = 0; face < faces; face++) {
        whole &&= (resource.uploaded[face] & (1 << (base - 1))) !== 0;
      }
      if (!whole) {
        break;
      }

      base--;
    }
    if (base > texture.streaming) {
      throw new TextureBindingError("mipmaps", slot);
    }

    return base;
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
