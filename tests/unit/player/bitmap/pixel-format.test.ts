// Flash's premultiplication arithmetic, and a texture's bytes.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  argbOf,
  premultiply,
  readColor,
  unmultiply,
} from "../../../../packages/player/dist/bitmap/pixel-format.js";
import { lcg } from "./random-stores.ts";

test("a pixel goes in premultiplied and comes back as Flash rounds it", () => {
  assert.equal(premultiply(0x80ff8040).toString(16), "80804020");
  assert.equal(unmultiply(premultiply(0x80ff8040)).toString(16), "80ff7f40");
  assert.equal(unmultiply(premultiply(0x7f3366cc)).toString(16), "7f3266cd");
  assert.equal(premultiply(0x00123456), 0);
});

test("every alpha and channel premultiplies as the division does, and divides back as the reciprocals do", () => {
  for (let a = 0; a < 256; a++) {
    const k = a === 0 ? 0 : Math.floor(0xff00 / a);
    for (let c = 0; c < 256; c++) {
      // Three channels apart, so that none spills into the next; a store may hold a channel past its alpha.
      const argb = ((a << 24) | (c << 16) | ((255 - c) << 8) | (c ^ 0x5a)) >>> 0;
      const scaled = (v: number) => (a === 0 ? 0 : Math.floor((v * a + 127) / 255));
      const divided = (v: number) => (a === 0 ? 0 : Math.min(255, (v * k + 127) >> 8));
      const of = (f: (v: number) => number) =>
        ((a << 24) | (f(c) << 16) | (f(255 - c) << 8) | f(c ^ 0x5a)) >>> 0;
      assert.equal(premultiply(argb), of(scaled), argb.toString(16));
      assert.equal(unmultiply(argb), of(divided), argb.toString(16));
      assert.equal(
        readColor(argb),
        of((v) => (v * k + 127) >> 8),
        argb.toString(16),
      );
    }
  }
});

test("a texture's bytes read back are its pixels, aligned or not", () => {
  const next = lcg(5);
  const bytes = new Uint8Array(4 * 37 + 3);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = next() >>> 24;
  }

  for (const shift of [0, 1, 2, 3]) {
    const from = bytes.subarray(shift, shift + 4 * 37);
    const expected = Array.from(
      { length: 37 },
      (_, i) =>
        ((from[i * 4 + 3] << 24) |
          (from[i * 4] << 16) |
          (from[i * 4 + 1] << 8) |
          from[i * 4 + 2]) >>>
        0,
    );
    assert.deepEqual([...argbOf(from)], expected, `shifted ${shift}`);
    assert.deepEqual(
      [...argbOf(new Uint8ClampedArray(from.buffer, from.byteOffset, from.length))],
      expected,
    );
  }
});
