// The pixel operations against what adl gave, and against the operations as
// they were first written, a pixel or a closure at a time.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  colorBounds,
  colorTransform,
  comparePixels,
  floodFill,
  histogram,
  hitPixels,
  hitPoint,
  merge,
  scroll,
  threshold,
} from "../../../../packages/player/dist/bitmap/ops.js";
import {
  premultiply,
  readColor,
  unmultiply,
} from "../../../../packages/player/dist/bitmap/pixel-format.js";
import { generator, lcg, randomStore, shuffledStore } from "./random-stores.ts";

test("pixelDissolve fills with premultiplied colour and copies stored alpha into opaque stores", async () => {
  const { pixelDissolve } = await import("../../../../packages/player/dist/bitmap/ops.js");
  const rect = { x: 0, y: 0, width: 3, height: 3 };
  const rgba = new BitmapStore(3, 3, true, 0x80123456);
  const opaque = new BitmapStore(4, 4, false, 0);
  pixelDissolve(opaque, rgba, rect, 1, 1, 7, 8, 0);
  assert.equal(opaque.getPixel32(1, 1), 0x80091a2b);
  assert.equal(opaque.drawable[5], 0xff091a2b);

  const copy = new BitmapStore(4, 4, false, 0);
  pixelDissolve(copy, opaque, rect, 0, 0, 7, 8, 0);
  assert.equal(copy.getPixel32(1, 1), 0x80091a2b);
  assert.equal(copy.drawable[5], 0xff091a2b);
  pixelDissolve(rgba, opaque, rect, 0, 0, 7, 8, 0);
  assert.equal(rgba.getPixel32(1, 1), 0xff091a2b);

  pixelDissolve(opaque, opaque, rect, 1, 1, 7, 8, 0x80123456);
  assert.equal(opaque.getPixel32(0, 0), 0xff091a2b);
  assert.equal(opaque.getPixel32(3, 3), 0x80091a2b);
});

test("pixelDissolve visits pixels in Flash's order and returns its seeds", async () => {
  const { pixelDissolve } = await import("../../../../packages/player/dist/bitmap/ops.js");
  // What Flash writes and returns call by call under adl, numPixels 1 from seed 0.
  const runs: [number, number, string][] = [
    [
      4,
      4,
      "[0,12]>6 [6]>3 [3]>13 [13]>10 [10]>5 [5]>14 [14]>7 [7]>15 [15]>11 [11]>9 [9]>8 [8]>4 [4]>2 [2]>1 [1]>12 []>6",
    ],
    [
      10,
      10,
      "[0,17]>179 [64]>50 [32]>25 [19]>180 [57]>147 [93]>241 [60]>48 [30]>24 [18]>12 [6]>3 [3]>185 [72]>57",
    ],
    [
      3,
      5,
      "[0,8]>5 [4]>22 [13]>28 [11]>7 [9]>6 [5]>3 [10]>18 [14]>9 [7]>16 [12]>8 [6]>4 [3]>2 [2]>1 [1]>20 []>5",
    ],
    [7, 1, "[]>0 []>0"],
  ];
  // From seed 12345 on 10x10: stepped down to state 105, the pixel at (9, 6), the origin with it.
  const seeded = new BitmapStore(10, 10, false, 0);
  assert.equal(
    pixelDissolve(
      seeded,
      seeded,
      { x: 0, y: 0, width: 10, height: 10 },
      0,
      0,
      12345,
      1,
      0xffff0000,
    ),
    140,
  );
  assert.deepEqual(
    [...seeded.pixels.keys()].filter((i) => seeded.pixels[i] === 0xffff0000),
    [0, 69],
  );
  for (const [w, h, expected] of runs) {
    const store = new BitmapStore(w, h, false, 0);
    let seed = 0;
    const got: string[] = [];
    for (const _ of expected.split(" ")) {
      const before = store.pixels.slice();
      seed = pixelDissolve(
        store,
        store,
        { x: 0, y: 0, width: w, height: h },
        0,
        0,
        seed,
        1,
        0xffff0000,
      );
      const hit = [...before.keys()].filter((i) => store.pixels[i] !== before[i]);
      got.push(`[${hit.join(",")}]>${seed}`);
    }

    assert.equal(got.join(" "), expected, `${w}x${h}`);
  }
});

test("threshold takes its six operations and no name Object's prototype has", async () => {
  const { isThresholdOperation } = await import("../../../../packages/player/dist/bitmap/ops.js");
  for (const op of ["<", "<=", ">", ">=", "==", "!="]) {
    assert.ok(isThresholdOperation(op), op);
  }

  for (const op of ["constructor", "toString", "hasOwnProperty", "__proto__", "=", "equals"]) {
    assert.ok(!isThresholdOperation(op), op);
  }
});

