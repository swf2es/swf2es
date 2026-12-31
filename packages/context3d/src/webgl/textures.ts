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

import { releaseOutput } from "./color-outputs.js";
import type { WebGLContext3D } from "./context.js";
import type { MultisampleTarget } from "./multisample.js";
import { halveDrawn, releaseTarget } from "./targets.js";
import { uploadCompressedLevel, uploadTexture, uploadTextureBytes } from "./texture-uploads.js";
import { range } from "./validation.js";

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

/** What a texture counts for in its context's limits. */
interface TextureCost {
  /** 0 a 2D texture, 1 a rectangle, 2 a cube. */
  kind: number;
  /** What AIR charges its kind's quota. */
  quotaBytes: number;
  /** What its storage takes. */
  bytes: number;
}

// The limits of each kind.
const COUNT_LIMITS = ["max2DTextures", "maxRectangleTextures", "maxCubeTextures"] as const;
const BYTE_LIMITS = [
  "max2DTextureBytes",
  "maxRectangleTextureBytes",
  "maxCubeTextureBytes",
] as const;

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
  const faces = cube ? 6 : 1;
  const levels = rectangle ? 1 : 1 + Math.floor(Math.log2(Math.max(width, height)));
  const oversized = checkSize(ctx, width, height, cube, rectangle, levels, streaming);
  if (compressedFormat(format) && rectangle) {
    throw new Context3DError("unsupported", "Context3D rectangle textures are not compressed");
  }

  const gl = ctx.gl;
  // WebGL stores whole blocks alone at level 0, so a smaller texture is held decoded.
  const blocks = width >= 4 && height >= 4;
  const storage = (blocks && ctx.gpu.s3tcFormat(format)) || storageFormat(gl, format);
  const cost: TextureCost = {
    kind: cube ? 2 : rectangle ? 1 : 0,
    // AIR reserves half the base size for mips, independently of the exact
    // chain storage, and charges DXT1 an eighth of BGRA and DXT5 a quarter.
    quotaBytes:
      (width * height * faces * (rectangle ? 4 : 6) * (TEXEL_BYTES[format] ?? 4)) /
      4 /
      (format === "compressed" ? 8 : format === "compressedAlpha" ? 4 : 1),
    bytes: chainBytes(width, height, levels, faces, format),
  };
  if (!withinLimits(ctx, cost)) {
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
      if (ctx.textures.delete(texture)) {
        releaseTexture(ctx, texture, state, cost);
      }
    },
  };
  ctx.textures.set(texture, state);
  ctx.textureOwners.add(texture);
  ctx.allocated.textures[cost.kind]++;
  ctx.allocated.textureQuotaBytes[cost.kind] += cost.quotaBytes;
  ctx.allocated.textureBytes += cost.bytes;

  return texture;
}

/**
 * Refuses what the profile has no texture for, in AIR's order. True for one larger than the
 * profile's which ignoreResourceLimits lets the GPU try.
 */
function checkSize(
  ctx: WebGLContext3D,
  width: number,
  height: number,
  cube: boolean,
  rectangle: boolean,
  levels: number,
  streaming: number,
): boolean {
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

  range(streaming, 1, levels);
  if (!rectangle && ((width & (width - 1)) !== 0 || (height & (height - 1)) !== 0)) {
    throw new Context3DError("texturePowerOfTwo", "Context3D texture size must be a power of two");
  }
  const oversized = width > most || height > most || (cube && width > MOST_CUBE);
  if (relaxed && oversized) {
    // AIR can back larger rectangles. For mipped and cube textures it reports a
    // texture creation failure at the profile's backing size even with quotas off.
    if (!rectangle || Math.max(width, height) > ctx.gpu.textureSize()) {
      throw new Context3DError("textureAllocation", "Context3D cannot back this texture size");
    }
  }

  return oversized;
}

/** Whether one more texture of `cost` is within the context's limits. */
function withinLimits(ctx: WebGLContext3D, cost: TextureCost): boolean {
  const { allocated, limits } = ctx;
  const { kind } = cost;

  return (
    ctx.textures.size < limits.maxTextures &&
    allocated.textures[kind] < limits[COUNT_LIMITS[kind]] &&
    allocated.textureQuotaBytes[kind] + cost.quotaBytes <= limits[BYTE_LIMITS[kind]] &&
    allocated.textureBytes + cost.bytes <= limits.maxTextureBytes
  );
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

/** A disposed texture taken off whatever has it, and its storage given back. */
function releaseTexture(
  ctx: WebGLContext3D,
  texture: Texture3D,
  state: TextureState,
  cost: TextureCost,
): void {
  const gl = ctx.gl;
  ctx.allocated.textures[cost.kind]--;
  ctx.allocated.textureQuotaBytes[cost.kind] -= cost.quotaBytes;
  ctx.allocated.textureBytes -= cost.bytes;
  ctx.drawState.forget();

  releaseTarget(ctx, texture, state);
  releaseOutput(ctx, texture, state);
  for (let i = 0; i < ctx.textureSlots.length; i++) {
    if (ctx.textureSlots[i] === texture) {
      ctx.texturesApplied[i] = 0;
      ctx.textureSlots[i] = null;
      ctx.textureMask &= ~(1 << i);
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(texture.cube ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D, null);
      gl.bindSampler(i, null);
    }
  }

  gl.deleteTexture(state.handle);
  state.bytes = new Uint8Array(0);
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
