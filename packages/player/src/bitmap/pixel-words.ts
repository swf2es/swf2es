// Runs of a store's pixels to and from what a script holds of them: a
// ByteArray's bytes and a Vector's numbers, unmultiplied ARGB words both.
// Long runs go through the native module, four pixels at a time.
import { bitmapKernel } from "./kernel.js";
import { premultiply, readColor } from "./pixel-format.js";

/**
 * Whether a typed array's words are little-endian here: a store's pixels
 * are ARGB words in the host's order, so a ByteArray's bytes in the same
 * order are its words as they are, and in the other each reversed.
 */
export const HOST_LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** `w` with its four bytes in the other order. */
function reversed(w: number): number {
  return (w << 24) | ((w & 0xff00) << 8) | ((w >>> 8) & 0xff00) | (w >>> 24);
}

// A run of pixels set from or read into words, each kind by a loop of its
// own with nothing to decide inside: the byte order, whether the store is
// opaque and what holds the words are settled once a call, not once a
// pixel, and each loop sees one kind of array.

/** `n` of `pixels` from `to` set from unmultiplied ARGB `words` from `from`, reversed first where `swap`. */
export function setRun(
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
export function setRunOf(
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
export function wordsOf(
  words: Uint32Array,
  values: ArrayLike<number>,
  from: number,
  n: number,
): void {
  for (let i = 0; i < n; i++) {
    words[i] = values[from + i];
  }
}

/** `n` of `words` from `from` into `values` from `to`, as they are. */
export function valuesOf(
  values: number[],
  to: number,
  words: Uint32Array,
  from: number,
  n: number,
): void {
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
export const SCRATCH = new Uint32Array(1 << 16);

/** The bytes of `n` of `words` from `at`. */
export function bytesOf(words: Uint32Array, at: number, n: number): Uint8Array {
  return new Uint8Array(words.buffer, words.byteOffset + at * 4, n * 4);
}

/**
 * The native module for runs of `run` pixels, or null: where they are too
 * few, where the realm refused it, and where the host's words are not in
 * its order, little-endian, in which it reads the store's.
 */
export function wordsKernel(run: number) {
  return run >= NATIVE_WORDS && HOST_LITTLE ? bitmapKernel() : null;
}

/** `n` of `pixels` from `from` read into `words` from `to` as their values, reversed where `swap`. */
export function getRun(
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
export function getRunOf(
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
