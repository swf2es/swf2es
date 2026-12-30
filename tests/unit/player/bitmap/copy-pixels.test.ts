// copyPixels' gaps in place, its masks, which the store may be itself, the
// alpha opaque stores hold, and plain copies.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { threshold } from "../../../../packages/player/dist/bitmap/ops.js";
import { premultiply } from "../../../../packages/player/dist/bitmap/pixel-format.js";

test("a copy in place moved right and down by no more than its rect leaves what lay past the edge empty", () => {
  const store = new BitmapStore(16, 16, false, 0);
  const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  // The rect, the point, and the gaps: none where it moves left or up, or further than its size.
  assert.deepEqual(store.copyGaps(rect(-3, 2, 8, 4), 3, 4), [rect(3, 4, 3, 4)]);
  assert.deepEqual(store.copyGaps(rect(-3, 2, 8, 4), 5, 6), [rect(5, 6, 3, 4)]);
  assert.deepEqual(store.copyGaps(rect(-3, 2, 8, 4), 6, 3), []);
  assert.deepEqual(store.copyGaps(rect(-3, 2, 8, 4), 2, 0), []);
  assert.deepEqual(store.copyGaps(rect(2, -3, 4, 8), 6, 5), [rect(6, 5, 4, 3)]);
  assert.deepEqual(store.copyGaps(rect(-3, -3, 8, 8), 0, 0), [rect(0, 0, 3, 8), rect(3, 0, 5, 3)]);
  assert.deepEqual(store.copyGaps(rect(-2, -1, 4, 3), 3, 4), []);
  assert.deepEqual(store.copyGaps(rect(2, 3, 5, 4), 3, 4), []);

  // Filled opaque black, the copy itself clipped and moved as any other.
  for (let x = 0; x < 16; x++) {
    store.setPixel32(x, 2, 0xff000000 | x);
  }

  store.copyPixels(store, rect(-3, 2, 8, 1), 3, 4, false);
  const row = Array.from({ length: 12 }, (_, x) => store.getPixel32(x, 4).toString(16));
  assert.deepEqual(row.slice(3), [
    "ff000000",
    "ff000000",
    "ff000000",
    "ff000000",
    "ff000001",
    "ff000002",
    "ff000003",
    "ff000004",
    "ff000000",
  ]);

  // From another bitmap, the rect is clipped and the point moved with it.
  const other = new BitmapStore(16, 16, true, 0x80ffffff);
  const into = new BitmapStore(16, 16, true, 0);
  into.copyPixels(other, rect(-3, 2, 8, 1), 3, 4, false);
  assert.deepEqual(
    Array.from({ length: 12 }, (_, x) => into.getPixel32(x, 4) >>> 24),
    [0, 0, 0, 0, 0, 0, 0x80, 0x80, 0x80, 0x80, 0x80, 0],
  );

  // A rect wholly left of the bitmap copies nothing, but its gap is still a change shown.
  store.setPixel32(0, 1, 0xff123456);
  const version = store.version;
  store.copyPixels(store, rect(-5, 1, 3, 2), -2, 1, false);
  assert.equal(store.getPixel32(0, 1), 0xff000000);
  assert.notEqual(store.version, version);
});

test("a gap of a copy in place on the GPU is filled there, after the copy", () => {
  for (const transparent of [false, true]) {
    const store = new BitmapStore(8, 8, transparent, 0xff102030);
    const done: string[] = [];
    const copy = {
      version: -1,
      read: () => new Uint32Array(64),
      copy: (
        _: BitmapStore,
        r: { x: number; y: number; width: number; height: number },
        dx: number,
        dy: number,
      ) => {
        done.push(`copy ${r.x},${r.y} ${r.width}x${r.height} to ${dx},${dy}`);
        return true;
      },
      fill: (r: { x: number; y: number; width: number; height: number }, pixel: number) => {
        done.push(`fill ${r.x},${r.y} ${r.width}x${r.height} ${pixel.toString(16)}`);
        return true;
      },
      destroy: () => {},
    };
    store.copies.add(copy);
    store.drawnOnGpu(copy);
    store.copyPixels(store, { x: -2, y: 1, width: 5, height: 3 }, 1, 2, false);
    assert.deepEqual(done, [
      "copy 0,1 3x3 to 3,2",
      `fill 1,2 2x3 ${transparent ? "0" : "ff000000"}`,
    ]);
    assert.equal(store.newerOnGpu, true);
  }
});

test("no copy is lost as the pixels move into native memory that takes no row so wide", () => {
  const [width, height] = [40_000, 4];
  const rect = { x: 0, y: 0, width, height };
  const source = new BitmapStore(width, height, true, 0x80ff0000);
  // Not of one colour, so that its pixels are read.
  source.setPixel32(0, 0, 0x80ff0001);
  const store = new BitmapStore(width, height, true, 0);
  let moved = false;
  for (let i = 0; i < 40; i++) {
    const before = store.copyTarget;
    store.fillRect(rect, 0);
    store.copyPixels(source, rect, 0, 0, true);
    moved ||= before === null && store.copyTarget !== null;
    assert.equal(store.getPixel32(5, 1), source.getPixel32(5, 1), `copy ${i}`);
  }

  assert.ok(moved);
});

