// A rect of a bitmap's pixels read into and set from what a script holds:
// a Vector's numbers (getValues, setValues) and a ByteArray's bytes
// (getBytes, setBytes), unmultiplied ARGB words both. The rect lies within
// the bitmap, `stride` pixels a row. Long runs of pixels go through the
// native module, four at a time, the rest through the loops here. A bitmap's
// words are in the host's byte order, so bytes in that order are the words
// as they are, and in the other each reversed (`swap`).
import {
  WORDS_PLAIN,
  WORDS_PREMULTIPLY,
  WORDS_SOLID,
  WORDS_UNMULTIPLY,
} from "@swf2es/native/render";
import { bitmapKernel } from "./kernel.js";
import { LITTLE_ENDIAN, premultiply, readColor } from "./pixel-format.js";
import type { PixelRect } from "./pixel-rect.js";

/** `w` with its four bytes in the other order. */
function reversed(w: number): number {
  return (w << 24) | ((w & 0xff00) << 8) | ((w >>> 8) & 0xff00) | (w >>> 24);
}

// A run of pixels set from or read into words, each kind by a loop of its
// own with nothing to decide inside: the byte order, whether the store is
// opaque and what holds the words are settled once a call, not once a
// pixel, and each loop sees one kind of array.

/** `n` of `pixels` from `to` set from unmultiplied ARGB `words` from `from`, reversed first where `swap`. */
function setRun(
  pixels: Uint32Array,
  to: number,
  words: Uint32Array,
  from: number,
  n: number,
  swap: boolean,
  transparent: boolean,
): void {
  if (!transparent) {
    // Alpha 255 premultiplies to itself.
    if (swap) {
      for (let i = 0; i < n; i++) {
        pixels[to + i] = reversed(words[from + i]) | 0xff000000;
      }
    } else {
      for (let i = 0; i < n; i++) {
        pixels[to + i] = words[from + i] | 0xff000000;
      }
    }
  } else if (swap) {
    for (let i = 0; i < n; i++) {
      pixels[to + i] = premultiply(reversed(words[from + i]));
    }
  } else {
    for (let i = 0; i < n; i++) {
      pixels[to + i] = premultiply(words[from + i]);
    }
  }
}

/** The fewest pixels of a run that setRunOf writes through a view of it, an object made for it. */
const VIEWED_RUN = 64;

/** `setRun` from a Vector's elements, an array of numbers. */
function setRunOf(
  pixels: Uint32Array,
  to: number,
  values: ArrayLike<number>,
  from: number,
  n: number,
  transparent: boolean,
): void {
  if (transparent) {
    for (let i = 0; i < n; i++) {
      pixels[to + i] = premultiply(values[from + i] | 0);
    }
  } else if (from === 0 && n >= VIEWED_RUN) {
    // A Vector's elements from its start, as a rect as wide as the store takes them, into a view
    // of the run: V8 runs this loop a quarter faster than the one below (setVector-opaque in
    // tests/bench/players.ts, 38 to 27 ms in Chrome). One loop walking two indices for every run
    // was as fast as this in isolation, but 20% slower here in Chrome 159 (27 to 32.5 ms).
    const run = pixels.subarray(to, to + n);
    for (let i = 0; i < n; i++) {
      run[i] = values[i] | 0xff000000;
    }
  } else {
    for (let i = 0; i < n; i++) {
      pixels[to + i] = values[from + i] | 0xff000000;
    }
  }
}

/**
 * `n` of `values` from `from` into `words` from 0, as words: by a loop, as
 * TypedArray.prototype.set from an array of doubles is slower than one in V8
 * (82 against 33 ms for 100 copies of 640 by 480 in node 24).
 */
function wordsOf(words: Uint32Array, values: ArrayLike<number>, from: number, n: number): void {
  for (let i = 0; i < n; i++) {
    words[i] = values[from + i];
  }
}

/** `n` of `words` from `from` into `values` from `to`, as they are. */
function valuesOf(values: number[], to: number, words: Uint32Array, from: number, n: number): void {
  for (let i = 0; i < n; i++) {
    values[to + i] = words[from + i];
  }
}

/**
 * The fewest pixels of a run that the native module makes rather than the
 * loops here: four at a time there, but copied in and out.
 */
const NATIVE_WORDS = 1024;

/**
 * A Vector's elements on their way to or from the native module, which
 * reads and writes no array of numbers: so many at a time, as words that
 * stay in the processor's cache between the two. 256 KB measured best in
 * Chrome 159: setVector-transparent 65 ms at 64 KB, 53-57.5 at 256 KB and
 * 57-60.5 at 1 MB, with getVector the same way.
 */
const SCRATCH = new Uint32Array(1 << 16);

