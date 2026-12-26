// The bitmaps whose pixels lie in native memory of their own
// (copy-targets.ts): which move there and when, how many, and that they
// come back, and that copies leave there what they leave anywhere else.
// store-textures.test.ts has all else that writes a store between copies.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  drawKernelFrame,
  drawKernelLetGo,
  drawKernelUsed,
} from "../../../../packages/player/dist/bitmap/kernel.js";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const SIZE = 64;
const whole = { x: 0, y: 0, width: SIZE, height: SIZE };
const tile = new BitmapStore(SIZE, SIZE, true, 0x80402010);
/** The whole copies that move a store's pixels: 1,048,576 of them, and 64 more a call. */
const COPIES = Math.ceil((1 << 20) / (SIZE * SIZE + 64));

/** Whether the store's pixels lie in the memory of a module. */
const placed = (store: BitmapStore) => store.readable.byteLength < store.readable.buffer.byteLength;

const store = () => new BitmapStore(SIZE, SIZE, true, 0xff102030);

function copy(into: BitmapStore, times: number): void {
  for (let i = 0; i < times; i++) {
    into.copyPixels(tile, whole, 0, 0, true);
  }
}

/** Every target let go of, as the last player to end does, and collected. */
async function none(): Promise<void> {
  drawKernelUsed();
  drawKernelLetGo();
  for (let i = 0; i < 3; i++) {
    await turn();
    gc();
  }

  await turn();
}

afterEach(none);

test("a bitmap copied into much and often moves to native memory, and back once copies stop", () => {
  const into = store();
  copy(into, COPIES - 1);
  assert.equal(placed(into), false);
  const before = into.readable.slice();
  copy(into, 1);
  assert.equal(placed(into), true);
  const still = store();
  still.pixels.set(before);
  copy(still, 1);
  assert.deepEqual(into.readable, still.readable);

  // Copies now and then keep it there; whatever else is done with it does not.
  for (let i = 0; i < 300; i++) {
    drawKernelFrame();
    if (i % 100 === 0) {
      copy(into, 1);
    }
  }

  assert.equal(placed(into), true);
  into.fillRect(whole, 0xff405060);
  into.setPixel32(3, 4, 0xff0000ff);
  for (let i = 0; i < 130; i++) {
    drawKernelFrame();
    void into.getPixel32(3, 4);
  }

  assert.equal(placed(into), false);
  assert.equal(into.getPixel32(3, 4), 0xff0000ff);
  assert.equal(into.getPixel32(4, 4), 0xff405060);
  assert.equal(into.readable.length, SIZE * SIZE);
});