test("copyPixels through the tile's own alpha agrees with a separate identical mask", () => {
  const tile = new BitmapStore(16, 16, true, 0);
  for (let i = 0; i < 256; i++) {
    tile.setPixel32(i % 16, i >> 4, (i << 24) | 0xc07b53);
  }
  const whole = { x: 0, y: 0, width: 16, height: 16 };
  const version = tile.version;
  const shared = tile.clone();
  const expectedShared = tile.clone();
  expectedShared.copyPixels(tile, whole, 0, 0, true, tile.clone());
  shared.copyPixels(tile, whole, 0, 0, true, tile);
  assert.deepEqual(shared.readable, expectedShared.readable);
  assert.equal(tile.version, version);
  assert.equal(tile.getPixel32(0, 8) >>> 24, 128);

  for (const transparent of [true, false]) {
    for (const [dx, dy, ax, ay] of [
      [2, 1, 0, 0],
      [-1, 2, 0, 0],
      [1, 1, 1, -2],
    ]) {
      const actual = new BitmapStore(19, 18, transparent, 0x918baa03);
      const expected = actual.clone();
      expected.copyPixels(tile, whole, dx, dy, true, tile.clone(), ax, ay);
      actual.copyPixels(tile, whole, dx, dy, true, tile, ax, ay);
      assert.deepEqual(actual.readable, expected.readable);
      assert.equal(actual.version, expected.version);
    }
  }
});

test("copyPixels reads a shared mask before each row and sees earlier writes to it", () => {
  // adl, moving right and left across the mask, then down and across it.
  const cases: [number, number, number, number, number, number, number, number, number[]][] = [
    [2, 0, 1, 0, 0, 0, 3, 1, [1, 3, 7]],
    [0, 0, 1, 0, 2, 0, 3, 1, [1, 3, 7]],
    [0, 0, 0, 1, 0, 0, 1, 3, [0, 0, 0]],
    // Only the mask overlaps the destination, above it or below it.
    [0, 0, 1, 1, 1, 0, 1, 2, [0, 0]],
    [0, 0, 1, 1, 1, 2, 1, 2, [5, 55]],
    [0, 0, 0, 2, 0, 1, 1, 2, [2, 0]],
    [0, 0, 1, 1, 0, 0, 3, 3, [0, 1, 4, 19, 0, 0, 66, 10, 0]],
    [0, 0, 1, 1, 2, 1, 3, 3, [3, 9, 15, 42, 53, 65, 108, 125, 143]],
    [1, 0, 0, 1, 1, 0, 3, 3, [1, 4, 8, 0, 0, 43, 0, 7, 107]],
  ];
  for (const [x, y, dx, dy, ax, ay, width, height, expected] of cases) {
    const b = new BitmapStore(5, 4, true, 0);
    for (let i = 0; i < 20; i++) {
      b.setPixel32(i % 5, Math.floor(i / 5), (10 + i * 12) << 24);
    }

    b.copyPixels(b, { x, y, width, height }, dx, dy, false, b, ax, ay);
    assert.deepEqual(
      b.getVector({ x: dx, y: dy, width, height }).map((p) => p >>> 24),
      expected,
    );
  }
});

test("a shared mask sees the rows written so far and the source keeps its original pixels", () => {
  for (const dy of [1, 5, 257, 315, 500]) {
    const width = 257;
    const height = 524;
    const b = new BitmapStore(width, height + dy, true, 0);
    const p = b.pixels;
    for (let i = 0; i < p.length; i++) {
      p[i] = (120 + (i % 135)) << 24;
    }

    const initial = p.slice();
    const expected = p.slice();
    for (let i = 0; i < height * width; i++) {
      const alpha = ((initial[i] >>> 24) * (expected[i] >>> 24)) >> 8;
      expected[i + dy * width] = alpha << 24;
    }

    b.copyPixels(b, { x: 0, y: 0, width, height }, 0, dy, false, b, 0, 0);
    assert.ok(
      p.every((value, i) => value === expected[i]),
      String(dy),
    );
  }
});

