/** Per-context resource budgets; byte counts cover buffer storage, texture mip
 * chains and texture-target attachments, not physical driver VRAM. */
export interface WebGLContext3DLimits {
  maxBuffers: number;
  maxVertexBuffers: number;
  maxIndexBuffers: number;
  maxPrograms: number;
  maxTextures: number;
  max2DTextures: number;
  maxRectangleTextures: number;
  maxCubeTextures: number;
  maxBufferBytes: number;
  maxVertexBufferBytes: number;
  maxIndexBufferBytes: number;
  maxTextureBytes: number;
  max2DTextureBytes: number;
  maxRectangleTextureBytes: number;
  maxCubeTextureBytes: number;
  maxTargetDepthBytes: number;
  maxTargetColorBytes: number;
}

const DEFAULT_LIMITS: WebGLContext3DLimits = {
  maxBuffers: 8192,
  maxVertexBuffers: 4096,
  maxIndexBuffers: 4096,
  maxPrograms: 4096,
  maxTextures: 12288,
  max2DTextures: 4096,
  maxRectangleTextures: 4096,
  maxCubeTextures: 4096,
  maxBufferBytes: 384 * 1024 * 1024,
  maxVertexBufferBytes: 256 * 1024 * 1024,
  maxIndexBufferBytes: 128 * 1024 * 1024,
  maxTextureBytes: 1280 * 1024 * 1024,
  max2DTextureBytes: 512 * 1024 * 1024,
  maxRectangleTextureBytes: 512 * 1024 * 1024,
  maxCubeTextureBytes: 256 * 1024 * 1024,
  maxTargetDepthBytes: 64 * 1024 * 1024,
  maxTargetColorBytes: 64 * 1024 * 1024,
};
const LIMIT_NAMES = Object.keys(DEFAULT_LIMITS) as (keyof WebGLContext3DLimits)[];

export function resourceLimits(overrides: Partial<WebGLContext3DLimits>) {
  const profile = { ...DEFAULT_LIMITS };
  const host = { ...DEFAULT_LIMITS };
  for (let i = 0; i < LIMIT_NAMES.length; i++) {
    const name = LIMIT_NAMES[i];
    const value = overrides[name];
    if (value !== undefined) {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`Context3D resource limit ${name} must be a nonnegative safe integer`);
      }

      profile[name] = value;
      host[name] = value;
    } else if (name !== "maxTargetDepthBytes" && name !== "maxTargetColorBytes") {
      // Attachment storage is a backend budget even when the host supplies no overrides.
      host[name] = Infinity;
    }
  }

  return { profile: Object.freeze(profile), host: Object.freeze(host) };
}

/** What a context has allocated, as its limits count it. */
export class Allocations {
  /** Of its buffers, those of vertices: the rest are of indices. */
  vertexBuffers = 0;
  bufferBytes = 0;
  vertexBufferBytes = 0;
  /** Textures of each kind: 2D, rectangle and cube. */
  readonly textures = new Float64Array(3);
  /** The bytes AIR charges each kind's quota, and those the storage of all takes. */
  readonly textureQuotaBytes = new Float64Array(3);
  textureBytes = 0;
  /** The depth and stencil of the textures drawn into, and their multisampled colour. */
  targetDepthBytes = 0;
  targetColorBytes = 0;
}
