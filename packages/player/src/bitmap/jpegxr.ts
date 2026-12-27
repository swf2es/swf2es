// JPEG XR: the files a SWF loads, and BitmapData.encode's. What a load
// makes of one was measured in Flash Player 32 and adl, which agree.
// BitmapData.encode writes one as Flash does (every choice measured
// under adl; see jxr.c in @swf2es/native, which encodes it with jxrlib's
// encoder): a container of five tags and a codestream in spatial order,
// one tile, no overlap filter, one quantizer for every band and channel.
// An opaque bitmap is 24bppBGR; a transparent one 32bppPBGRA, its
// premultiplied pixels as the store keeps them, with alpha interleaved,
// and its flexbits never trimmed, as Flash's. "auto" is 4:4:4. The bytes
// are Flash's.
import {
  decodeJxrFile,
  JXR_420,
  JXR_422,
  JXR_444,
  JXR_OPAQUE,
  JXR_PREMULTIPLIED,
  jxrEncode,
} from "@swf2es/native/atf";
import { type BitmapPixels, INVALID_PIXELS } from "../display/timeline.js";
import type { BitmapStore } from "./bitmap.js";
import { areaPixels } from "./jpeg.js";
import type { PixelRect } from "./pixel-rect.js";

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

/**
 * Whether `data` is a JPEG XR file: its signature, and a directory that is
 * all there and has every tag an image needs. Flash takes one cut short of
 * that as no file it knows, and one cut later as an image it cannot read.
 */
export function isJpegXr(data: Uint8Array): boolean {
  const tags = directoryOf(data);
  return tags !== null && [FORMAT, WIDTH, HEIGHT, CODESTREAM].every((tag) => tags.has(tag));
}

/**
 * The pixels of a JPEG XR file: 24bppBGR and 24bppRGB, both read as BGR,
 * and 32bppBGR opaque; 32bppPBGRA as it is; 32bppBGRA premultiplied as a
 * PNG's. One that is corrupt or of another pixel format is a bitmap Flash
 * cannot read, though its load completes.
 */
export function decodeJpegXr(data: Uint8Array): BitmapPixels {
  // jxrlib makes what it can of a codestream cut short, which Flash refuses.
  const tags = directoryOf(data);
  const end = (tags?.get(CODESTREAM) ?? 0) + (tags?.get(CODESTREAM_LENGTH) ?? 0);
  const image = end > data.length ? null : decodeJxrFile(data);
  if (image === null) {
    return INVALID_PIXELS;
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

/** JPEGXREncoderOptions' colorSpace as the encoder's subsampling; undefined for none of them. */
export const JPEG_XR_COLOR_SPACES: Readonly<Record<string, number>> = {
  auto: JXR_444,
  "4:4:4": JXR_444,
  "4:2:2": JXR_422,
  "4:2:0": JXR_420,
};

/**
 * `rect` of the store, clipped to it and not empty, as a JPEG XR file at
 * `quantization` (0, lossless, to 100), with a colour space of
 * JPEG_XR_COLOR_SPACES and `trimFlexBits` 0 to 15.
 */
export function encodeJpegXr(
  store: BitmapStore,
  rect: PixelRect,
  quantization: number,
  colorSpace: string,
  trimFlexBits: number,
): Uint8Array {
  return jxrEncode(areaPixels(store, rect), rect.width, rect.height, {
    alpha: store.transparent,
    quantization,
    subsampling: JPEG_XR_COLOR_SPACES[colorSpace],
    trimFlexBits,
  });
}
