// Random numbers, the same every run, and stores of random pixels, for the
// tests of the store and of what is done to it.
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { premultiply } from "../../../../packages/player/dist/bitmap/pixel-format.js";

/** A 32-bit LCG's next numbers, as a function. */
export function lcg(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

/** A store of `w` by `h` of random pixels, kept as `transparent` keeps them; some clear, some solid. */
export function randomStore(
  next: () => number,
  w: number,
  h: number,
  transparent: boolean,
): BitmapStore {
  const store = new BitmapStore(w, h, transparent, 0);
  const pixels = store.pixels;
  for (let i = 0; i < pixels.length; i++) {
    const k = next() % 4;
    const a = k === 0 ? 0 : k === 1 ? 255 : next() >>> 24;
    pixels[i] = store.premultiplied(((a << 24) | (next() & 0xffffff)) >>> 0);
  }

  store.changed();
  return store;
}

/** A generator of numbers from 0 to 2^32 - 1, the same every run. */
export function generator(seed: number): () => number {
  let x = seed;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
}

/** A store of random pixels, of few colours where `few`, transparent or opaque, holding alpha or not. */
export function shuffledStore(next: () => number, few: boolean): BitmapStore {
  const width = 1 + (next() % 24);
  const height = 1 + (next() % 24);
  const transparent = next() % 2 === 0;
  const store = new BitmapStore(width, height, transparent, 0);
  const colours = [next(), next(), next()];
  const pixels = store.pixels;
  for (let i = 0; i < pixels.length; i++) {
    const argb = few ? colours[next() % 3] : next();
    pixels[i] = store.premultiplied(argb);
  }

  // An opaque store an erase left alpha in.
  if (!transparent && next() % 3 === 0) {
    store.holdsAlpha = true;
    for (let i = 0; i < pixels.length; i += 3) {
      pixels[i] = premultiply((next() & 0xff000000) | (pixels[i] & 0xffffff));
    }
  }

  return store;
}
