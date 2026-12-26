// copyPixels into a bitmap that lies in the render module's memory
// (@swf2es/native's CopyTarget) against the same a pixel at a time, through
// sources it keeps, stages, loses for others and shares with another target.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COPY_MOVE,
  COPY_OVER,
  COPY_REPLACE,
  CopySheet,
  CopyTarget,
  over,
} from "@swf2es/native/render";

let seed = 5;
const int = (n: number) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 2 ** 32) * n);
};

/** Runs of clear, solid and other pixels, some of them of a colour past their alpha. */
function art(length: number): Uint32Array {
  const pixels = new Uint32Array(length);
  for (let i = 0; i < length; ) {
    const kind = int(4);
    for (const end = Math.min(length, i + 1 + int(40)); i < end; i++) {
      const v = (int(65536) * 65536 + int(65536)) >>> 0;
      pixels[i] = kind === 0 ? 0 : kind === 1 ? v & 0xffffff : kind === 2 ? v | 0xff000000 : v;
    }
  }

  return pixels;
}

/** A pixel scaled by a mask's alpha, as Flash's alpha bitmap scales it. */
function masked(p: number, a: number): number {
  let out = 0;
  for (const shift of [0, 8, 16, 24]) {
    out += ((((p >>> shift) & 255) * a) >> 8) * 2 ** shift;
  }

  return a === 255 ? p : out;
}

interface Source {
  pixels: Uint32Array;
  width: number;
  height: number;
  sheet: CopySheet;
}

const source = (width: number, height: number): Source => ({
  pixels: art(width * height),
  width,
  height,
  sheet: new CopySheet(),
});

/** One copy made by `target` and into `expected`, a pixel at a time, after which both hold the same. */
function copy(
  target: CopyTarget,
  expected: Uint32Array,
  width: number,
  kind: number,
  s: Source,
  mask: Source | null,
  sheets = true,
): void {
  const height = expected.length / width;
  const w = 1 + int(Math.min(width, s.width, mask?.width ?? width));
  const h = 1 + int(Math.min(height, s.height, mask?.height ?? height));
  const [x, y] = [int(width - w + 1), int(height - h + 1)];
  const [sx, sy] = [int(s.width - w + 1), int(s.height - h + 1)];
  const [mx, my] = mask ? [int(mask.width - w + 1), int(mask.height - h + 1)] : [0, 0];
  for (let row = 0; row < h; row++) {
    for (let i = 0; i < w; i++) {
      const at = (y + row) * width + x + i;
      let p = s.pixels[(sy + row) * s.width + sx + i];
      if (mask) {
        p = masked(p, mask.pixels[(my + row) * mask.width + mx + i] >>> 24);
      }

      expected[at] = kind === COPY_OVER ? over(p, expected[at]) : p;
    }
  }

  const copied = target.copy(
    kind,
    x,
    y,
    w,
    h,
    s.pixels,
    s.width,
    sx,
    sy,
    sheets ? s.sheet : null,
    mask?.pixels ?? null,
    mask?.width ?? 0,
    mx,
    my,
    mask && sheets ? mask.sheet : null,
  );
  assert.equal(copied, true);
  assert.equal(
    expected.findIndex((v, i) => v !== target.pixels[i]),
    -1,
  );
}

const made = (pixels: Uint32Array, width: number): CopyTarget => {
  const target = CopyTarget.of(pixels, width);
  assert.ok(target);
  return target;
};

test("copies from kept, staged and changing sources, through masks or none, are as a pixel at a time", () => {
  const width = 97;
  const first = art(width * 61);
  const expected = [first.slice(), first.slice()];
  const targets = expected.map((pixels) => made(pixels, width));
  const sources = [source(64, 64), source(33, 40), source(5, 7), source(1, 1), source(200, 90)];
  for (let i = 0; i < 3000; i++) {
    const k = int(4) === 0 ? 1 : 0;
    const s = sources[int(sources.length)];
    const mask = int(3) === 0 ? (int(3) === 0 ? s : sources[int(sources.length)]) : null;
    const kind = mask ? (int(2) ? COPY_OVER : COPY_REPLACE) : int(3) ? COPY_OVER : COPY_MOVE;
    copy(targets[k], expected[k], width, kind, s, mask, int(8) !== 0);
    if (int(6) === 0) {
      // Changed, now and then, as a script's writes change it.
      const changed = sources[int(sources.length)];
      changed.pixels.set(art(1 + int(changed.pixels.length)));
      changed.sheet.version++;
    }

    if (int(9) === 0) {
      // The pixels are written like any array's between copies.
      const at = int(first.length);
      targets[k].pixels[at] = 0x80402010;
      expected[k][at] = 0x80402010;
    }
  }
});