/** Room for `length` words, to be written before they are read: SCRATCH where it holds them. */
export function scratchWords(length: number): Uint32Array {
  return length <= SCRATCH.length ? SCRATCH : new Uint32Array(length);
}

/** The bytes of `n` of `words` from `at`. */
function bytesOf(words: Uint32Array, at: number, n: number): Uint8Array {
  return new Uint8Array(words.buffer, words.byteOffset + at * 4, n * 4);
}

/**
 * The native module for runs of `run` pixels, or null: where they are too
 * few, where the realm refused it, and where the host's words are not in
 * its order, little-endian, in which it reads the store's.
 */
function wordsKernel(run: number) {
  return run >= NATIVE_WORDS && LITTLE_ENDIAN ? bitmapKernel() : null;
}

/** `n` of `pixels` from `from` read into `words` from `to` as their values, reversed where `swap`. */
function getRun(
  words: Uint32Array,
  to: number,
  pixels: Uint32Array,
  from: number,
  n: number,
  swap: boolean,
  transparent: boolean,
): void {
  if (!transparent) {
    // An opaque store's pixels are their values.
    if (swap) {
      for (let i = 0; i < n; i++) {
        words[to + i] = reversed(pixels[from + i]);
      }
    } else {
      words.set(pixels.subarray(from, from + n), to);
    }
  } else if (swap) {
    for (let i = 0; i < n; i++) {
      words[to + i] = reversed(readColor(pixels[from + i]));
    }
  } else {
    for (let i = 0; i < n; i++) {
      words[to + i] = readColor(pixels[from + i]);
    }
  }
}

/** `getRun` into a Vector's elements, an array of numbers. */
function getRunOf(
  values: number[],
  to: number,
  pixels: Uint32Array,
  from: number,
  n: number,
  transparent: boolean,
): void {
  if (transparent) {
    for (let i = 0; i < n; i++) {
      values[to + i] = readColor(pixels[from + i]);
    }
  } else {
    for (let i = 0; i < n; i++) {
      values[to + i] = pixels[from + i];
    }
  }
}

/** As many zeros as `packedDoubles` copies at once. */
const ZEROS_LENGTH = 1 << 15;
const ZEROS: number[] = [0.5];
ZEROS.pop();
while (ZEROS.length < ZEROS_LENGTH) {
  ZEROS.push(0);
}

/**
 * An array of `length` zeros as a Vector.<uint> keeps its elements, packed
 * doubles (vector-elements.ts), made at once: pushed one by one it grows
 * over and over, each time copied, which cost more than reading a bitmap's
 * pixels into it; `new Array(length)` is made at once but has holes, and
 * a site that stores into one such array takes every Vector's elements
 * for holey from then on. A slice or a concat of packed doubles is packed
 * doubles, allocated once at its length.
 */
export function packedDoubles(length: number): number[] {
  if (length <= ZEROS_LENGTH) {
    return ZEROS.slice(0, length);
  }

  const parts: number[][] = [];
  for (let left = length - ZEROS_LENGTH; left >= ZEROS_LENGTH; left -= ZEROS_LENGTH) {
    parts.push(ZEROS);
  }

  parts.push(ZEROS.slice(0, length % ZEROS_LENGTH));
  return ZEROS.concat(...parts);
}

/** `c`'s pixels, row by row, as a Vector.<uint>'s elements. */
export function getValues(
  pixels: Uint32Array,
  stride: number,
  c: PixelRect,
  transparent: boolean,
): number[] {
  const count = c.width * c.height;
  const out = packedDoubles(count);
  // Rows as wide as the store follow one another in it: one run.
  const run = c.width === stride ? count : c.width;
  // Only a transparent store's pixels are worked on: divided in the module, then taken as numbers.
  const kernel = transparent ? wordsKernel(run) : null;
  for (let k = 0, row = c.y * stride + c.x; k < count; k += run, row += stride) {
    let done = 0;
    while (kernel && done < run) {
      const n = Math.min(SCRATCH.length, run - done);
      const from = bytesOf(pixels, row + done, n);
      const made = kernel.words(bytesOf(SCRATCH, 0, n), from, WORDS_UNMULTIPLY, false) >> 2;
      valuesOf(out, k + done, SCRATCH, 0, made);
      done += made;
      if (made < n) {
        break;
      }
    }

    getRunOf(out, k + done, pixels, row + done, run - done, transparent);
  }

  return out;
}