test("pixelDissolve takes a count past every pixel as Flash does, in a bounded number of steps", async () => {
  const { pixelDissolve } = await import("../../../../packages/player/dist/bitmap/ops.js");
  // The seed Flash returns and the pixels it fills under adl, by count, from seeds 0 and 5.
  const runs: [number, number, number, number, number, number][] = [
    [4, 4, 0, 14, 1, 15],
    [4, 4, 0, 16, 6, 16],
    [4, 4, 0, 100, 9, 16],
    [4, 4, 0, 2147483647, 7, 16],
    [4, 4, 5, 15, 5, 16],
    [4, 4, 5, 100, 12, 16],
    [4, 4, 5, 2147483647, 4, 16],
    [3, 5, 0, 16, 22, 15],
    [3, 5, 0, 2147483647, 5, 15],
    [3, 5, 5, 17, 7, 15],
    [3, 5, 5, 2147483647, 22, 15],
  ];
  for (const [w, h, seed, count, next, filled] of runs) {
    const store = new BitmapStore(w, h, false, 0);
    const started = performance.now();
    const got = pixelDissolve(
      store,
      store,
      { x: 0, y: 0, width: w, height: h },
      0,
      0,
      seed,
      count,
      0xffff0000,
    );
    // Bounded, it takes well under a millisecond; unbounded, 2^31 steps take seconds.
    // The margin is for a busy runner, not for the loop.
    assert.ok(performance.now() - started < 1000, "bounded");
    assert.equal(got, next, `${w}x${h} seed ${seed} count ${count}`);
    assert.equal(store.pixels.filter((p) => p === 0xffff0000).length, filled);
  }
});

test("pixelDissolve steps a seed past its states down, and gives back one it does not use", async () => {
  const { pixelDissolve } = await import("../../../../packages/player/dist/bitmap/ops.js");
  // adl, from AS3 and AVM1 alike (the dissolve-noise case): a 5 by 5 source into a 5 by 5
  // destination at (1, 1), by rect, seed, and counts 0, 1, 2, 3 and 40.
  const runs: [number, number, number, number[]][] = [
    [2, 2, 0, [3, 2, 1, 3, 2]],
    [2, 2, 4, [4, 1, 3, 2, 1]],
    [2, 2, 7, [7, 0, 0, 0, 0]],
    [2, 2, 100, [100, 1, 3, 2, 1]],
    [2, 2, -1, [-1, 2, 1, 3, 2]],
    [3, 3, 100, [100, 0, 0, 0, 0]],
    [3, 3, -2, [-2, 4, 2, 1, 8]],
    [2, 1, 10, [10, 10, 10, 10, 10]],
  ];
  for (const [w, h, seed, answers] of runs) {
    const got = [0, 1, 2, 3, 40].map((count) =>
      pixelDissolve(
        new BitmapStore(5, 5, true, 0xaabbccdd),
        new BitmapStore(5, 5, true, 0x12345678),
        { x: 0, y: 0, width: w, height: h },
        1,
        1,
        seed,
        count,
        0,
      ),
    );
    assert.deepEqual(got, answers, `${w}x${h} seed ${seed}`);
  }

  // A count of 0 writes the origin, and tells what shows the store.
  const store = new BitmapStore(3, 3, true, 0);
  const version = store.version;
  pixelDissolve(
    store,
    new BitmapStore(3, 3, true, 0xff00ff00),
    { x: 0, y: 0, width: 2, height: 2 },
    0,
    0,
    5,
    0,
    0,
  );
  assert.equal(store.pixels[0], 0xff00ff00);
  assert.notEqual(store.version, version);
});

