// What the GPU gives a context. Each is asked at its first use and kept, as an answer waits for the
// GPU's process.

import { compressedFormat, type TextureFormat } from "../backend.js";
import { Context3DError } from "../errors.js";

export class Gpu {
  private readonly gl: WebGL2RenderingContext;
  private largestTexture: number | undefined;
  private largestBackBuffer: Int32Array | undefined;
  private s3tc: WEBGL_compressed_texture_s3tc | null | undefined;
  private floats: boolean | undefined;
  private anisotropy: EXT_texture_filter_anisotropic | null | undefined;
  private mostAnisotropy = 1;
  /** By quality, 0 to 4, without depth and with it; -1 not asked yet. */
  private readonly targetSamples = new Int8Array(10).fill(-1);

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
  }

  /** The widest and tallest texture. */
  textureSize(): number {
    this.largestTexture ??= this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;

    return this.largestTexture;
  }

  /** The widest and the tallest back buffer storage: a texture, a renderbuffer and a viewport. */
  backBufferSize(): Int32Array {
    if (!this.largestBackBuffer) {
      const gl = this.gl;
      const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
      const side = Math.min(
        gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
        gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
      );
      this.largestBackBuffer = Int32Array.of(
        Math.min(side, viewport[0]),
        Math.min(side, viewport[1]),
      );
    }

    return this.largestBackBuffer;
  }

  /** GL's internal format for a compressed texture's S3TC, or 0 where the context takes none. */
  s3tcFormat(format: TextureFormat): number {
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

  /** Whether half floats are drawn into, as the WebGL of every desktop GPU does. */
  drawsFloats(): boolean {
    this.floats ??= this.gl.getExtension("EXT_color_buffer_float") !== null;

    return this.floats;
  }

  /** `sampler` read with `samples` of anisotropy, or as many as there are. */
  setAnisotropy(sampler: WebGLSampler, samples: number): void {
    if (this.anisotropy === undefined) {
      this.anisotropy = this.gl.getExtension("EXT_texture_filter_anisotropic");
      if (this.anisotropy) {
        this.mostAnisotropy = this.gl.getParameter(this.anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      }
    }

    if (this.anisotropy) {
      this.gl.samplerParameterf(
        sampler,
        this.anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
        Math.min(samples, this.mostAnisotropy),
      );
    }
  }

  /** The samples a pixel a texture drawn into has for `quality`. */
  samples(quality: number, depth: boolean): number {
    if (!Number.isInteger(quality)) {
      throw new Context3DError("operation", "Context3D experiment: invalid antialiasing quality");
    }

    const key = Math.max(0, Math.min(quality, 4)) * 2 + Number(depth);
    if (this.targetSamples[key] < 0) {
      this.targetSamples[key] = selectSamples(this.gl, quality, depth);
    }

    return this.targetSamples[key];
  }
}

export function selectSamples(gl: WebGL2RenderingContext, quality: number, depth: boolean): number {
  if (!Number.isInteger(quality)) {
    throw new Context3DError("operation", "Context3D experiment: invalid antialiasing quality");
  }
  if (quality < 2) {
    return 0;
  }

  const color: Int32Array = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA8, gl.SAMPLES);
  const stencil: Int32Array | null = depth
    ? gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, gl.SAMPLES)
    : null;
  let samples = 0;
  // Quality is a hardware-dependent request; bound this experiment to 4x.
  for (let i = 0; i < color.length; i++) {
    const count = color[i];
    if (count > samples && count <= Math.min(quality, 4) && (!stencil || stencil.includes(count))) {
      samples = count;
    }
  }

  return samples;
}