test("copies into native memory are as copies into any bitmap", () => {
  let seed = 3;
  const int = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const color = () => [0, 0xff000000 + int(1 << 24), int(2 ** 32)][int(3)] >>> 0;
  const change = (s: BitmapStore) => {
    const at = { x: int(s.width), y: int(s.height), width: 1 + int(9), height: 1 + int(9) };
    switch (int(4)) {
      case 0:
        s.setPixel32(at.x, at.y, color());
        break;
      case 1:
        s.fillRect(at, color());
        break;
      case 2:
        s.copyPixels(tile, at, at.y, at.x, true);
        break;
      default:
        // An opaque bitmap's own alphas, as an erase leaves them.
        s.pixels.fill(s.transparent ? 0x40201008 : 0x80102030, int(s.pixels.length));
        s.holdsAlpha ||= !s.transparent;
        s.changed();
    }
  };
  const sources = [
    [40, 30],
    [9, 7],
    [50, 60],
    [16, 16],
    [31, 8],
  ].map(([width, height], i) => {
    const s = new BitmapStore(width, height, i % 3 !== 2, 0);
    s.setVector({ x: 0, y: 0, width, height }, Array.from({ length: width * height }, color));
    return s;
  });

  for (const transparent of [true, false]) {
    const [into, still] = [0, 1].map(() => new BitmapStore(70, 50, transparent, 0x80402010));
    // Its copies are never counted, so that it stays where it is.
    Object.assign(still, { copied: Number.NEGATIVE_INFINITY });
    for (let i = 0; i < 400; i++) {
      into.copyPixels(tile, whole, 0, 0, true);
      still.copyPixels(tile, whole, 0, 0, true);
    }

    assert.equal(placed(into), true);
    for (let i = 0; i < 4000; i++) {
      const source = sources[int(5)];
      const mask = [null, null, source, sources[int(5)]][int(4)];
      const all = int(3) === 0;
      const rect = {
        x: all ? 0 : int(source.width + 4) - 4,
        y: all ? 0 : int(source.height + 4) - 4,
        width: all ? source.width : int(source.width + 6),
        height: all ? source.height : int(source.height + 6),
      };
      const [x, y] = [int(76) - 6, int(56) - 6];
      const [ax, ay] = int(2) ? [0, 0] : [int(16) - 8, int(16) - 8];
      const merges = int(3) > 0;
      if (int(6) === 0) {
        change(source);
      }

      into.copyPixels(source, rect, x, y, merges, mask, ax, ay);
      still.copyPixels(source, rect, x, y, merges, mask, ax, ay);
      assert.equal(into.holdsAlpha, still.holdsAlpha);
      const differs = into.readable.findIndex((v, at) => v !== still.readable[at]);
      assert.equal(differs, -1, `copy ${i}: ${JSON.stringify({ rect, x, y, merges, ax, ay })}`);
    }

    assert.equal(placed(into), true);
    assert.equal(placed(still), false);
  }
});

test("a large bitmap moves only for as much copied as twice its pixels", () => {
  const into = new BitmapStore(2048, 1024, true, 0);
  const calls = Math.ceil((2 * 2048 * 1024) / (SIZE * SIZE + 64));
  copy(into, calls - 1);
  assert.equal(placed(into), false);
  copy(into, 1);
  assert.equal(placed(into), true);
});

test("eight bitmaps lie there at most, and room is made as they are collected", async () => {
  let many = Array.from({ length: 10 }, store);
  for (const into of many) {
    copy(into, COPIES);
  }

  assert.equal(many.filter(placed).length, 8);
  // Those without a place are copied into where they are.
  copy(many[9], 1);
  copy(many[0], 1);
  assert.deepEqual(many[9].readable, many[0].readable.slice());

  // Dropped by the SWF, no list keeps them.
  many = [];
  for (let i = 0; i < 3; i++) {
    await turn();
    gc();
  }

  await turn();
  const next = store();
  copy(next, COPIES);
  assert.equal(placed(next), true);
});

test("a clone, a disposed bitmap and the last player to end leave the memory", () => {
  drawKernelUsed();
  const [into, other] = [store(), store()];
  copy(into, COPIES);
  copy(other, COPIES);
  const clone = into.clone();
  assert.equal(placed(clone), false);
  into.setPixel32(0, 0, 0);
  assert.notEqual(clone.getPixel32(0, 0), 0);
  into.dispose();
  assert.equal(into.readable.length, 0);
  assert.equal(placed(other), true);
  drawKernelLetGo();
  assert.equal(placed(other), false);
  copy(other, 1);
  assert.equal(other.readable.length, SIZE * SIZE);
});

test("a write a script runs in the middle of keeps the array it writes", () => {
  const into = store();
  copy(into, COPIES);
  const colors = Array.from({ length: SIZE * SIZE }, () => 0xff010203);
  Object.defineProperty(colors, 5, {
    get() {
      // As a player ending, and copies that would move them, within a getter.
      drawKernelUsed();
      drawKernelLetGo();
      copy(into, COPIES + 1);
      return 0xff010203;
    },
  });
  into.setVector(whole, colors);
  assert.equal(into.getPixel32(9, 0), 0xff010203);
  assert.equal(into.getPixel32(SIZE - 1, SIZE - 1), 0xff010203);
});