test("perlinNoise drops a base's sign and stitches each frequency by its own side", async () => {
  const { perlinNoise } = await import("../../../../packages/player/dist/bitmap/ops.js");
  // adl, from AS3 and AVM1 alike (the dissolve-noise case): 6 by 6, two octaves moved by
  // (1, 2) and (-3, 0.5), seed 100, every channel, the pixels at (0, 0), (1, 0) and (4, 5).
  const runs: [number, number, boolean, number[]][] = [
    [3, 5, false, [0x3ba8ff6c, 0x787d6e24, 0x5ab8b84a]],
    [-3, 5, false, [0x3ba8ff6c, 0x787d6e24, 0x5ab8b84a]],
    [3, -5, true, [0x27ffe5ff, 0x38e44d40, 0x11ffffff]],
    [-2.5, -4, true, [0x2cffffff, 0x76ee3f52, 0x1c76ffd1]],
    [-1, 3, true, [0x60ffffaf, 0x6f49e36e, 0x1fffffff]],
    [-2.5, -4, false, [0x64c2ad57, 0x8fa6a937, 0x2eff43ac]],
    [-1, 3, false, [0x60ffffaf, 0x6f49e36e, 0x4078ffdb]],
  ];
  for (const [x, y, stitch, pixels] of runs) {
    const store = new BitmapStore(6, 6, true, 0);
    perlinNoise(
      store,
      [x, y],
      [
        [1, 2],
        [-3, 0.5],
      ],
      100,
      stitch,
      false,
      15,
      false,
    );
    assert.deepEqual(
      [store.getPixel32(0, 0), store.getPixel32(1, 0), store.getPixel32(4, 5)],
      pixels,
      `${x}, ${y} ${stitch}`,
    );
  }
});

test("merge in place reads each pixel as the ones before it left it", () => {
  const store = new BitmapStore(4, 1, false, 0);
  for (let x = 0; x < 4; x++) {
    store.setPixel32(x, 0, 0xff000000 | x);
  }

  merge(store, store, { x: 0, y: 0, width: 3, height: 1 }, 1, 0, [256, 256, 256, 256]);
  assert.deepEqual(
    Array.from({ length: 4 }, (_, x) => store.getPixel32(x, 0) & 0xff),
    [0, 0, 0, 0],
  );
});

