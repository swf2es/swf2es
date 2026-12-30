// A context's textures: made within its limits, and let go of wherever a draw or a target has them.
// What goes into them is texture-uploads.ts'.

import {
  compressedFormat,
  MOST_CUBE,
  profileLimits,
  TEXEL_BYTES,
  type Texture3D,
  TextureBindingError,
  type TextureFormat,
} from "../backend.js";
import { blockBytes } from "../dxt.js";
import { Context3DError } from "../errors.js";

import { detachOutputs, outputMask } from "./color-outputs.js";
import type { WebGLContext3D } from "./context.js";
import { type MultisampleTarget, releaseMultisample } from "./multisample.js";
import { applyScissor } from "./scissor.js";
import { range } from "./state.js";
import { halveDrawn } from "./targets.js";
import { uploadCompressedLevel, uploadTexture, uploadTextureBytes } from "./texture-uploads.js";

export interface TextureState {
  handle: WebGLTexture;
  /** The internal format its storage has: RGBA8, or S3TC's for a compressed texture. */
  storage: number;
  /** RGBA staging for a level, made at the first upload that needs it: base-sized. */
  bytes: Uint8Array;
  uploaded: Uint16Array;
  framebuffer: WebGLFramebuffer | null;
  depthBuffer: WebGLRenderbuffer | null;
  dirty: boolean;
  /** Whether what was drawn into it is yet to be halved into its smaller levels (halveDrawn). */
  halvingDue: boolean;
  /** Whether a draw has read its smaller levels, which are then made as soon as it is drawn into. */
  mipsRead: boolean;
  face: number;
  mipFramebuffer: WebGLFramebuffer | null;
  depthAttached: boolean;
  multisample: MultisampleTarget | null;
  samples: number;
  antiAlias: number;
  /**
   * The extra colour outputs its framebuffer has attached, a bit each from output 1; -1 where
   * they were detached behind it, to be attached again as it is next drawn into.
   */
  outputs: number;
  /** Whether it was ever attached as an extra colour output. */
  output: boolean;
  /** TEXTURE_BASE_LEVEL: a streaming texture's finest level whole to the smallest. */
  base: number;
}

export function allocateTexture(
  ctx: WebGLContext3D,
  width: number,
  height: number,
  cube: boolean,
  rectangle: boolean,
  format: TextureFormat,
  streaming = 0,
): Texture3D {
  ctx.alive();
  const limits = profileLimits(ctx.profile);
  const most = rectangle ? limits.rectangleSize : limits.textureSize;
  const relaxed = ctx.ignoreResourceLimits && most !== 0;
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
    throw new Context3DError("texturePowerOfTwo", "Context3D texture size must be a power of two");
  }
  const oversized = width > most || height > most || (cube && width > MOST_CUBE);
  if (relaxed && oversized) {
    // AIR can back larger rectangles. For mipped and cube textures it reports a
    // texture creation failure at the profile's backing size even with quotas off.
    if (rectangle) {
      ctx.rectangleLimit ??= ctx.gl.getParameter(ctx.gl.MAX_TEXTURE_SIZE) as number;
    }
    if (!rectangle || Math.max(width, height) > (ctx.rectangleLimit ?? 0)) {
      throw new Context3DError("textureAllocation", "Context3D cannot back this texture size");
    }
  }
  if (compressedFormat(format) && rectangle) {
    throw new Context3DError("unsupported", "Context3D rectangle textures are not compressed");
  }

  const gl = ctx.gl;
  // WebGL stores whole blocks alone at level 0, so a smaller texture is held decoded.
  const blocks = width >= 4 && height >= 4;
  const storage = (blocks && s3tcFormat(ctx, format)) || storageFormat(gl, format);
  const size = chainBytes(width, height, levels, faces, format);
  const kind = cube ? 2 : rectangle ? 1 : 0;
  const countLimit = cube
    ? ctx.limits.maxCubeTextures
    : rectangle
      ? ctx.limits.maxRectangleTextures
      : ctx.limits.max2DTextures;
  const byteLimit = cube
    ? ctx.limits.maxCubeTextureBytes
    : rectangle
      ? ctx.limits.maxRectangleTextureBytes
      : ctx.limits.max2DTextureBytes;
  // AIR reserves half the base size for mips, independently of the exact
  // chain storage, and charges DXT1 an eighth of BGRA and DXT5 a quarter.
  const quotaBytes =
    (width * height * faces * (rectangle ? 4 : 6) * (TEXEL_BYTES[format] ?? 4)) /
    4 /
    (format === "compressed" ? 8 : format === "compressedAlpha" ? 4 : 1);
  if (
    ctx.textures.size >= ctx.limits.maxTextures ||
    ctx.textureCounts[kind] >= countLimit ||
    ctx.textureQuotaBytes[kind] + quotaBytes > byteLimit ||
    ctx.textureBytes + size > ctx.limits.maxTextureBytes
  ) {
    throw new Context3DError("limit", "Context3D experiment: texture count or memory limit");
  }

  const handle = gl.createTexture();
  if (!handle) {
    throw new Context3DError("textureAllocation", "Context3D experiment: cannot create texture");
  }

  ctx.texturesApplied[0] = 0;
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
      ctx.alive();
      ctx.textureState(texture);
      halveDrawn(ctx, state, 0);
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
          ctx.dxtEncoder,
        );
      } finally {
        // An encoder can draw before the upload replaces unit zero's binding.
        ctx.texturesApplied[0] = 0;
      }
    },
    uploadBytes: (data, offset, level = 0, face = 0) => {
      ctx.alive();
      ctx.textureState(texture);
      halveDrawn(ctx, state, 0);
      try {
        uploadTextureBytes(gl, texture, state, data, offset, level, face, ctx.dxtEncoder);
      } finally {
        ctx.texturesApplied[0] = 0;
      }
    },
    uploadCompressed: (blocks, level = 0, face = 0) => {
      ctx.alive();
      ctx.textureState(texture);
      if (!compressedFormat(format)) {
        throw new Context3DError(
          "textureUpload",
          "Context3D experiment: uncompressed texture given blocks",
        );
      }

      try {
        uploadCompressedLevel(gl, texture, state, blocks, level, face);
      } finally {
        ctx.texturesApplied[0] = 0;
      }
    },
    dispose: () => {
      if (!ctx.textures.delete(texture)) {
        return;
      }

      ctx.textureCounts[kind]--;
      ctx.drawState.forget();
      ctx.textureQuotaBytes[kind] -= quotaBytes;

      if (ctx.renderTexture === texture) {
        ctx.renderTexture = null;
        ctx.renderDepth = false;
        ctx.bindFramebuffer(gl.FRAMEBUFFER, ctx.framebuffer);
        gl.frontFace(gl.CW);
        applyScissor(ctx);
      }
      gl.deleteFramebuffer(state.framebuffer);
      gl.deleteFramebuffer(state.mipFramebuffer);
      gl.deleteRenderbuffer(state.depthBuffer);
      if (state.multisample) {
        releaseMultisample(ctx, texture, state.multisample);
        state.multisample = null;
      }
      if (state.depthBuffer) {
        ctx.targetDepthBytes -= width * height * 4;
      }
      state.framebuffer = null;
      state.mipFramebuffer = null;
      state.depthBuffer = null;

      for (let i = 0; i < ctx.outputs.length; i++) {
        if (ctx.outputs[i] === texture) {
          ctx.outputs[i] = null;
          ctx.outputsChanged = true;
          ctx.outputsBound = outputMask(ctx) !== 0;
        }
      }
      if (state.output) {
        detachOutputs(ctx);
      }
      for (let i = 0; i < ctx.textureSlots.length; i++) {
        if (ctx.textureSlots[i] === texture) {
          ctx.texturesApplied[i] = 0;
          ctx.textureSlots[i] = null;
          ctx.textureMask &= ~(1 << i);
          gl.activeTexture(gl.TEXTURE0 + i);
          gl.bindTexture(target, null);
          gl.bindSampler(i, null);
        }
      }

      gl.deleteTexture(handle);
      state.bytes = new Uint8Array(0);
      ctx.textureBytes -= size;
    },
  };
  ctx.textures.set(texture, state);
  ctx.textureCounts[kind]++;
  ctx.textureQuotaBytes[kind] += quotaBytes;
  ctx.textureOwners.add(texture);
  ctx.textureBytes += size;

  return texture;
}

