// The JPEG XR files a SWF loads, read as Flash Player 32 and adl, which
// agree, read them. Apart from jpegxr.ts, as a thread that decodes them
// (jpegxr-thread.ts) loads this and native's decoder alone.
import { decodeJxrFile, JXR_OPAQUE, JXR_PREMULTIPLIED } from "@swf2es/native/atf";
import type { BitmapPixels } from "../display/timeline.js";

/** The tags of a JPEG XR file's directory that an image needs, and that of its codestream's length. */
const FORMAT = 0xbc01;
const WIDTH = 0xbc80;
const HEIGHT = 0xbc81;
const CODESTREAM = 0xbcc0;
const CODESTREAM_LENGTH = 0xbcc1;

/** The directory of a JPEG XR file, each tag's value or where it is; null for another file, or one cut short of it. */
function directoryOf(data: Uint8Array): Map<number, number> | null {
  if (data.length < 8 || data[0] !== 0x49 || data[1] !== 0x49 || data[2] !== 0xbc || data[3] > 1) {
    return null;
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const entries = view.getUint32(4, true) + 2;
  if (entries > data.length) {
    return null;
  }

  const count = view.getUint16(entries - 2, true);
  if (entries + count * 12 > data.length) {
    return null;
  }

  const tags = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const at = entries + i * 12;
    tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
  }

  return tags;
}

/** The directory of a JPEG XR file that has every tag an image needs, else null. */
function imageTags(data: Uint8Array): Map<number, number> | null {
  const tags = directoryOf(data);
  return tags && [FORMAT, WIDTH, HEIGHT, CODESTREAM].every((tag) => tags.has(tag)) ? tags : null;
}

/**
 * Whether `data` is a JPEG XR file: its signature, and a directory that is
 * all there and has every tag an image needs. Flash takes one cut short of
 * that as no file it knows, and one cut later as an image it cannot read.
 */
export function isJpegXr(data: Uint8Array): boolean {
  return imageTags(data) !== null;
}

/** How many pixels a JPEG XR file's directory says it has, none of them decoded; 0 for any other file. */
export function jpegXrArea(data: Uint8Array): number {
  const tags = imageTags(data);
  return (tags?.get(WIDTH) ?? 0) * (tags?.get(HEIGHT) ?? 0);
}

/**
 * The pixels of a JPEG XR file: 24bppBGR and 24bppRGB, both read as BGR,
 * and 32bppBGR opaque; 32bppPBGRA as it is; 32bppBGRA premultiplied as a
 * PNG's. Null for one that is corrupt or of another pixel format.
 */
export function readJpegXr(data: Uint8Array): BitmapPixels | null {
  // jxrlib makes what it can of a codestream cut short, which Flash refuses.
  const tags = directoryOf(data);
  const end = (tags?.get(CODESTREAM) ?? 0) + (tags?.get(CODESTREAM_LENGTH) ?? 0);
  const image = end > data.length ? null : decodeJxrFile(data);
  if (image === null) {
    return null;
  }

  const { width, height, alpha } = image;
  const pixels = new Uint32Array(image.pixels.buffer, image.pixels.byteOffset, width * height);
  if (alpha === JXR_OPAQUE) {
    return { width, height, transparent: false, pixels };
  }

  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const a = p >>> 24;
    const r = (p >> 16) & 0xff;
    const g = (p >> 8) & 0xff;
    const b = p & 0xff;
    if (alpha === JXR_PREMULTIPLIED) {
      // A lossy file's colour can pass its alpha, which a store's never does.
      if (r > a || g > a || b > a) {
        pixels[i] =
          ((a << 24) | (Math.min(r, a) << 16) | (Math.min(g, a) << 8) | Math.min(b, a)) >>> 0;
      }
    } else if (a !== 255) {
      pixels[i] =
        ((a << 24) | (((r * a) >> 8) << 16) | (((g * a) >> 8) << 8) | ((b * a) >> 8)) >>> 0;
    }
  }

  return { width, height, transparent: true, pixels };
}