/** Compare every stored pixel, including the ones within the bounds already found. */
function referenceBounds(store: BitmapStore, mask: number, color: number, find: boolean) {
  let x0 = store.width;
  let y0 = store.height;
  let x1 = -1;
  let y1 = -1;
  const m = !store.transparent ? (mask | 0xff000000) >>> 0 : mask;
  const target = premultiply(store.transparent ? color : (color | 0xff000000) >>> 0);
  for (let y = 0; y < store.height; y++) {
    for (let x = 0; x < store.width; x++) {
      const pixel = store.pixels[y * store.width + x];
      if (((pixel & m) >>> 0 === target) === find) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }

  return x1 <= 0 && y1 <= 0
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

test("colour bounds mask the stored pixel alone, as in adl", () => {
  const b = new BitmapStore(3, 2, true, 0x80e04020);
  const none = { x: 0, y: 0, width: 0, height: 0 };
  const full = { x: 0, y: 0, width: 3, height: 2 };
  assert.deepEqual(colorBounds(b, 0xffffffff, 0x80e04020, true), full);
  // A non-zero alpha in the target cannot match a mask that omits it.
  assert.deepEqual(colorBounds(b, 0x00ffffff, 0x80e04020, true), none);
  // The target premultiplies to zero. Only the clear pixel matches it.
  b.setPixel32(2, 1, 0);
  assert.deepEqual(colorBounds(b, 0x00ffffff, 0x00e04020, true), {
    x: 2,
    y: 1,
    width: 1,
    height: 1,
  });
  assert.deepEqual(colorBounds(b, 0x00ffffff, 0x00e04020, false), full);

  const opaque = new BitmapStore(3, 2, false, 0xffe04020);
  assert.deepEqual(colorBounds(opaque, 0x00ffffff, 0x80e04020, true), full);
  assert.deepEqual(colorBounds(opaque, 0x00ff0000, 0x00e04020, true), none);
  assert.deepEqual(colorBounds(opaque, 0x00ff0000, 0x00e00000, true), full);
});

test("colour bounds on a full fill leave its pixels deferred", () => {
  for (const [width, height] of [
    [1, 1],
    [1, 6],
    [7, 1],
    [9, 5],
  ] as const) {
    for (const transparent of [true, false]) {
      const store = new BitmapStore(width, height, transparent, 0);
      const full = { x: 0, y: 0, width, height };
      for (const color of [0, 0x80e04020, 0xff336699]) {
        store.fillRect(full, color);
        const pixel = store.premultiplied(color);
        const reference = store.clone();
        const version = store.version;
        for (const mask of [0, 0x00ffffff, 0xff000000, 0xffffffff]) {
          for (const find of [true, false]) {
            assert.deepEqual(
              colorBounds(store, mask, color, find),
              referenceBounds(reference, mask, color, find),
            );
            assert.equal(store.lastRead, version);
            assert.equal(store.solidPixel, pixel);
            assert.equal(store.version, version);
          }
        }
      }
    }
  }
});

test("colour bounds on a newer GPU copy ignore the deferred fill", () => {
  const store = new BitmapStore(3, 2, true, 0xffffffff);
  const copy = {
    version: -1,
    read: () => Uint32Array.of(0, 0, 0, 0, 0, 0xff000000),
    copy: () => false,
    fill: () => false,
    destroy: () => {},
  };
  store.copies.add(copy);
  store.drawnOnGpu(copy);
  // The target has a bit outside the mask. No pixel can match it, even on the GPU.
  assert.deepEqual(colorBounds(store, 0x00ffffff, 0xff000000, true), {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
  assert.equal(store.lastRead, store.version);
  assert.equal(store.newerOnGpu, true);

  assert.deepEqual(colorBounds(store, 0xff000000, 0, false), { x: 2, y: 1, width: 1, height: 1 });
  assert.equal(store.lastRead, store.version);
  assert.equal(store.newerOnGpu, false);
});

test("colour bounds on dense rows distinguish shared bits from a matching pixel", () => {
  const width = 37;
  const store = new BitmapStore(width, 7, true, 0);
  const pixels = store.pixels;
  const alpha = 0xff000000;
  const none = { x: 0, y: 0, width: 0, height: 0 };

  // Each alpha bit is set somewhere and clear somewhere, but no alpha is 0 or 255.
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = i % 2 ? 0x55000000 : 0xaa000000;
  }

  assert.deepEqual(colorBounds(store, alpha, 0, true), none);
  assert.deepEqual(colorBounds(store, alpha, alpha, true), none);

  const ink = 0xff330011;
  for (let i = 0; i < 8; i++) {
    pixels.fill(ink);
    pixels[width + 12 + i] = 0;
    pixels[2 * width + i] = 0;
    pixels[5 * width - 1 - i] = 0;
    pixels[5 * width + 12 + i] = 0;
    const bounds = { x: i, y: 1, width: width - 2 * i, height: 5 };
    assert.deepEqual(colorBounds(store, alpha, 0, true), bounds);
    assert.deepEqual(colorBounds(store, alpha, alpha, false), bounds);
    assert.deepEqual(colorBounds(store, 0xffffffff, ink, false), bounds);
    assert.deepEqual(colorBounds(store, 0x00ffffff, ink, false), {
      x: 0,
      y: 0,
      width,
      height: 7,
    });
  }
});

test("colour bounds include sparse hits in the margins of long rows", () => {
  for (const width of [15, 16, 17, 31, 32, 33, 65, 257]) {
    const store = new BitmapStore(width, 8, true, 0);
    const middle = width >> 1;
    for (const [x, y] of [
      [0, 0],
      [middle, 1],
      [middle + 1, 6],
      [width - 2, 4],
      [2, 3],
      [0, 4],
      [width - 1, 7],
    ] as const) {
      store.setPixel32(x, y, 0xff00ff00);
      for (const mask of [0xff000000, 0x00ff0000, 0x0000ff00, 0xffffffff]) {
        assert.deepEqual(
          colorBounds(store, mask, 0, false),
          referenceBounds(store, mask, 0, false),
        );
      }

      for (const [mask, color] of [
        [0xff000000, 0xff000000],
        [0xffffffff, 0xff00ff00],
        [0xffffffff, 0xff000000],
      ] as const) {
        assert.deepEqual(
          colorBounds(store, mask, color, true),
          referenceBounds(store, mask, color, true),
        );
      }

      if (x === 0 && y === 0) {
        store.setPixel32(0, 0, 0);
      }
    }
  }
});

test("colour bounds by any mask find the same extents as a full scan", () => {
  const next = lcg(21);
  for (let round = 0; round < 40; round++) {
    const transparent = round % 2 === 0;
    const store = randomStore(next, 1 + (next() % 9), 1 + (next() % 9), transparent);
    if (!transparent && round % 4 === 1) {
      store.pixels[next() % store.pixels.length] = 0x30101010;
      store.holdsAlpha = true;
    }

    // A pixel's own value, so that some masks find it.
    const some = unmultiply(store.pixels[next() % store.pixels.length]);
    for (const mask of [
      0xff000000, 0x80000000, 0x0f000000, 0xffffffff, 0x00ff0000, 0xff00ff00, 0x00ffffff, 0,
    ]) {
      for (const color of [0, some, 0xff000000, next()]) {
        for (const find of [true, false]) {
          assert.deepEqual(
            colorBounds(store, mask, color, find),
            referenceBounds(store, mask, color, find),
            JSON.stringify({ round, transparent, mask, color, find }),
          );
        }
      }
    }
  }
});

test("scroll moves the pixels as a pixel at a time does, leaving what nothing moved onto", () => {
  const next = generator(7);
  for (let k = 0; k < 400; k++) {
    const store = shuffledStore(next, false);
    const { width, height } = store;
    const x = (next() % (width * 2 + 5)) - width - 2;
    const y = (next() % (height * 2 + 5)) - height - 2;
    const old = store.pixels.slice();
    const expected = old.slice();
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const sx = col - x;
        const sy = row - y;
        if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
          expected[row * width + col] = old[sy * width + sx];
        }
      }
    }

    scroll(store, x, y);
    assert.deepEqual(store.pixels, expected, `${width}x${height} by ${x}, ${y}`);
  }
});

