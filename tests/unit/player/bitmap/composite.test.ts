// Small AIR probes. Read stored colours in adl by copying a draw to
// an opaque bitmap with threshold and copySource before getVector.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  type BitmapQuality,
  drawBitmap,
} from "../../../../packages/player/dist/bitmap/composite.js";
import { type Affine, referenceDraw, storeOf } from "./draw-reference.ts";

const shifted = { a: 1.02, b: 0, c: 0, d: 1.02, tx: 0.5, ty: 0.5 };

test("a Bitmap snaps at near-unit scale, while a direct draw keeps its partial edges", () => {
  const src = new BitmapStore(5, 5, false, 0xffffffff);
  const alpha = (scale: number, snap?: string) => {
    const out = new BitmapStore(7, 7, true, 0);
    const m = { ...shifted, a: scale, d: scale };
    drawBitmap(out, src, m, null, "normal", null, true, !snap, snap ? "bitmap" : null, 18, 4, snap);

    return [0, 1, 7, 8, 12, 35, 40].map((k) => out.readable[k] >>> 24);
  };
  const partial = [63, 127, 127, 255, 127, 63, 63];
  const whole = [0, 0, 0, 255, 255, 0, 255];
  for (const scale of [0.997, 1, 1.0001, 1.001]) {
    assert.deepEqual(alpha(scale), partial);
    assert.deepEqual(alpha(scale, "never"), partial);
    assert.deepEqual(alpha(scale, "always"), whole);
    assert.deepEqual(alpha(scale, "auto"), scale === 1 || scale === 1.0001 ? whole : partial);
  }
});

test("linear quality converts partially covered Bitmap pixels in linear light", () => {
  const src = new BitmapStore(256, 2, true, 0);
  for (let x = 0; x < 256; x++) {
    const p = 0xa3000000 | (x << 16) | ((255 - x) << 8) | ((131 * x + 47) & 255);
    src.setPixel32(x, 0, p);
    src.setPixel32(x, 1, p);
  }

  const m = { a: 1, b: 0, c: 0, d: 1.01, tx: 0, ty: 0.35 };
  const samples = (quality: BitmapQuality, bitmap: boolean) => {
    const out = new BitmapStore(256, 3, true, 0);
    drawBitmap(
      out,
      src,
      m,
      null,
      "normal",
      null,
      false,
      !bitmap,
      bitmap ? "bitmap" : null,
      18,
      quality,
      bitmap ? "never" : undefined,
    );

    return [0, 37, 293, 549].map((i) => out.readable[i]);
  };
  const eight = [0x7a007a16, 0x7a12680e, 0xa3188b13, 0x28062204];
  const sixteen = [0x70007014, 0x70105f0d, 0xa3188b13, 0x32072b05];
  assert.deepEqual(samples(8, true), eight);
  assert.deepEqual(samples(16, true), sixteen);
  assert.deepEqual(samples("8x8linear", false), eight);
  assert.deepEqual(samples("16x16linear", false), sixteen);
  assert.deepEqual(samples("8x8linear", true), [0x7a007a17, 0x7a12680e, 0xa3188b13, 0x28062205]);
  assert.deepEqual(samples("16x16linear", true), [0x70007016, 0x7010600d, 0xa3188b13, 0x32072b06]);
});

test("alpha and erase resolve a partial edge after blending the layer", () => {
  const src = new BitmapStore(2, 2, true, 0xa27d6cf5);
  const sample = (mode: string, bitmap: boolean) => {
    const out = new BitmapStore(4, 4, true, 0x6cb49768);
    drawBitmap(
      out,
      src,
      shifted,
      null,
      mode,
      null,
      false,
      !bitmap,
      bitmap ? "bitmap" : null,
      18,
      4,
      bitmap ? "never" : undefined,
    );

    return [out.readable[0], out.readable[1], out.readable[5], out.readable[15]];
  };
  const noLayer = [0x7b564932, 0x8b615238, 0x6c4c402c, 0x6c4c402c];
  assert.deepEqual(sample("alpha", false), noLayer);
  assert.deepEqual(sample("erase", false), noLayer);
  assert.deepEqual(sample("alpha", true), [0x7552452f, 0x7f594b33, 0x4430281b, 0x6c4c402c]);
  assert.deepEqual(sample("erase", true), [0x714f422e, 0x76534630, 0x271b1710, 0x6c4c402c]);
});

