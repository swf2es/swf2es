// How a bitmap keeps a pixel, and what turns one into another kind: ARGB,
// premultiplied by alpha, as Flash keeps them, so that setPixel32
// premultiplies and getPixel32 divides back, with the arithmetic Flash's
// does (Ruffle's bitmapdata_accuracy tabulates every alpha and value):
// premultiplied c' = (c * a + 127) / 255, and back
// c = (c' * floor(0xFF00 / a) + 127) >> 8, 0 for alpha 0. Whole bitmaps go
// to the RGBA bytes a texture holds, and come back from them.
import type { PixelRect } from "./pixel-rect.js";

/** Whether a word's low byte comes first in memory, as on every machine a browser runs on. */
export const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** The reciprocals Flash divides alpha out with, 8.8 fixed point. */
const RECIPROCAL = new Uint32Array(256);
for (let a = 1; a < 256; a++) {
  RECIPROCAL[a] = Math.floor(0xff00 / a);
}

/**
 * `argb` with its colour channels premultiplied by its alpha: each the
 * nearest whole number to c * a / 255, which (t + (t >> 8)) >> 8 of
 * t = c * a + 128 is with no division, red and blue at once in the two
 * halves of a word. No test but the solid pixel's, which most are: a run
 * of every alpha takes the one way through.
 */
export function premultiply(argb: number): number {
  const a = argb >>> 24;
  if (a === 255) {
    return argb >>> 0;
  }

  const rb = (Math.imul(argb & 0xff00ff, a) + 0x800080) | 0;
  const g = ((argb >>> 8) & 0xff) * a + 0x80;
  return (
    ((a << 24) |
      (((rb + ((rb >>> 8) & 0xff00ff)) >>> 8) & 0xff00ff) |
      ((g + (g >>> 8)) & 0xff00)) >>>
    0
  );
}

/**
 * `premultiply` of `rgb`'s colour at alpha `a`, as the int32 a typed array
 * stores the same: setPixel's and setPixel32's, without premultiply's
 * branch and uint32 result, which measured slower there in V8.
 */
export function premultipliedBits(rgb: number, a: number): number {
  const rb = (Math.imul(rgb & 0xff00ff, a) + 0x800080) | 0;
  const g = ((rgb >>> 8) & 0xff) * a + 0x80;
  return (
    (a << 24) | (((rb + ((rb >>> 8) & 0xff00ff)) >>> 8) & 0xff00ff) | ((g + (g >>> 8)) & 0xff00)
  );
}

/** A premultiplied pixel with its alpha divided back out; a clear one's reciprocal is 0, and so is it. */
export function unmultiply(pixel: number): number {
  const a = pixel >>> 24;
  if (a === 255) {
    return pixel >>> 0;
  }

  const k = RECIPROCAL[a];
  const r = Math.min(255, (((pixel >>> 16) & 0xff) * k + 127) >> 8);
  const g = Math.min(255, (((pixel >>> 8) & 0xff) * k + 127) >> 8);
  const b = Math.min(255, ((pixel & 0xff) * k + 127) >> 8);
  return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
}

/**
 * When setPixels ends within a row, or AVM1 writes a straight colour
 * through pixelDissolve or SWF 8 threshold, a channel can exceed alpha.
 * Flash's pixel reads OR the divided channels together without clipping.
 */
export function readColor(pixel: number): number {
  const a = pixel >>> 24;
  const k = RECIPROCAL[a];
  const r = (((pixel >>> 16) & 255) * k + 127) >> 8;
  const g = (((pixel >>> 8) & 255) * k + 127) >> 8;
  const b = ((pixel & 255) * k + 127) >> 8;
  return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
}

/** A premultiplied pixel's channels scaled by an alpha, as Flash's alpha bitmap scales them. */
export function scale(p: number, a: number): number {
  return a === 255 ? p >>> 0 : scaleBy(p, a);
}

/** A premultiplied pixel's channels times `n` / 256, rounded down: red and blue at once, then alpha and green. */
export function scaleBy(p: number, n: number): number {
  const rb = (p & 0xff00ff) * n;
  const ag = ((p >>> 8) & 0xff00ff) * n;
  return (((rb >>> 8) & 0xff00ff) | (ag & 0xff00ff00)) >>> 0;
}

/** Premultiplied ARGB as the RGBA bytes a texture holds, still premultiplied. */
export function rgbaOf(pixels: Uint32Array): Uint8Array {
  const out = new Uint8Array(pixels.length * 4);
  rgbaInto(pixels, out);
  return out;
}

/**
 * rgbaOf into `out`, `pixels.length * 4` bytes or more, as a texture
 * uploaded again and again takes it; `opaque`, every alpha 255, as an
 * opaque store holding alpha draws (BitmapStore's drawable); with `part`,
 * that part alone of a store `width` across, the rest of `out` left as it
 * is. Little-endian, a pixel is a word whose red and blue swap, written
 * whole rather than a byte at a time.
 */
export function rgbaInto(
  pixels: Uint32Array,
  out: Uint8Array,
  opaque = false,
  width = pixels.length,
  part: PixelRect | null = null,
): void {
  if (out.length < pixels.length * 4) {
    throw new RangeError(`${out.length} bytes hold no ${pixels.length} pixels`);
  }

  const alpha = opaque ? 0xff000000 : 0;
  // All of them follow one another: one row.
  const rows = part ? part.height : 1;
  const across = part ? part.width : pixels.length;
  const first = part ? part.y * width + part.x : 0;
  if (LITTLE_ENDIAN && out.byteOffset % 4 === 0) {
    const words = new Uint32Array(out.buffer, out.byteOffset, pixels.length);
    for (let row = 0; row < rows; row++) {
      const start = first + row * width;
      for (let x = 0; x < across; x++) {
        const p = pixels[start + x] | alpha;
        words[start + x] = (p & 0xff00ff00) | ((p >>> 16) & 0xff) | ((p & 0xff) << 16);
      }
    }

    return;
  }

  for (let row = 0; row < rows; row++) {
    const start = first + row * width;
    for (let i = start; i < start + across; i++) {
      const p = pixels[i] | alpha;
      const j = i * 4;
      out[j] = (p >>> 16) & 0xff;
      out[j + 1] = (p >>> 8) & 0xff;
      out[j + 2] = p & 0xff;
      out[j + 3] = p >>> 24;
    }
  }
}

/** RGBA bytes read from a texture as premultiplied ARGB. */
export function argbOf(bytes: Uint8Array | Uint8ClampedArray): Uint32Array {
  const out = new Uint32Array(bytes.length / 4);
  // A readback is a whole store's pixels: swapping red and blue in whole words is several times
  // faster than gathering four bytes for each.
  if (LITTLE_ENDIAN && bytes.byteOffset % 4 === 0) {
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, out.length);
    for (let i = 0; i < out.length; i++) {
      const p = words[i];
      out[i] = ((p & 0xff00ff00) | ((p >>> 16) & 0xff) | ((p & 0xff) << 16)) >>> 0;
    }

    return out;
  }

  for (let i = 0; i < out.length; i++) {
    const j = i * 4;
    out[i] = ((bytes[j + 3] << 24) | (bytes[j] << 16) | (bytes[j + 1] << 8) | bytes[j + 2]) >>> 0;
  }

  return out;
}