test("a flood follows runs back around a corner and across a growing stack", () => {
  const width = 2053;
  const store = new BitmapStore(width, 5, true, 0xff00ff00);
  const wall = 0xff0000ff;
  for (let x = 1; x < width; x += 2) {
    store.setPixel32(x, 1, wall);
  }

  // The bottom row is reached through just one gap. Its two wings
  // then reach back up, stopping at an isolated pocket of green.
  const pixels = store.pixels;
  pixels.fill(wall, width * 3, width * 4);
  pixels[width * 3 + 1026] = 0xff00ff00;
  pixels[width * 4 - 1] = 0xff00ff00;
  pixels[width * 3 - 1] = wall;
  pixels[width * 5 - 1] = wall;
  const expected = pixels.slice();
  for (let i = 0; i < expected.length; i++) {
    if (expected[i] !== wall && i !== width * 4 - 1) {
      expected[i] = 0xffff0000;
    }
  }

  // Start in the middle so the span extending back reaches both ends.
  floodFill(store, 1026, 1, 0xffff0000);
  assert.deepEqual(store.pixels, expected);
});

test("scans of a solid store and a flood leave its pixels deferred", () => {
  const a = new BitmapStore(19, 7, true, 0x80ff0000);
  const b = new BitmapStore(19, 7, true, 0x40000000);
  assert.equal(hitPoint(a, 128, 9, 0), true);
  assert.equal(hitPixels(a, 128, 0, 0, 19, 7, b, 64), true);
  assert.equal(hitPixels(a, 128, 0, 0, 19, 7, b, 65), false);
  const bins = histogram(a, { x: 4, y: -3, width: 10, height: 7 });
  assert.equal(bins[0][255], 40);
  assert.equal(bins[3][128], 40);
  assert.equal(a.solidPixel, 0x80800000);
  assert.equal(b.solidPixel, 0x40000000);
  assert.equal(floodFill(a, 7, 5, 0xffabcdef), true);
  assert.equal(floodFill(a, 7, 5, 0xffabcdef), false);
  assert.equal(floodFill(a, -1, 5, 0xffabcdef), false);
  assert.equal(a.solidPixel, 0xffabcdef);
  assert.equal(a.getPixel32(0, 0), 0xffabcdef);
});

test("a histogram counts every stored byte and keeps its results across later scans", () => {
  const rect = { x: 0, y: 0, width: 256, height: 256 };
  const b = new BitmapStore(256, 256, true, 0);
  const pixels = b.pixels;
  // Include colours above alpha. Some AVM1 operations leave them in the store.
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = ((i << 16) | (((i * 13 + 19) & 255) << 8) | ((i >>> 8) ^ (i & 255))) >>> 0;
  }

  const bins = histogram(b, rect);
  const expected = Array.from({ length: 4 }, () => new Array<number>(256).fill(0));
  for (const word of pixels) {
    const p = readColor(word);
    expected[0][(p >>> 16) & 255]++;
    expected[1][(p >>> 8) & 255]++;
    expected[2][p & 255]++;
    expected[3][p >>> 24]++;
  }

  assert.deepEqual(bins, expected);
  pixels.fill(0);
  assert.equal(histogram(b, rect)[0][0], 65536);
  assert.deepEqual(bins, expected);
});

test("eight alphas combined can exceed a threshold even when every pixel misses it", () => {
  const a = new BitmapStore(22, 3, true, 0);
  const b = new BitmapStore(19, 5, true, 0);
  for (let x = 0; x < 19; x++) {
    b.setPixel32(x, 2, x & 1 ? 0x80000000 : 0x40000000);
  }

  a.setPixel32(20, 1, 0xff555555);
  assert.equal(hitPixels(b, 192, 0, 0, 19, 5), false);
  assert.equal(hitPixels(a, 1, 2, -1, 19, 5, b, 192), false);
  b.setPixel32(18, 2, 0xc0000000);
  assert.equal(hitPixels(a, 1, 2, -1, 19, 5, b, 192), true);
  assert.equal(hitPixels(b, 192, -2, 1, 22, 3, a, 1), true);
});