test("sources larger together than what a target keeps, or alone, are copied from all the same", () => {
  const width = 300;
  const expected = art(width * 200);
  const target = made(expected, width);
  // Six of 262,144 pixels where it keeps four; one of more than it keeps; rows wider than it stages at once.
  const sources = Array.from({ length: 6 }, () => source(512, 512));
  sources.push(source(1500, 800));
  const wide = source(70_000, 3);
  for (let i = 0; i < 1000; i++) {
    const s = i % 50 === 49 ? wide : sources[int(sources.length)];
    const mask = i % 3 ? null : sources[int(6)];
    copy(target, expected, width, i % 5 ? COPY_OVER : mask ? COPY_REPLACE : COPY_MOVE, s, mask);
  }
});

test("numbers that fit no bitmap copy nothing, nor are rows too wide to stage blended", () => {
  const target = made(new Uint32Array(100), 10);
  const s = source(8, 8);
  const at = (x: number, y: number, w: number, h: number, sx = 0, sy = 0, mx = 0) =>
    target.copy(COPY_OVER, x, y, w, h, s.pixels, 8, sx, sy, s.sheet, s.pixels, 8, mx, 0, s.sheet);
  assert.equal(at(0, 0, 8, 8), true);
  const before = target.pixels.slice();
  for (const numbers of [
    [3, 0, 8, 8],
    [0, 3, 8, 8],
    [-1, 0, 2, 2],
    [0, -1, 2, 2],
    [0, 0, 0, 2],
    [0, 0, 2, 0],
    [0, 0, Number.NaN, 2],
    [0, 0, 9, 1],
    [0, 0, 4, 4, 5, 0],
    [0, 0, 4, 4, 0, 5],
    [0, 0, 4, 4, 0, 0, 5],
    [0, 0, 4, 4, 0, 0, -1],
  ] as const) {
    assert.equal(
      at(...(numbers as unknown as [number, number, number, number])),
      false,
      `${numbers}`,
    );
  }

  const wide = made(new Uint32Array(40_000), 40_000);
  const row = source(40_000, 1);
  const all = (kind: number) =>
    wide.copy(kind, 0, 0, 40_000, 1, row.pixels, 40_000, 0, 0, null, null, 0, 0, 0, null);
  assert.equal(all(COPY_OVER), false);
  assert.ok(wide.pixels.every((p) => p === 0));
  assert.deepEqual(target.pixels, before);
  // Moved as they are, pixels are not staged.
  assert.equal(all(COPY_MOVE), true);
  assert.deepEqual(wide.pixels, row.pixels);
});

test("a target's memory never grows, so that its pixels stay the bitmap's", () => {
  const target = made(new Uint32Array(64 * 64), 64);
  const { buffer } = target.pixels;
  const bytes = buffer.byteLength;
  const expected = new Uint32Array(64 * 64);
  const sources = Array.from({ length: 40 }, () => source(256, 256));
  for (let i = 0; i < 400; i++) {
    copy(target, expected, 64, COPY_OVER, sources[i % 40], null);
  }

  assert.equal(target.pixels.length, 64 * 64);
  assert.equal(target.pixels.buffer, buffer);
  assert.equal(buffer.byteLength, bytes);
  assert.equal(target.use.copied, true);
  assert.equal(CopyTarget.of(new Uint32Array(CopyTarget.most), 1024)?.pixels.length, 30 << 20);
  // More pixels than the module's memory may hold.
  const huge = { length: 40 << 20 } as Uint32Array;
  assert.equal(CopyTarget.of(huge, 1024), null);
});