/**
 * GL's internal format for an uncompressed texture's storage. The packed formats are kept
 * at 8 bits a channel, as AIR draws into them, their texels widened on upload as Direct3D
 * samples them; 5:6:5 has no alpha to read but 1.
 */
function storageFormat(gl: WebGL2RenderingContext, format: TextureFormat): number {
  switch (format) {
    case "bgrPacked565":
      return gl.RGB8;
    case "rgbaHalfFloat":
      return gl.RGBA16F;
    default:
      return gl.RGBA8;
  }
}

/** GL's internal format for a compressed texture's S3TC, or 0 where the context takes none. */
function s3tcFormat(ctx: WebGLContext3D, format: TextureFormat): number {
  if (ctx.s3tc === undefined) {
    ctx.s3tc = ctx.gl.getExtension("WEBGL_compressed_texture_s3tc");
  }
  if (!ctx.s3tc || !compressedFormat(format)) {
    return 0;
  }

  // AIR's DXT1 has DXT1's one bit of alpha: a block of three colours has transparent black.
  return format === "compressed"
    ? ctx.s3tc.COMPRESSED_RGBA_S3TC_DXT1_EXT
    : ctx.s3tc.COMPRESSED_RGBA_S3TC_DXT5_EXT;
}

/**
 * Bytes a mip chain of `format` takes, its faces' every level: S3TC's
 * blocks for a compressed texture whatever its storage, as AIR counts
 * them, so that a GPU without S3TC allocates no less than one with it.
 */
function chainBytes(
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

/**
 * The level a streaming texture is drawn from, as AIR 51 draws one: with mip filtering, the
 * finest whose levels down to the smallest are uploaded on every face, which must reach its
 * streaming level (#3700 before); without, its level 0 alone (#3713), as a texture that
 * does not stream.
 */
export function streamingBase(
  ctx: WebGLContext3D,
  texture: Texture3D,
  resource: TextureState,
  slot: number,
): number {
  const faces = resource.uploaded.length;
  let uploaded = 0;
  for (let face = 0; face < faces; face++) {
    uploaded |= resource.uploaded[face];
  }
  if (!uploaded) {
    throw new TextureBindingError("unuploaded", slot);
  }
  if (ctx.samplerStates[slot] >>> 5 === 0) {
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