test("floodFill fills the 4-connected region of the start's value, as a pixel at a time does", () => {
  const next = generator(11);
  for (let k = 0; k < 400; k++) {
    const store = shuffledStore(next, true);
    const { width, height } = store;
    const x = (next() % (width + 2)) - 1;
    const y = (next() % (height + 2)) - 1;
    const color = k % 4 === 0 ? store.getPixel32(0, 0) : next();
    const expected = store.pixels.slice();
    if (x >= 0 && y >= 0 && x < width && y < height) {
      const from = expected[y * width + x];
      const to = store.premultiplied(color >>> 0);
      const stack = from === to ? [] : [y * width + x];
      while (stack.length) {
        const i = stack.pop() as number;
        if (expected[i] !== from) {
          continue;
        }

        expected[i] = to;
        const px = i % width;
        if (px > 0) {
          stack.push(i - 1);
        }

        if (px < width - 1) {
          stack.push(i + 1);
        }

        if (i >= width) {
          stack.push(i - width);
        }

        if (i + width < width * height) {
          stack.push(i + width);
        }
      }
    }

    floodFill(store, x, y, color);
    assert.deepEqual(store.pixels, expected, `${width}x${height} from ${x}, ${y}`);
  }
});

test("threshold tests and writes each pixel as the operations a pixel at a time do", () => {
  const next = generator(13);
  const ops: Record<string, (a: number, b: number) => boolean> = {
    "<": (a, b) => a < b,
    "<=": (a, b) => a <= b,
    ">": (a, b) => a > b,
    ">=": (a, b) => a >= b,
    "==": (a, b) => a === b,
    "!=": (a, b) => a !== b,
  };
  const names = Object.keys(ops);
  const masks = [0xffffffff, 0xff000000, 0x00ff00ff, 0x0000ff00, 0, 0x80808080];
  for (let k = 0; k < 600; k++) {
    const store = shuffledStore(next, true);
    const source = k % 3 === 0 ? store : shuffledStore(next, true);
    const rect = {
      x: (next() % (source.width + 4)) - 2,
      y: (next() % (source.height + 4)) - 2,
      width: next() % (source.width + 3),
      height: next() % (source.height + 3),
    };
    const dx = (next() % (store.width + 4)) - 2;
    const dy = (next() % (store.height + 4)) - 2;
    const op = names[next() % names.length];
    const mask = k % 2 ? masks[next() % masks.length] : next();
    // A pixel's own value now and then, so that == and != hold for some.
    const value = k % 5 === 0 ? source.getPixel32(0, 0) : next();
    const color = next();
    const copySource = next() % 2 === 0;

    // Work on copies so an overlapping write also changes the following reads.
    const into = new BitmapStore(store.width, store.height, store.transparent, 0);
    into.pixels.set(store.pixels);
    into.holdsAlpha = store.holdsAlpha;
    const from = source === store ? into : source;
    let count = 0;
    const s = from.clip(rect);
    const d =
      s &&
      into.clip({
        x: dx + s.x - rect.x,
        y: dy + s.y - rect.y,
        width: s.width,
        height: s.height,
      });
    if (s && d) {
      const sx = s.x + (d.x - (dx + s.x - rect.x));
      const sy = s.y + (d.y - (dy + s.y - rect.y));
      const target = (value & mask) >>> 0;
      const fill = premultiply(color >>> 0);
      for (let row = 0; row < d.height; row++) {
        for (let i = 0; i < d.width; i++) {
          const to = (d.y + row) * into.width + d.x + i;
          const raw = from.pixels[(sy + row) * from.width + sx + i];
          if (ops[op]((raw & mask) >>> 0, target)) {
            into.pixels[to] = fill;
            count++;
          } else if (copySource) {
            into.pixels[to] = raw;
          }
        }
      }
    }

    const got = threshold(store, source, rect, dx, dy, op, value, color, mask, copySource);
    const label = `${op} ${mask.toString(16)}`;
    assert.equal(got, count, label);
    assert.deepEqual(store.pixels, into.pixels, label);
  }
});

test("compare skips identical words only when the two stores read them alike", () => {
  const values = Uint32Array.of(0xff102030, 0x80404040, 0, 0x00123456);
  const a = new BitmapStore(4, 1, true, 0, values);
  const b = new BitmapStore(4, 1, true, 0, values.slice());
  assert.equal(comparePixels(a, b), null);
  b.pixels[3] = 0;
  assert.equal(comparePixels(a, b), null, "transparent colours can read the same");

  const c = new BitmapStore(4, 1, false, 0, values);
  assert.deepEqual(comparePixels(a, c), Uint32Array.of(0, 0xff3f3f3f, 0x01010101, 0xffeeccaa));
  assert.equal(a.readable, values);
  b.pixels[2] = 0x01000000;
  assert.deepEqual(comparePixels(a, b), Uint32Array.of(0, 0, 0xffffffff, 0));
});