/** `r`'s pixels, row by row, in the byte order given, into `bytes` from `at`, which has room for them. */
export function getBytes(
  pixels: Uint32Array,
  stride: number,
  r: PixelRect,
  transparent: boolean,
  bytes: Uint8Array,
  at: number,
  littleEndian: boolean,
): void {
  const count = r.width * r.height;
  const run = r.width === stride ? count : r.width;
  // An opaque store's pixels in the host's order are copied as they are, which the module would not hasten.
  const kernel = transparent || !littleEndian ? wordsKernel(run) : null;
  const kind = transparent ? WORDS_UNMULTIPLY : WORDS_PLAIN;
  // What is left to the loops here writes words, which a typed array holds at a multiple of four alone.
  const aligned = ((bytes.byteOffset + at) & 3) === 0;
  const swap = littleEndian !== LITTLE_ENDIAN;
  // An opaque store's words in the host's order are its pixels' bytes, copied as bytes wherever
  // they land, with no words made between.
  const plain = !transparent && !swap;
  for (let k = 0, row = r.y * stride + r.x; k < count; k += run, row += stride) {
    const to = at + k * 4;
    if (plain) {
      bytes.set(bytesOf(pixels, row, run), to);
      continue;
    }

    const into = bytes.subarray(to, to + run * 4);
    const done = kernel
      ? kernel.words(into, bytesOf(pixels, row, run), kind, !littleEndian) >> 2
      : 0;
    if (done === run) {
      continue;
    }

    const left = run - done;
    // Unaligned, the words are made in the scratch row and copied, rather than in a row made for each.
    const words = aligned
      ? new Uint32Array(bytes.buffer, bytes.byteOffset + to + done * 4, left)
      : scratchWords(left);
    getRun(words, 0, pixels, row + done, left, swap, transparent);
    if (!aligned) {
      into.set(bytesOf(words, 0, left), done * 4);
    }
  }
}

/** `c`'s pixels set, row by row, from `values`, a Vector's elements, as far as they go; how many were. */
export function setValues(
  pixels: Uint32Array,
  stride: number,
  c: PixelRect,
  transparent: boolean,
  values: ArrayLike<number>,
): number {
  const count = Math.min(values.length, c.width * c.height);
  const run = c.width === stride ? count : c.width;
  // A transparent store's long runs: the numbers copied as words into the scratch row, which
  // stays in the processor's cache, then premultiplied four at a time in the native module
  // (setVector-transparent in tests/bench/players.ts, 116 to 64 ms in Chrome). An opaque
  // store's loop here costs what that copy alone does, so it stays.
  const kernel = transparent ? wordsKernel(run) : null;
  for (let k = 0, row = c.y * stride + c.x; k < count; k += run, row += stride) {
    const n = Math.min(run, count - k);
    let done = 0;
    while (kernel && done < n) {
      const m = Math.min(SCRATCH.length, n - done);
      wordsOf(SCRATCH, values, k + done, m);
      const into = bytesOf(pixels, row + done, m);
      const made = kernel.words(into, bytesOf(SCRATCH, 0, m), WORDS_PREMULTIPLY, false) >> 2;
      done += made;
      if (made < m) {
        break;
      }
    }

    setRunOf(pixels, row + done, values, k + done, n - done, transparent);
  }

  return count;
}

/**
 * `c`'s first `count` pixels set, row by row, from `bytes` from `at`, in the
 * byte order given. Flash converts a row only after reading all of its
 * words, so the last, where `count` ends within it, holds them as they
 * came: how many it holds so.
 */
export function setBytes(
  pixels: Uint32Array,
  stride: number,
  c: PixelRect,
  transparent: boolean,
  bytes: Uint8Array,
  at: number,
  count: number,
  littleEndian: boolean,
): number {
  const tail = count % c.width;
  const complete = count - tail;
  const run = c.width === stride ? complete : c.width;
  const kernel = wordsKernel(run);
  const kind = transparent ? WORDS_PREMULTIPLY : WORDS_SOLID;
  const swap = littleEndian !== LITTLE_ENDIAN;
  // What is left to the loops here reads words, which a typed array holds at a multiple
  // of four alone: from elsewhere the bytes are copied to one first.
  let words: Uint32Array | null = null;
  for (let k = 0, row = c.y * stride + c.x; k < complete; k += run, row += stride) {
    const from = at + k * 4;
    const done = kernel
      ? kernel.words(
          bytesOf(pixels, row, run),
          bytes.subarray(from, from + run * 4),
          kind,
          !littleEndian,
        ) >> 2
      : 0;
    if (done === run) {
      continue;
    }

    if (!words) {
      const offset = bytes.byteOffset + at;
      words =
        (offset & 3) === 0
          ? new Uint32Array(bytes.buffer, offset, count)
          : new Uint32Array(bytes.slice(at, at + count * 4).buffer);
    }

    setRun(pixels, row + done, words, k + done, run - done, swap, transparent);
  }

  if (tail !== 0) {
    const row = (c.y + complete / c.width) * stride + c.x;
    const last = new DataView(bytes.buffer, bytes.byteOffset + at + complete * 4, tail * 4);
    for (let i = 0; i < tail; i++) {
      pixels[row + i] = last.getUint32(i * 4, littleEndian);
    }
  }

  return tail;
}
