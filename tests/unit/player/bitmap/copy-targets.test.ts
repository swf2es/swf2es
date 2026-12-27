// The bitmaps whose pixels lie in native memory of their own
// (copy-targets.ts): which move there and when, how many, that they come
// back, what a refused memory leaves, and that copies leave there what they
// leave anywhere else. store-textures.test.ts has all else that writes a
// store between copies.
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
/** A whole copy, as movesPixels counts it. */
const CALL = SIZE * SIZE + 64;
/** The whole copies in one frame after which the next one's first moves a store's pixels: 1,048,576 of them, less a 32nd. */
const COPIES = Math.ceil((2 ** 20 * 32) / 31 / CALL);
/** The whole copies that move them within one frame. */
const AT_ONCE = Math.ceil(2 ** 22 / CALL);

/** Whether the store's pixels lie in the memory of a module. */
const placed = (store: BitmapStore) => store.readable.byteLength < store.readable.buffer.byteLength;

const store = () => new BitmapStore(SIZE, SIZE, true, 0xff102030);

function copy(into: BitmapStore, times: number): void {
  for (let i = 0; i < times; i++) {
    into.copyPixels(tile, whole, 0, 0, true);
  }
}

/** Copied into in one frame and the next, so that its pixels move. */
function copyOften(...stores: BitmapStore[]): void {
  for (const into of stores) {
    copy(into, COPIES);
  }

  drawKernelFrame();
  for (const into of stores) {
    copy(into, 1);
  }
}

function frames(count: number): void {
  for (let i = 0; i < count; i++) {
    drawKernelFrame();
  }
}

/** What the test before made collected, and with it the native memory, once the last player ended. */
async function collected(): Promise<void> {
  drawKernelUsed();
  drawKernelLetGo();
  for (let i = 0; i < 3; i++) {
    await turn();
    gc();
  }

  await turn();
}

afterEach(collected);