test("clear padding around a second shape leaves the first erased pixel alone", () => {
  const d = new BitmapStore(4, 1, false, 0xff33cc66);
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  for (const [x, color] of [
    [1, 0xff000000],
    [2, 0x7f000000],
  ]) {
    const snapshot = new BitmapStore(4, 1, true, 0);
    snapshot.setPixel32(x, 0, color);
    drawBitmap(d, snapshot, m, null, "erase", null, false, false, "drawing");
  }
  assert.deepEqual([...d.readable], [0xff33cc66, 0, 0x80196633, 0xff33cc66]);
});

test("a second mask reads stored source alpha but treats an opaque target as opaque", () => {
  const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const mask = new BitmapStore(1, 1, true, 0x80000000);
  const erased = () => {
    const d = new BitmapStore(1, 1, false, 0xffffffff);
    drawBitmap(d, mask, identity, null, "erase", null, false, false, "bitmap", 18, 4, "auto");
    assert.equal(d.getPixel32(0, 0), 0x7f7f7f7f);
    return d;
  };
  for (const [mode, expected] of [
    ["alpha", 0x7f3f3f3f],
    ["erase", 0x803f3f3f],
    ["normal", 0x7f7f7f7f],
    ["layer", 0xffbebebe],
  ] as const) {
    for (const self of [true, false]) {
      const d = erased();
      drawBitmap(
        d,
        self ? d : d.clone(),
        identity,
        null,
        mode,
        null,
        false,
        false,
        "bitmap",
        18,
        4,
        "auto",
      );
      assert.equal(d.getPixel32(0, 0), expected, mode);
    }
  }

  const d = erased();
  const tint = { rMul: 1, gMul: 1, bMul: 1, aMul: 0.5, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
  drawBitmap(d, d.clone(), identity, tint, "normal", null, false, false, "bitmap", 18, 4, "auto");
  assert.equal(d.getPixel32(0, 0), 0x9e9e9e9e);
});

test("erasing a masked opaque bitmap distinguishes whole and split scanlines", () => {
  const half = new BitmapStore(9, 8, true, 0x80000000);
  const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const mask = new BitmapStore(5, 3, true, 0xff223344);
  const origin = { ...identity, tx: 1.5, ty: 1.5 };
  for (const quality of [4, "8x8linear"] as const) {
    const dest = new BitmapStore(9, 8, false, 0xffffffff);
    drawBitmap(dest, half, identity, null, "erase", null, false, false, "bitmap", 18, 4, "auto");
    drawBitmap(
      dest,
      mask,
      origin,
      null,
      "erase",
      null,
      false,
      false,
      "bitmap",
      18,
      quality,
      "never",
    );

    const pixels = dest.readable;
    assert.equal(pixels[10], 0x7f7f7f7f);
    assert.equal(pixels[11], 0xff7f7f7f);
    assert.equal(pixels[19], 0x7f7f7f7f);
    assert.equal(pixels[20], 0);
  }
});

test("a shifted Bitmap carries stored alpha to an opaque destination", () => {
  const src = new BitmapStore(5, 7, false, 0xffffffff);
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 1, ty: 0 };
  src.pixels.fill(0x7f7f7f7f);
  src.holdsAlpha = true;
  for (const bitmap of [true, false]) {
    const dest = new BitmapStore(5, 9, false, 0xffff0000);
    drawBitmap(
      dest,
      src,
      m,
      null,
      "normal",
      null,
      false,
      !bitmap,
      bitmap ? "bitmap" : null,
      18,
      4,
      bitmap ? "auto" : undefined,
    );
    assert.equal(dest.getPixel32(0, 0), 0xffff0000);
    assert.equal(dest.getPixel32(1, 0), bitmap ? 0x7f7f7f7f : 0xff7f7f7f);
    assert.equal(dest.drawable[1], 0xff7f7f7f);
  }
});