test("compare treats alpha as 255 on opaque stores, even after colorTransform", () => {
  const b = new BitmapStore(2, 1, false, 0xff123456);
  const area = { x: 0, y: 0, width: 2, height: 1 };
  colorTransform(b, area, {
    rMul: 1,
    gMul: 1,
    bMul: 1,
    aMul: 0.5,
    rAdd: 0,
    gAdd: 0,
    bAdd: 0,
    aAdd: 0,
  });

  assert.equal(b.getPixel32(1, 0), 0x7f091a2b);
  assert.equal(b.drawable[1], 0xff091a2b);
  assert.equal(comparePixels(b, new BitmapStore(2, 1, false, 0xff091a2b)), null);
  const t = new BitmapStore(2, 1, true, 0xff091a2b);
  assert.equal(comparePixels(t, b), null);
  t.setPixel32(0, 0, 0x7f123456);
  assert.equal(comparePixels(t, b)?.[0], 0xff091a2b);
  assert.equal(comparePixels(b, t)?.[0], 0xfff7e6d5);
});

test("histogram reads the clipped colours without detaching shared library pixels", () => {
  const pixels = Uint32Array.of(0x80402010, 0, 0xff123456, 0x80402010);
  const store = new BitmapStore(2, 2, true, 0, pixels);
  const bins = histogram(store, { x: 1, y: -1, width: 3, height: 3 });
  assert.equal(store.readable, pixels);
  assert.deepEqual(
    bins.map((row) => row.reduce((a, b) => a + b)),
    [2, 2, 2, 2],
  );
  assert.ok(bins.every((row) => row[0] === 1));
  assert.equal(bins[0][127], 1);
  assert.equal(bins[1][64], 1);
  assert.equal(bins[2][32], 1);
  assert.equal(bins[3][128], 1);
});

test("at the exact threshold a point misses black but a rectangle hits it", () => {
  const b = new BitmapStore(2, 1, true, 0);
  for (let a = 0; a <= 255; a++) {
    b.setPixel32(0, 0, a << 24);
    b.setPixel32(1, 0, (a << 24) | 255);
    assert.equal(hitPoint(b, a, 0, 0), false);
    assert.equal(hitPoint(b, a, 1, 0), a !== 0);
    assert.equal(hitPoint(b, a, 2, 0), false);
    assert.equal(hitPixels(b, a, 0, 0, 1, 1), true);
  }
});

test("only two opaque bitmaps hit where just their edges touch", () => {
  const opaque = new BitmapStore(4, 3, false, 0);
  const a = new BitmapStore(2, 2, false, 0);
  const b = new BitmapStore(2, 2, true, 0xffffffff);
  for (const [x, y] of [
    [-2, -2],
    [0, -2],
    [4, 2],
    [4, 3],
    [-1, 3],
  ]) {
    assert.equal(hitPixels(opaque, 1, x, y, 2, 2, a, 1), true);
    assert.equal(hitPixels(opaque, 1, x, y, 2, 2, b, 1), false);
    assert.equal(hitPixels(opaque, 1, x, y, 2, 2), false);
  }

  assert.equal(hitPixels(opaque, 1, 5, 3, 2, 2, a, 1), false);
  assert.equal(hitPixels(opaque, 1, -2, -3, 2, 2, a, 1), false);
});

test("hitTest reads only the overlap and defers the second bitmap until a first hit", () => {
  const a = new BitmapStore(5, 3, true, 0);
  const b = new BitmapStore(3, 5, true, 0x40000000);
  assert.equal(hitPixels(a, 1, -2, 0, 3, 5, b, 64), false);
  assert.equal(b.lastRead, -1);
  a.setPixel32(1, 2, 0x80000000);
  assert.equal(hitPixels(a, 128, -2, 0, 3, 5, b, 64), false);
  assert.equal(hitPixels(a, 128, -1, 0, 3, 5, b, 64), true);
  assert.equal(hitPixels(a, 128, -1, 0, 3, 5, b, 65), false);
  assert.equal(hitPixels(a, 129, -1, 0, 3, 5), false);
  assert.equal(hitPixels(a, 128, 1, 2, 1, 1), true);
  assert.equal(hitPixels(a, 0, 5, 0, 1, 1), false);
  assert.equal(hitPixels(a, 0, -1, -1, 2, 2), true);

  const opaque = new BitmapStore(2, 2, false, 0);
  opaque.pixels[0] = 0;
  assert.equal(hitPixels(opaque, 255, 0, 0, 1, 1), true);
  assert.equal(hitPoint(opaque, 255, 2, 2), true);
  assert.equal(hitPixels(opaque, 255, 2, 2, 1, 1), false);
  assert.equal(hitPixels(a, 128, 1, 2, 2, 2, opaque, 255), true);
  assert.equal(hitPixels(opaque, 255, -1, -2, 5, 3, a, 128), true);
});