test("a bitmap copied into much moves to native memory in the next frame, and back once copies stop", () => {
  const less = store();
  copy(less, COPIES - 1);
  drawKernelFrame();
  copy(less, 1);
  assert.equal(placed(less), false);

  const into = store();
  copy(into, COPIES);
  assert.equal(placed(into), false);
  drawKernelFrame();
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

test("copies of long ago count for nothing, and a few in every frame add up", () => {
  // Far more over the frames than moves a bitmap in two of them.
  const [seldom, now] = [store(), store()];
  for (let i = 0; i < 40; i++) {
    copy(seldom, COPIES);
    assert.equal(placed(seldom), false);
    frames(32);
  }

  // 32 frames' worth of them is as much as they come to.
  for (let i = 0; i < 100; i++) {
    copy(now, 6);
    drawKernelFrame();
  }

  assert.equal(placed(now), false);
  for (let i = 0; i < 100; i++) {
    copy(now, 12);
    drawKernelFrame();
  }

  assert.equal(placed(now), true);
});

test("a bitmap moves the same on every display and beside other players", () => {
  // Whole copies at each frame of a SWF, among the calls of `players` players at a display's rate.
  const movesAt = (fps: number, hertz: number, players: number, start: number, copies = 16) => {
    const into = store();
    let call = 0;
    for (let frame = 0; frame < 60; frame++) {
      for (; call / hertz <= frame / fps; call++) {
        for (let player = 0; player < players; player++) {
          drawKernelFrame(start + (call * 1000) / hertz);
        }
      }

      copy(into, copies);
      if (placed(into)) {
        return frame;
      }
    }

    return null;
  };

  const alone = movesAt(30, 60, 1, 1e6);
  assert.ok(alone !== null && alone > 10, `${alone}`);
  let start = 2e6;
  for (const [hertz, players] of [
    [60, 6],
    [120, 1],
    [144, 4],
    [240, 1],
  ]) {
    const at = movesAt(30, hertz, players, start);
    assert.ok(at !== null && Math.abs(at - alone) <= 4, `${hertz} Hz, ${players}: ${at}, ${alone}`);
    start += 1e6;
  }

  assert.notEqual(movesAt(12, 144, 2, start, 40), null);
});

test("a bitmap copied into within one frame alone moves only for far more", () => {
  const into = store();
  copy(into, AT_ONCE - 1);
  assert.equal(placed(into), false);
  copy(into, 1);
  assert.equal(placed(into), true);

  // Eight times its own pixels, where that is more.
  const large = new BitmapStore(1024, 1024, true, 0);
  const calls = Math.ceil(2 ** 23 / CALL);
  copy(large, calls - 1);
  assert.equal(placed(large), false);
  copy(large, 1);
  assert.equal(placed(large), true);

  // Moved as they are, its pixels gain little by it.
  const plain = store();
  for (let i = 0; i < AT_ONCE; i++) {
    plain.copyPixels(tile, whole, 0, 0, false);
  }

  assert.equal(placed(plain), false);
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
    // It stays where it is, however much is copied.
    Object.assign(still, { movesPixels: () => false });
    copyOften(into, still);
    copyOften(into, still);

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
  const calls = Math.ceil((2 * 2048 * 1024 * 32) / 31 / CALL);
  for (const [count, moves] of [
    [calls - 1, false],
    [calls, true],
  ] as const) {
    const into = new BitmapStore(2048, 1024, true, 0);
    copy(into, count);
    drawKernelFrame();
    copy(into, 1);
    assert.equal(placed(into), moves);
  }
});

test("a bitmap too large for a module's memory stays, and is no refusal to others", () => {
  const huge = new BitmapStore(6000, 5300, true, 0);
  const row = new BitmapStore(6000, 100, true, 0x80402010);
  for (let i = 0; i < 110; i++) {
    huge.copyPixels(row, { x: 0, y: 0, width: 6000, height: 100 }, 0, (i * 100) % 5300, true);
  }

  drawKernelFrame();
  huge.copyPixels(tile, whole, 0, 0, true);
  assert.equal(placed(huge), false);
  const into = store();
  copyOften(into);
  assert.equal(placed(into), true);
});

test("eight bitmaps lie there at most, and room is made as they are collected", async () => {
  let many = Array.from({ length: 10 }, store);
  copyOften(...many);
  assert.equal(many.filter(placed).length, 8);
  // Those without a place are copied into where they are.
  copy(many[9], 1);
  copy(many[0], 1);
  assert.deepEqual(many[9].readable, many[0].readable.slice());

  // Dropped by the SWF, no list keeps them.
  many = [];
  await collected();
  const next = store();
  copyOften(next);
  assert.equal(placed(next), true);
});

test("a clone and a disposed bitmap leave the memory", () => {
  const into = store();
  copyOften(into);
  const clone = into.clone();
  assert.equal(placed(clone), false);
  into.setPixel32(0, 0, 0);
  assert.notEqual(clone.getPixel32(0, 0), 0);
  into.dispose();
  assert.equal(into.readable.length, 0);
});

test("the last player's end copies nothing, and the memory goes with the bitmap", async () => {
  drawKernelUsed();
  let held: BitmapStore | null = store();
  copyOften(held);
  held.setPixel32(1, 2, 0xff010203);
  const pixels = held.readable.slice();
  const memory = new WeakRef(held.readable.buffer);
  drawKernelLetGo();
  // A page that holds the bitmap reads and writes it as before.
  assert.equal(placed(held), true);
  assert.deepEqual(held.readable, pixels);
  copy(held, 1);
  assert.notEqual(held.getPixel32(0, 0), 0);
  await collected();
  // As a boolean: the runner would print the whole of it.
  assert.equal(memory.deref() !== undefined, true);

  held = null;
  await collected();
  assert.equal(memory.deref() === undefined, true);
});

test("a bitmap dropped is collected with its memory by a GC within a frame", async () => {
  let into: BitmapStore | null = store();
  copyOften(into);
  const memory = new WeakRef(into.readable.buffer);
  into = null;
  // What a WeakRef was made of, or gave, stays till its task ends.
  await turn();
  drawKernelFrame();
  gc();
  assert.equal(memory.deref() === undefined, true);
});

test("a memory refused is not asked for again until the last player ends", () => {
  drawKernelUsed();
  // The kernels' own instance, made before memory ran out.
  copyOften(store());
  const { Instance } = WebAssembly;
  let asked = 0;
  WebAssembly.Instance = function refuse() {
    asked++;
    throw new RangeError("Out of memory: Cannot allocate Wasm memory for new instance");
  } as unknown as typeof Instance;
  const many = [store(), store(), store()];
  try {
    for (let i = 0; i < 10; i++) {
      copyOften(...many);
    }

    assert.equal(asked, 1);
    assert.equal(many.some(placed), false);
    drawKernelLetGo();
    copyOften(...many);
    assert.equal(asked, 2);
  } finally {
    WebAssembly.Instance = Instance;
  }

  drawKernelUsed();
  drawKernelLetGo();
  copyOften(...many);
  assert.equal(many.every(placed), true);
});

test("a bitmap there is no memory to take back stays in its own, and no frame throws", () => {
  drawKernelUsed();
  const [into, other] = [store(), store()];
  copyOften(into, other);
  let asked = 0;
  Object.defineProperty(into.readable, "slice", {
    configurable: true,
    value: () => {
      asked++;
      throw new RangeError("Array buffer allocation failed");
    },
  });
  const pixels = new Uint32Array(into.readable);
  frames(1000);
  // Asked once: each time, V8 would collect all garbage first.
  assert.equal(asked, 1);
  assert.equal(placed(into), true);
  assert.equal(placed(other), false);
  assert.equal(
    into.readable.every((v, i) => v === pixels[i]),
    true,
  );
  copy(into, 1);
  copy(other, 1);
  assert.equal(
    into.readable.every((v, i) => v === other.readable[i]),
    true,
  );
  frames(1000);
  drawKernelLetGo();
  assert.equal(asked, 1);
});

test("a write a script runs in the middle of keeps the array it writes", () => {
  const into = store();
  copyOften(into);
  const colors = Array.from({ length: SIZE * SIZE }, () => 0xff010203);
  Object.defineProperty(colors, 5, {
    get() {
      // Frames enough to take the pixels back, and copies that would move them, within a getter.
      frames(130);
      copyOften(into);
      copy(into, AT_ONCE);
      return 0xff010203;
    },
  });
  into.setVector(whole, colors);
  assert.equal(into.getPixel32(9, 0), 0xff010203);
  assert.equal(into.getPixel32(SIZE - 1, SIZE - 1), 0xff010203);
});

test("a write that throws midway is copied from as far as it came", () => {
  const into = store();
  copyOften(into);
  const colors = Array.from({ length: SIZE * SIZE }, () => 0xffaabbcc);
  Object.defineProperty(colors, SIZE * 40, {
    get() {
      throw new Error("midway");
    },
  });
  // Rows whole, and one that ends past the bytes there are.
  const bytes = new Uint8Array(SIZE * 40 * 4).fill(0xee);
  const writes = {
    setVector: (s: BitmapStore) => s.setVector(whole, colors),
    setWords: (s: BitmapStore) => s.setWords(whole, bytes, 0, SIZE * 40 + 1, true),
  };
  for (const [name, write] of Object.entries(writes)) {
    // Opaque, a value is written as it is read.
    const source = new BitmapStore(SIZE, SIZE, false, 0xff102030);
    // Kept there, at the version it has.
    for (let i = 0; i < 3; i++) {
      into.copyPixels(source, whole, 0, 0, false);
    }

    assert.throws(() => write(source));
    assert.notEqual(source.getPixel32(0, 0), 0xff102030, name);
    into.copyPixels(source, whole, 0, 0, false);
    assert.deepEqual(into.readable, source.readable.slice(), name);
  }
});