test("copyPixels between opaque bitmaps preserves stored alpha unless a mask selects blending", () => {
  for (const [w, h] of [
    [1, 1],
    [65, 65],
  ]) {
    const rect = { x: 0, y: 0, width: w, height: h };
    const opaque = new BitmapStore(w, h, false, 0);
    const clear = new BitmapStore(w, h, true, 0);
    threshold(opaque, clear, rect, 0, 0, "==", 0, 0x80123456, 0, false);
    const mask = new BitmapStore(w, h, true, 0x80000000);
    for (const merge of [false, true]) {
      const dst = new BitmapStore(w, h, false, 0);
      dst.copyPixels(opaque, rect, 0, 0, merge);
      assert.ok(dst.pixels.every((p) => p === 0x80091a2b));
      assert.ok(dst.drawable.every((p) => p === 0xff091a2b));
      const clone = dst.clone();
      assert.equal(clone.getPixel32(0, 0), 0x80091a2b);
      assert.equal(clone.drawable[0], 0xff091a2b);
      const tiny = new BitmapStore(1, 1, false, 0);
      threshold(tiny, clear, rect, 0, 0, "==", 0, 0, 0, false);
      dst.fillRect(rect, 0);
      dst.copyPixels(clone, rect, 0, 0, merge, tiny, 1, 1);
      assert.ok(dst.pixels.every((p) => p === 0x80091a2b));
      threshold(dst, clear, rect, 0, 0, "==", 0, 0x7fabcdef, 0, false);
      dst.copyPixels(opaque, rect, 0, 0, merge, mask);
      assert.ok(dst.pixels.every((p) => p === 0xbe2e4050));
      const src = new BitmapStore(w, h, true, 0x80123456);
      threshold(dst, clear, rect, 0, 0, "==", 0, 0x7fabcdef, 0, false);
      dst.copyPixels(src, rect, 0, 0, merge);
      assert.ok(dst.pixels.every((p) => p === 0xbf334d66));
    }
  }
});

test("copyPixels with an all-opaque mask gives the same visible pixels as without one", () => {
  // An opaque mask scales nothing. Compare the masked and plain copies
  // in the short loops, the native paths and Flash's in-place order.
  let seed = 3;
  const next = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed >>> 8;
  };
  const fill = (store: InstanceType<typeof BitmapStore>, holdsAlpha = false) => {
    const pixels = store.pixels;
    for (let i = 0; i < pixels.length; i++) {
      // Clear, solid and between, about a third each.
      const kind = next() % 3;
      const a = kind === 0 ? 0 : kind === 1 ? 255 : 1 + (next() % 254);
      const argb = ((a << 24) | (next() & 0xffffff)) >>> 0;
      pixels[i] = store.transparent || holdsAlpha ? premultiply(argb) : argb | 0xff000000;
    }

    store.holdsAlpha = holdsAlpha;
    store.changed();
  };
  const full = new BitmapStore(80, 80, true, 0xff000000);
  const moves = [-3, 0, 2];
  // Small copies stay in JS; large ones blend in the native module.
  for (const [w, h] of [
    [8, 5],
    [64, 40],
  ]) {
    for (const into of ["transparent", "opaque", "holds alpha"]) {
      for (const source of ["transparent", "opaque", "holds alpha", "self"]) {
        for (const mergeAlpha of [false, true]) {
          for (const dx of moves) {
            for (const dy of moves) {
              const make = () => {
                seed = 11;
                const dest = new BitmapStore(w + 4, h + 4, into === "transparent", 0);
                fill(dest, into === "holds alpha");
                const from =
                  source === "self"
                    ? dest
                    : new BitmapStore(w + 2, h + 2, source === "transparent", 0);
                if (from !== dest) {
                  fill(from, source === "holds alpha");
                }

                return { dest, from };
              };
              const rect = { x: 1, y: 1, width: w, height: h };
              const fast = make();
              fast.dest.copyPixels(fast.from, rect, 1 + dx, 2 + dy, mergeAlpha);
              const general = make();
              general.dest.copyPixels(general.from, rect, 1 + dx, 2 + dy, mergeAlpha, full, 0, 0);
              // Only an unmasked copy between opaque stores carries
              // the source's lowered alpha. Both draw that pixel opaque.
              const raw = fast.from.holdsAlpha && !fast.dest.transparent;
              assert.deepEqual(
                Array.from(raw ? fast.dest.drawable : fast.dest.pixels),
                Array.from(raw ? general.dest.drawable : general.dest.pixels),
                JSON.stringify({ w, h, into, source, mergeAlpha, dx, dy }),
              );
            }
          }
        }
      }
    }
  }
});

test("plain copies respect an offset view, narrow rows, both strides and whole bands", () => {
  for (const w of [1, 16, 23, 24, 64]) {
    const h = 7;
    const from = Uint32Array.from({ length: 11 + w * h }, (_, i) => (0xff000000 | i) >>> 0);
    const src = new BitmapStore(w, h, false, 0, from.subarray(9, 9 + w * h));
    for (const padding of [0, 3]) {
      const dst = new BitmapStore(w + padding, h, true, 0);
      const region = { x: 0, y: 1, width: w, height: 5 };
      dst.copyPixels(src, region, padding, 2, false);
      const expected = new Uint32Array(dst.width * h);
      for (let y = 0; y < 5; y++) {
        const first = 9 + (y + 1) * w;
        expected.set(from.subarray(first, first + w), (y + 2) * dst.width + padding);
      }

      assert.deepEqual(dst.pixels, expected);
    }
  }
});