test("a transparent border is remembered across writes on the same data but checked on a clone", () => {
  const sample = (src: BitmapStore) => {
    const out = new BitmapStore(1, 1, true, 0x7f414f88);
    drawBitmap(out, src, shifted, null, "multiply", null, false, false, "bitmap", 18, 4, "never");
    return out.readable[0];
  };
  const src = new BitmapStore(8, 8, true, 0);
  assert.equal(sample(src), 0x7f202744);
  src.setPixel32(0, 0, 0xff193887);
  assert.equal(sample(src), 0xff0f2467);
  assert.equal(sample(src.clone()), 0x9e1b264c);
});

test("the first and last edges snap in drawing order when a clear border was found", () => {
  const src = new BitmapStore(3, 3, true, 0);
  const out = new BitmapStore(4, 4, true, 0);
  drawBitmap(out, src, shifted, null, "normal", null, true, false, "bitmap", 18, 4, "never");
  src.fillRect({ x: 0, y: 0, width: 3, height: 3 }, 0xffff0000);

  const first = (tx: number) => {
    const m = { a: -0.02, b: 0, c: 0, d: 1, tx, ty: 0 };
    out.fillRect({ x: 0, y: 0, width: 4, height: 4 }, 0x7f414f88);
    drawBitmap(out, src, m, null, "multiply", null, true, false, "bitmap", 18, 16, "never");

    return out.readable[0];
  };

  assert.equal(first(0.25), 0xffa00000);
  assert.equal(first(1), 0x7f202744);
});

test("whole horizontal steps can skip smoothing even when the image is taller", () => {
  const src = new BitmapStore(3, 3, false, 0xffffffff);
  src.fillRect({ x: 0, y: 0, width: 3, height: 1 }, 0xff000000);
  for (const a of [1, -1]) {
    const out = new BitmapStore(3, 6, true, 0);
    const m = { a, b: 0, c: 0, d: 2, tx: a > 0 ? 0 : 3, ty: 0 };
    drawBitmap(out, src, m, null, "normal", null, true, true, null, 18);
    assert.equal(out.readable[4], 0xff000000);
    assert.equal(out.readable[7], 0xffffffff);

    // One destination pixel is half a source texel here.
    drawBitmap(out, src, { ...m, ty: 1 }, null, "normal", null, true, true, null, 18);
    assert.equal(out.readable[7], 0xff3f3f3f);
  }
});

test("whole-pixel moves clip to the exact width and height even past single precision", (t) => {
  const red = new BitmapStore(1, 1, true, 0xffff0000);
  const side = 2 ** 24 + 1;
  const pixels = new Uint32Array(side);
  const move = (src: BitmapStore, tx: number, ty: number) => {
    const dest = new BitmapStore(1, 1, true, 0xff123456);
    const m = { a: 1, b: 0, c: 0, d: 1, tx, ty };
    drawBitmap(dest, src, m, null, "layer", null, false, true, null, 18);

    return dest;
  };
  // The earlier draw leaves a red pixel in the reusable row.
  assert.equal(move(red, 0, 0).readable[0], 0xffff0000);
  for (const [w, h] of [
    [side, 1],
    [1, side],
  ]) {
    const src = new BitmapStore(w, h, true, 0, pixels);
    const read = t.mock.getter(src, "drawable");
    const dest = move(src, w === side ? -w : 0, h === side ? -h : 0);
    assert.equal(dest.version, 0);
    assert.equal(dest.readable[0], 0xff123456);
    assert.equal(read.mock.callCount(), 0);
  }
});

