import type { TextureFormat } from "../backend.js";
import type { MultisampleTarget } from "./multisample.js";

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

/**
 * GL's internal format for an uncompressed texture's storage. The packed formats are kept
 * at 8 bits a channel, as AIR draws into them, their texels widened on upload as Direct3D
 * samples them; 5:6:5 has no alpha to read but 1.
 */
export function storageFormat(gl: WebGL2RenderingContext, format: TextureFormat): number {
  switch (format) {
    case "bgrPacked565":
      return gl.RGB8;
    case "rgbaHalfFloat":
      return gl.RGBA16F;
    default:
      return gl.RGBA8;
  }
}