test("threshold writes alpha on opaque stores, which histogram reads but a copy to transparency ignores", () => {
  const rect = { x: 0, y: 0, width: 2, height: 1 };
  const src = new BitmapStore(2, 1, true, 0x80123456);
  src.setPixel32(1, 0, 0);
  const dst = new BitmapStore(2, 1, false, 0xff112233);
  const fill = 0x7f112233;
  assert.equal(threshold(dst, src, rect, 0, 0, "==", 0, fill, 0xffffffff, true), 1);
  assert.deepEqual(dst.pixels, Uint32Array.of(0x80091a2b, 0x7f081119));
  assert.equal(dst.getPixel32(0, 0), 0x80091a2b);
  assert.equal(dst.getPixel32(1, 0), 0x7f081119);
  const bins = histogram(dst, rect);
  assert.equal(bins[0][9], 1);
  assert.equal(bins[0][8], 1);
  assert.equal(bins[3][127], 1);
  assert.equal(bins[3][128], 1);

  const copy = new BitmapStore(2, 1, true, 0);
  copy.copyPixels(dst, rect, 0, 0, false);
  assert.deepEqual(copy.pixels, Uint32Array.of(0xff091a2b, 0xff081119));
  assert.equal(threshold(copy, dst, rect, 0, 0, "!=", 0, 0, 0, true), 0);
  assert.deepEqual(copy.pixels, dst.pixels);
});

test("threshold compares the stored colour of a transparent source, as adl does", () => {
  const rect = { x: 0, y: 0, width: 2, height: 1 };
  const src = new BitmapStore(2, 1, true, 0x80700000);
  src.setPixel32(1, 0, 0x01ffffff);
  const dst = new BitmapStore(2, 1, true, 0);
  const fill = 0xff00ff00;
  assert.equal(src.getPixel32(0, 0), 0x80700000);

  // The stored red channels are 56 and 1. Neither is the value getPixel32 returns.
  const mask = 0x00ff0000;
  assert.equal(threshold(dst, src, rect, 0, 0, "==", 56 << 16, fill, mask, true), 1);
  assert.deepEqual(dst.pixels, Uint32Array.of(fill, 0x01010101));
  assert.equal(threshold(dst, src, rect, 0, 0, "==", 112 << 16, fill, mask, false), 0);
  assert.equal(threshold(dst, src, rect, 0, 0, "<", 2 << 16, fill, mask, true), 1);
  assert.deepEqual(dst.pixels, Uint32Array.of(0x80380000, fill));
  assert.equal(threshold(dst, src, rect, 0, 0, ">", 0x7fffffff, fill, 0xffffffff, true), 1);
  assert.deepEqual(dst.pixels, Uint32Array.of(fill, 0x01010101));
});

test("threshold compares an opaque source's stored pixel, its alpha lowered by colorTransform, as adl does", () => {
  const source = new BitmapStore(4, 1, false, 0x808080);
  colorTransform(
    source,
    { x: 0, y: 0, width: 4, height: 1 },
    {
      rMul: 1,
      gMul: 1,
      bMul: 1,
      aMul: 0.5,
      rAdd: 0,
      gAdd: 0,
      bAdd: 0,
      aAdd: 0,
    },
  );
  assert.equal(source.pixels[0], 0x7f404040);

  // The counts adl gives for dst.threshold(bd, bd.rect, new Point(), "==", value, 0xFFFF0000, mask).
  const cases: [value: number, mask: number, count: number][] = [
    [0x808080, 0xffffff, 0],
    [0x404040, 0xffffff, 4],
    [0x7f404040, 0xffffffff, 4],
    [0x7f808080, 0xffffffff, 0],
  ];
  for (const [value, mask, count] of cases) {
    const store = new BitmapStore(4, 1, true, 0);
    const got = threshold(
      store,
      source,
      { x: 0, y: 0, width: 4, height: 1 },
      0,
      0,
      "==",
      value,
      0xffff0000,
      mask,
      false,
    );
    assert.equal(got, count, `value ${value.toString(16)}, mask ${mask.toString(16)}`);
  }
});