test("a direct shift over itself reads ahead from the first aligned source column", () => {
  const src = new BitmapStore(21, 4, false, 0);
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 1, ty: 0 };
  const pixels = src.pixels;
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = 0xff000000 | i;
  }

  drawBitmap(src, src, m, null, "normal", null, false, true, null, 18);
  const indices = Array.from(src.readable, (p) => p & 255);
  // Twenty shifted pixels let AIR take a block of sixteen. Each row
  // has a different start alignment because the stride is 21.
  assert.deepEqual(
    indices.slice(0, 21),
    [0, 0, 0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 16, 16, 16],
  );
  assert.deepEqual(
    indices.slice(63),
    [63, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 78, 78, 78, 78],
  );
});

test("a sheared self-draw can sample before the preceding partial pixel is resolved", () => {
  const edge = (height: number, b: number, c: number, d: number, tx: number, ty: number) => {
    const src = new BitmapStore(27, height, true, 0);
    const pixels = src.pixels;
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = (i % 2 === 0 ? 0xff33bbcc : 0xffcc3377) + i;
    }

    const m = { a: 1, b, c, d, tx, ty };
    drawBitmap(src, src, m, null, "normal", null, false, false, "bitmap", 18, 8, "never");

    return [...src.readable.subarray(0, 5)];
  };

  assert.deepEqual(
    edge(1, 0.25, 0, 1, 1, 0),
    [0xff33bbcc, 0xff50a0bb, 0xff886e9d, 0xff9c5d94, 0xff3cb3ca],
  );
  assert.deepEqual(
    edge(3, -0.5, -0.25, 1, 1, 0),
    [0xff32bbcc, 0xff32bbcc, 0xff33bbe8, 0xffcc3394, 0xff32bc19],
  );
  assert.deepEqual(
    edge(3, 0, -0.125, 0.5, 2, 0.25),
    [0xff33bbcc, 0xffc5387b, 0xff32bbcd, 0xffc6367a, 0xff32bbce],
  );
});

test("an opaque self-draw samples clamped ends inward before reading the middle", () => {
  const src = new BitmapStore(19, 9, false, 0);
  const pixels = src.pixels;
  const draw = (b: number, ty: number, quality: BitmapQuality) => {
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = (i % 2 === 0 ? 0xff33bbcc : 0xffcc3377) + i;
    }

    const m = { a: 1, b, c: -0.5 * b, d: 1, tx: 1, ty };
    drawBitmap(src, src, m, null, "normal", null, true, true, null, 18, quality);

    return src.readable;
  };

  const last = [0xffba421b, 0xff678c4a, 0xffc03d1b];
  assert.deepEqual([...draw(-0.125, 0, 4).subarray(157, 160)], last);
  assert.deepEqual([...draw(-0.125, 0, "best").subarray(157, 160)], last);
  // Best quality reads the whole interior before writing the first group.
  assert.deepEqual(
    [...draw(0, 0.25, "best").subarray(42, 47)],
    [0xffbe3e9f, 0xff47a7e1, 0xffbc40a1, 0xff46a9e3, 0xffbb41a3],
  );
});

test("a draw at a whole pixel, unscaled, composites as the general path does", () => {
  let seed = 3;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed;
  };
  const filled = (width: number, height: number, transparent: boolean) => {
    const store = new BitmapStore(width, height, transparent, 0);
    for (let i = 0; i < store.pixels.length; i++) {
      store.pixels[i] = store.premultiplied(random() | (i % 3 === 0 ? 0 : 0x40000000));
    }

    return store;
  };
  const source = filled(7, 5, true);
  const ct = { rMul: 0.5, gMul: 1, bMul: 1.5, aMul: 0.75, rAdd: 10, gAdd: -20, bAdd: 0, aAdd: 5 };
  for (const transparent of [true, false]) {
    for (const mode of ["normal", "multiply", "difference", "invert"]) {
      for (const colors of [null, ct]) {
        const clip = { x: 1, y: 0, width: 8, height: 6 };
        const fast = filled(10, 8, transparent);
        const general = fast.clone();
        // A skew too small to move any sample keeps the general path.
        drawBitmap(
          fast,
          source,
          { a: 1, b: 0, c: 0, d: 1, tx: 3, ty: 2 },
          colors,
          mode,
          clip,
          false,
        );
        drawBitmap(
          general,
          source,
          { a: 1, b: 0, c: 1e-12, d: 1, tx: 3, ty: 2 },
          colors,
          mode,
          clip,
          false,
        );
        assert.deepEqual(fast.pixels, general.pixels, `${mode} ${transparent} ${!!colors}`);
      }
    }
  }
});

