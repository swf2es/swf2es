// JPEG XR: the files a SWF loads (jpegxr-file.ts), and BitmapData.encode's.
// BitmapData.encode writes one as Flash does (every choice measured
// under adl; see jxr.c in @swf2es/native, which encodes it with jxrlib's
// encoder): a container of five tags and a codestream in spatial order,
// one tile, no overlap filter, one quantizer for every band and channel.
// An opaque bitmap is 24bppBGR; a transparent one 32bppPBGRA, its
// premultiplied pixels as the store keeps them, with alpha interleaved,
// and its flexbits never trimmed, as Flash's. "auto" is 4:4:4. The bytes
// are Flash's.
import { JXR_420, JXR_422, JXR_444, jxrEncode } from "@swf2es/native/atf";
import { type BitmapPixels, INVALID_PIXELS } from "../display/timeline.js";
import type { JpegXrDecode } from "../hosts.js";
import type { BitmapStore } from "./bitmap.js";
import { areaPixels } from "./jpeg.js";
import { readJpegXr } from "./jpegxr-file.js";
import type { PixelRect } from "./pixel-rect.js";

/** The pixels of a JPEG XR file a load brought: those of one Flash cannot read, whose load completes, are INVALID_PIXELS. */
export function decodeJpegXr(data: Uint8Array): BitmapPixels {
  return readJpegXr(data) ?? INVALID_PIXELS;
}

/**
 * The most pixels of JPEG XR the player decodes itself at a time, on its
 * own thread: 512 by 512, some 6 ms on a desktop.
 */
const OWN_PIXELS = 1 << 18;

/** A host's decoding of JPEG XR on other threads (JpegXrDecode), for one player. */
export class JpegXrThreads {
  /** @param host The host's, let go of once it failed: the player then decodes the rest itself. */
  constructor(public host: JpegXrDecode | null) {}

  /** Whether `pixels`, too many for the player's own thread, are for the host's to decode. */
  take(pixels: number): boolean {
    return this.host !== null && pixels > OWN_PIXELS;
  }

  /**
   * decodeJpegXr's pixels, by the host; by the player where the host's
   * threads fail, and for a file they gave none of, as one with a policy
   * of its own that lets it run no WebAssembly does not tell.
   */
  async decode(data: Uint8Array): Promise<BitmapPixels> {
    let pixels: BitmapPixels | null = null;
    try {
      pixels = (await this.host?.(data)) ?? null;
    } catch {
      this.host = null;
    }

    return pixels ?? decodeJpegXr(data);
  }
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
