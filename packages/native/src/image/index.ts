// PNG, JPEG and GIF images through Wuffs, synchronously, in one module that
// imports nothing, kept as compress's is (instance.ts): for hosts without
// an image decoder of their own, as node, Deno and Bun are. Each call
// copies the file into the module's memory, decodes in an arena reset
// first, and copies the pixels out. Wuffs is memory safe: a corrupt image
// is refused, and leaves nothing behind for the next.
import { KeptInstance } from "../instance.js";
import { binary } from "./binary.js";

interface Exports {
  memory: WebAssembly.Memory;
  reset(): void;
  alloc(n: number): number;
  decodeImage(input: number, length: number, format: number, limit: number): number;
  resultPointer(): number;
  resultWidth(): number;
  resultHeight(): number;
}

/** An image's pixels: straight (not premultiplied) RGBA, rows from the top, unpadded. */
export interface NativeImage {
  width: number;
  height: number;
  rgba: Uint8Array<ArrayBuffer>;
}

/** The formats, as root.zig numbers them. */
const FORMATS = { png: 0, jpeg: 1, gif: 2 } as const;

/**
 * The most pixels an image may have: 2^25, a 128 MiB RGBA image, whose
 * decoding fits the module's memory of 1 GiB with a progressive JPEG's
 * coefficients beside it. It bounds memory, not what Flash does: though a
 * BitmapData it constructs holds at most 2^24 - 1 pixels, Flash's Loader
 * decodes a PNG of 16384 by 16384, 2^28, into a Bitmap of that size.
 */
export const MAX_IMAGE_PIXELS = 1 << 25;

const kept = new KeptInstance<Exports>(binary);
let traps = 0;

/**
 * A PNG's, a JPEG's or a GIF's pixels, a GIF's first frame on its logical
 * screen, transparent where the frame does not reach; null where the file
 * is not of `format`, is corrupt or truncated, has more than `limit`
 * pixels, or cannot have the memory it needs, and so where the module
 * cannot be instantiated. A PNG's 16-bit samples keep their high byte, as
 * browsers' decoders keep them. A PNG's checksums are checked as far as
 * Flash checks them, each chunk's CRC through the IDATs and zlib's
 * Adler-32, with a byte or more after the last IDAT; a JPEG without a scan
 * is refused, as Flash refuses it. No gamma or colour profile is applied,
 * nor a JPEG's EXIF orientation, which Flash ignores too.
 */
export function decodeImage(
  data: Uint8Array,
  format: "png" | "jpeg" | "gif",
  limit: number = MAX_IMAGE_PIXELS,
): NativeImage | null {
  try {
    return kept.call((x) => {
      x.reset();
      const at = x.alloc(data.length);
      if (at === 0) {
        return null;
      }

      new Uint8Array(x.memory.buffer, at, data.length).set(data);
      const pixels = Math.max(0, Math.min(Math.floor(limit), MAX_IMAGE_PIXELS));
      if (x.decodeImage(at, data.length, FORMATS[format], pixels) !== 0) {
        return null;
      }

      const width = x.resultWidth();
      const height = x.resultHeight();

      return {
        width,
        height,
        rgba: new Uint8Array(x.memory.buffer, x.resultPointer(), width * height * 4).slice(),
      };
    });
  } catch {
    // A trap, which let the instance go, or a host that refused the module or its memory.
    traps++;
    return null;
  }
}

/** How many calls have thrown, for the fuzzer: each was refused, and none should have been. */
export function imageTraps(): number {
  return traps;
}

/** The module's memory now, for measuring: 0 when no instance is kept. */
export function imageMemoryInUse(): number {
  return kept.memory;
}