test("a draw that covers no pixel leaves a store the GPU drew last where it is", () => {
  const store = new BitmapStore(8, 8, true, 0);
  let reads = 0;
  const copy = {
    version: -1,
    read: () => {
      reads++;
      return new Uint32Array(64);
    },
    copy: () => true,
    fill: () => true,
    destroy: () => {},
  };
  store.copies.add(copy);
  store.drawnOnGpu(copy);

  // A pixel's tenth, short of every sample of the pixel it lies in, and a clear pixel at a
  // whole one: neither puts a pixel, so neither counts as a change.
  const version = store.version;
  const source = new BitmapStore(1, 1, true, 0xffffffff);
  const tenth = { a: 0.1, b: 0, c: 0, d: 0.1, tx: 2, ty: 2 };
  drawBitmap(store, source, tenth, null, "normal", null, false);
  const clear = new BitmapStore(1, 1, true, 0);
  drawBitmap(store, clear, { a: 1, b: 0, c: 0, d: 1, tx: 2, ty: 2 }, null, "normal", null, false);
  assert.equal(reads, 0);
  assert.equal(store.version, version);

  drawBitmap(store, source, { a: 2, b: 0, c: 0, d: 2, tx: 2, ty: 2 }, null, "normal", null, false);
  assert.equal(reads, 1);
});

test("alpha coverage of 64 projected bitmaps matches AIR at every pixel", () => {
  // A white source over clear exposes the coverage of the projected
  // outline. adl ran the same 64 matrices and source sizes at high quality.
  const hash = createHash("sha256");
  let seed = 7;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  const matrices = [
    { a: 1, b: 0, c: 0, d: 1, tx: 3.25, ty: 2.75 },
    { a: -2, b: 0, c: 0, d: 0.5, tx: 30.125, ty: 1.5 },
    { a: 0, b: 1.5, c: -1.5, d: 0, tx: 28, ty: 0.25 },
    { a: 2e-6, b: 1, c: -1, d: 0, tx: 20, ty: 3 },
  ];
  for (let i = 0; i < 60; i++) {
    const turn = random() * 7;
    const scale = 0.3 + random() * 3;
    matrices.push({
      a: Math.cos(turn) * scale * (random() < 0.3 ? -1 : 1),
      b: Math.sin(turn) * scale,
      c: -Math.sin(turn) * scale,
      d: Math.cos(turn) * scale,
      tx: random() * 40,
      ty: random() * 40,
    });
  }

  for (const m of matrices) {
    const source = new BitmapStore(
      7 + Math.floor(random() * 9),
      5 + Math.floor(random() * 9),
      true,
      0xffffffff,
    );
    const store = new BitmapStore(48, 48, true, 0);
    drawBitmap(store, source, m, null, "normal", null, false, true);

    const expected = new BitmapStore(48, 48, true, 0);
    referenceDraw(expected, source, m, null, "normal", null, false, true);
    assert.deepEqual(store.pixels, expected.pixels, JSON.stringify(m));
    hash.update(Uint8Array.from(store.pixels, (p) => p >>> 24));
  }

  assert.equal(
    hash.digest("hex"),
    "2d97f2d58d8b3ced180e07732050b70ac710da144f23a828d65d5fd29312dd6b",
  );
});

