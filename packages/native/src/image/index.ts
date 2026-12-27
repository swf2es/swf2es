// PNG, JPEG and GIF images through Wuffs, synchronously, in one module that
// imports nothing, kept as compress's is (instance.ts): for hosts without
// an image decoder of their own, as node, Deno and Bun are. Each call
// copies the file into the module's memory, decodes in an arena reset
// first, and copies the pixels out. Wuffs is memory safe: a corrupt image
// is refused or drawn as far as it goes, and leaves nothing for the next.
import { KeptInstance } from "../instance.js";
import { binary } from "./binary.js";

interface Exports {
  memory: WebAssembly.Memory;
  reset(): void;
  alloc(n: number): number;
  imageSize(input: number, length: number, format: number, limit: number): number;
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

/** Bytes left free after a file, as wuffs.c's JPEG_PAD, for it to end a JPEG's scan in. */
const PAD = 8;

const kept = new KeptInstance<Exports>(binary);
let traps = 0;

/**
 * A PNG's, a JPEG's or a GIF's pixels, a GIF's first frame on its logical
 * screen, transparent where the frame does not reach; null where the file
 * is not of `format`, is corrupt before its pixels begin, has more than
 * `limit` pixels, or cannot have the memory it needs, and so where the
 * module cannot be instantiated. A PNG's 16-bit samples keep their high
 * byte, as browsers' decoders keep them. No gamma or colour profile is
 * applied, nor a JPEG's EXIF orientation, which Flash ignores too.
 *
 * A file cut short or damaged further on is drawn as far as it goes, as
 * Flash draws it: a JPEG once its first scan has begun, the rest grey, and
 * a GIF once its first frame has, the rest transparent. A PNG is where its
 * chunks are whole and only its rows are too few, too many or of an unknown
 * filter, the rest black, or transparent if it has alpha. Its checksums are
 * checked as far as Flash checks them, each chunk's CRC through the IDATs
 * and zlib's Adler-32, with a byte or more after the last IDAT.
 */
export function decodeImage(
  data: Uint8Array,
  format: "png" | "jpeg" | "gif",
  limit: number = MAX_IMAGE_PIXELS,
): NativeImage | null {
  return call(data, format, limit, "decodeImage", (x) => {
    const width = x.resultWidth();
    const height = x.resultHeight();

    return {
      width,
      height,
      rgba: new Uint8Array(x.memory.buffer, x.resultPointer(), width * height * 4).slice(),
    };
  });
}

/**
 * The size decodeImage would give an image, without decoding a pixel: read
 * from its headers, and from the tables before a JPEG's first scan. Null
 * where decodeImage refuses it, but for a PNG whose compressed data is
 * wrong, which only decoding it finds.
 */
export function imageSize(
  data: Uint8Array,
  format: "png" | "jpeg" | "gif",
  limit: number = MAX_IMAGE_PIXELS,
): { width: number; height: number } | null {
  return call(data, format, limit, "imageSize", (x) => ({
    width: x.resultWidth(),
    height: x.resultHeight(),
  }));
}

/** What `read` makes of the module after its `run` of the file; null where that refused it. */
function call<T>(
  data: Uint8Array,
  format: "png" | "jpeg" | "gif",
  limit: number,
  run: "imageSize" | "decodeImage",
  read: (x: Exports) => T,
): T | null {
  try {
    return kept.call((x) => {
      x.reset();
      const at = x.alloc(data.length + PAD);
      if (at === 0) {
        return null;
      }

      new Uint8Array(x.memory.buffer, at, data.length).set(data);
      const pixels = Math.max(0, Math.min(Math.floor(limit), MAX_IMAGE_PIXELS));
      return x[run](at, data.length, FORMATS[format], pixels) === 0 ? read(x) : null;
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