test("draw rounds blend channels as AIR does for two translucent colours and exact high ties", () => {
  // Read the stored bytes in adl by copying them to an opaque bitmap
  // with threshold and copySource. The last two pairs are exact ties.
  const source = storeOf(3, 1, true, [0x361a3333, 0xffff0000, 0xffffffff]);
  const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const targets: Record<string, number[]> = {
    multiply: [0x81103878, 0xff330000, 0xffffffff],
    screen: [0x811a477b, 0xffffbb11, 0xffffffff],
    lighten: [0x811a4679, 0xffffbb11, 0xffffffff],
    darken: [0x81103879, 0xff330000, 0xffffffff],
    difference: [0x811a4166, 0xffccbb11, 0xff000000],
    invert: [0x81364469, 0xffcc44ee, 0xff000000],
    overlay: [0x81103d7a, 0xff667600, 0xfffefefe],
    hardlight: [0x8110467a, 0xfffe0000, 0xfffefefe],
  };
  for (const [mode, expected] of Object.entries(targets)) {
    const dest = storeOf(3, 1, true, [0x6000195a, 0xff33bb11, 0xffffffff]);
    drawBitmap(dest, source, matrix, null, mode, null, false);
    assert.deepEqual([...dest.pixels], expected, mode);
  }
});

test("a draw by rows puts what a draw a pixel at a time puts, into itself and at whole pixels too", () => {
  let seed = 11;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  const below = (n: number) => Math.floor(random() * n);
  const pixel = () => {
    const a = random() < 0.4 ? 255 : random() < 0.3 ? 0 : below(256);
    const c = () => Math.round((below(256) * a) / 255);
    return ((a << 24) | (c() << 16) | (c() << 8) | c()) >>> 0;
  };
  const modes = [
    "normal",
    "multiply",
    "screen",
    "lighten",
    "darken",
    "difference",
    "add",
    "subtract",
    "invert",
    "overlay",
    "hardlight",
  ];

  for (let i = 0; i < 400; i++) {
    const width = 1 + below(14);
    const height = 1 + below(12);
    const transparent = random() < 0.7;
    const pixels = Array.from({ length: width * height }, () => {
      const p = pixel();
      return transparent ? p : (p | 0xff000000) >>> 0;
    });
    // Into itself, a row at a time or in scan order; at a whole pixel; or anywhere.
    const kind = i % 4;
    const turn = random() * 7;
    const scale = 0.4 + random() * 2;
    const m: Affine =
      kind === 2
        ? { a: 1, b: 0, c: 0, d: 1, tx: below(9) - 4, ty: below(9) - 4 }
        : {
            a: Math.cos(turn) * scale,
            b: Math.sin(turn) * scale,
            c: -Math.sin(turn) * scale,
            d: Math.cos(turn) * scale,
            tx: random() * 12 - 4,
            ty: random() * 12 - 4,
          };
    const ct =
      random() < 0.5
        ? null
        : {
            rMul: random() * 2,
            gMul: 1,
            bMul: random(),
            aMul: random() * 1.2,
            rAdd: below(80) - 40,
            gAdd: 0,
            bAdd: 10,
            aAdd: below(120) - 80,
          };
    const mode = modes[below(modes.length)];
    const smooth = random() < 0.5;
    const rows = kind === 0;
    const self = kind < 2;
    const sourcePixels = Array.from({ length: 36 }, pixel);

    const drawn = storeOf(width, height, transparent, pixels);
    const expected = storeOf(width, height, transparent, pixels);
    const from = self ? drawn : storeOf(6, 6, true, sourcePixels);
    drawBitmap(drawn, from, m, ct, mode, null, smooth, rows);
    const reference = self ? expected : storeOf(6, 6, true, sourcePixels);
    referenceDraw(expected, reference, m, ct, mode, null, smooth, rows);
    const label = JSON.stringify({ i, m, ct, mode, smooth, rows, self });
    assert.deepEqual(drawn.pixels, expected.pixels, label);
  }
});
