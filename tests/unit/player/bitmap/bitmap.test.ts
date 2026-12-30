// The pixel store on its own: that it holds the Bitmaps showing it weakly,
// that one made of a colour makes its pixels only when used, and who holds
// its pixels as they are cloned, filled, drawn on the GPU and disposed of.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { BitmapStore, noticesRead } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { scroll } from "../../../../packages/player/dist/bitmap/ops.js";
import { premultiply, unmultiply } from "../../../../packages/player/dist/bitmap/pixel-format.js";
import { BitmapObject } from "../../../../packages/player/dist/display/display.js";
import { generator, lcg, randomStore, shuffledStore } from "./random-stores.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

test("a store tells the Bitmaps showing it of a change, and lets go of one dropped", async () => {
  const store = new BitmapStore(2, 2, true, 0);
  const kept = new BitmapObject(store);
  kept.dirty = 0;
  store.setPixel32(0, 0, 0xffffffff);
  assert.notEqual(kept.dirty, 0);

  // A Bitmap no one holds, shown by the same store: collected all the same.
  (() => {
    new BitmapObject(store);
  })();
  assert.equal(store.views.size, 2);
  await new Promise((resolve) => setImmediate(resolve));
  gc();
  // A change after a render, which tells the views again.
  noticesRead();
  store.setPixel32(1, 1, 0xffffffff);
  assert.equal(store.views.size, 1);

  // Shown no more: it leaves the store's views.
  kept.store = null;
  assert.equal(store.views.size, 0);
});

test("a store tells its Bitmaps of its first change till a render or a draw reads them, and of its disposal always", () => {
  const store = new BitmapStore(2, 2, true, 0);
  const shown = new BitmapObject(store);
  let told = 0;
  const pixelsChanged = shown.pixelsChanged.bind(shown);
  shown.pixelsChanged = (disposed: boolean) => {
    told++;
    pixelsChanged(disposed);
  };

  noticesRead();
  store.setPixel32(0, 0, 0xffffffff);
  store.setPixel(1, 0, 0xff0000);
  store.fillRect({ x: 0, y: 1, width: 2, height: 1 }, 0xff00ff00);
  assert.equal(told, 1);
  assert.equal(store.version, 3);

  // A render clears the marks: the next change marks the Bitmap again.
  noticesRead();
  shown.dirty = 0;
  store.setPixel32(1, 1, 0xff0000ff);
  assert.equal(told, 2);
  assert.notEqual(shown.dirty, 0);

  store.dispose();
  assert.equal(told, 3);
});

test("a store written on the GPU is read back once, when its pixels are next read", () => {
  const store = new BitmapStore(2, 1, true, 0);
  let reads = 0;
  let destroyed = false;
  const copy = {
    version: -1,
    read: () => {
      reads++;
      return Uint32Array.of(0xff102030, 0x80402010);
    },
    copy: () => false,
    fill: () => false,
    destroy: () => {
      destroyed = true;
    },
  };
  store.copies.add(copy);
  const seen: boolean[] = [];
  const view = { pixelsChanged: (disposed: boolean) => seen.push(disposed) };
  store.views.add(new WeakRef(view));

  const version = store.version;
  store.drawnOnGpu(copy);
  // The change is told and counted at once; nothing comes back yet.
  assert.deepEqual([store.newerOnGpu, store.version, reads, seen], [true, version + 1, 0, [false]]);

  assert.equal(store.getPixel32(0, 0).toString(16), "ff102030");
  assert.equal(store.getPixel32(1, 0).toString(16), "807f4020");
  assert.deepEqual([store.newerOnGpu, reads], [false, 1]);

  store.dispose();
  assert.equal(destroyed, true);
  assert.equal(store.gpu, null);
  assert.deepEqual(seen, [false, true]);
});

test("moves and fills of a store newer on the GPU stay there; the rest bring it back once", () => {
  const store = new BitmapStore(4, 4, true, 0);
  const done: string[] = [];
  let reads = 0;
  const copy = {
    version: -1,
    read: () => {
      reads++;
      return new Uint32Array(16).fill(0xff0000ff);
    },
    copy: (
      source: BitmapStore,
      r: { x: number; y: number; width: number; height: number },
      dx: number,
      dy: number,
    ) => {
      done.push(
        `copy ${source === store ? "self" : "other"} ${r.x},${r.y} ${r.width}x${r.height} to ${dx},${dy}`,
      );
      return true;
    },
    fill: (r: { x: number; y: number; width: number; height: number }, pixel: number) => {
      done.push(`fill ${r.x},${r.y} ${r.width}x${r.height} ${pixel.toString(16)}`);
      return true;
    },
    destroy: () => {},
  };
  const opaque = new BitmapStore(2, 2, false, 0x00ff00);
  const faint = new BitmapStore(2, 2, true, 0x8000ff00);
  store.copies.add(copy);
  store.drawnOnGpu(copy);

  // A draw then a scroll a frame, as a trail does: nothing comes back.
  for (let frame = 0; frame < 3; frame++) {
    store.drawnOnGpu(copy);
    scroll(store, 0, -1);
  }

  scroll(store, 9, 0);
  scroll(store, 0, 0);
  // A scroll by nothing keeps the copy current: else the next move on it, finding its
  // texture behind, would read the store back and leave the CPU's pixels behind the GPU's.
  assert.equal(copy.version, store.version);
  store.fillRect({ x: -1, y: 1, width: 3, height: 9 }, 0x80ff0000);
  store.copyPixels(store, { x: 0, y: 0, width: 2, height: 2 }, 1, 0, false);
  store.copyPixels(opaque, { x: 0, y: 0, width: 2, height: 2 }, 3, 3, true);
  assert.deepEqual(done, [
    "copy self 0,1 4x3 to 0,0",
    "copy self 0,1 4x3 to 0,0",
    "copy self 0,1 4x3 to 0,0",
    "fill 0,1 2x3 80800000",
    "copy self 0,0 2x2 to 1,0",
    "copy other 0,0 1x1 to 3,3",
  ]);
  assert.deepEqual([reads, store.newerOnGpu, copy.version], [0, true, store.version]);

  // Moved down and left in place, Flash's order smears: the pixels come back, once.
  store.copyPixels(store, { x: 1, y: 0, width: 2, height: 2 }, 0, 1, false);
  assert.deepEqual([reads, store.newerOnGpu, done.length], [1, false, 6]);

  // Merged over a transparent store, the arithmetic is Flash's, on the CPU.
  store.drawnOnGpu(copy);
  store.copyPixels(faint, { x: 0, y: 0, width: 2, height: 2 }, 0, 0, true);
  assert.deepEqual([reads, store.newerOnGpu, done.length], [2, false, 6]);
  assert.equal(store.getPixel32(3, 3).toString(16), "ff0000ff");
});

test("a store of one colour makes its array only when it needs individual pixels", () => {
  for (const [transparent, fill, pixel] of [
    [true, 0x80402010, 0x80201008],
    [true, 0, 0],
    [true, 0x00ffffff, 0],
    [false, 0x12336699, 0xff336699],
    [false, 0, 0xff000000],
  ] as const) {
    const label = `${transparent} ${fill.toString(16)}`;
    const fresh = () => new BitmapStore(3, 2, transparent, fill);
    const all = (p: number) => new Uint32Array(6).fill(p);

    // Read: the colour, premultiplied as made, opaque in an opaque store.
    let store = fresh();
    assert.equal(store.solidPixel, pixel, label);
    const value = transparent ? unmultiply(pixel) : pixel;
    assert.equal(store.getPixel32(2, 1), value, label);
    assert.equal(store.getPixel(0, 0), value & 0xffffff, label);
    assert.equal(store.solidPixel, pixel, label);
    assert.equal(store.lastRead, store.version, label);
    assert.deepEqual(store.pixels, all(pixel), label);
    assert.equal(store.solidPixel, null, label);

    // Written.
    store = fresh();
    store.setPixel32(1, 1, 0xff010203);
    const written = all(pixel);
    written[4] = 0xff010203;
    assert.deepEqual([store.solidPixel, store.pixels], [null, written], label);

    // Cloned, the copy is of the colour too, and neither makes pixels.
    store = fresh();
    const twin = store.clone();
    assert.deepEqual([store.solidPixel, twin.solidPixel], [pixel, pixel], label);
    assert.deepEqual(twin.pixels, all(pixel), label);
    assert.equal(store.solidPixel, pixel, label);
    store.setPixel32(0, 0, 0xff00ff00);
    assert.deepEqual(twin.pixels, all(pixel), "a clone of its own");
    const copied = store.clone();
    assert.deepEqual(copied.pixels, store.pixels, label);
    copied.setPixel32(0, 0, 0xff0000ff);
    assert.equal(store.getPixel32(0, 0), 0xff00ff00, "a copy's pixels of their own");

    // Copied from and into.
    store = fresh();
    const other = new BitmapStore(3, 2, true, 0xff808080);
    other.copyPixels(store, { x: 0, y: 0, width: 2, height: 2 }, 1, 0, false);
    const expected = all(0xff808080);
    for (const p of [1, 2, 4, 5]) {
      expected[p] = pixel;
    }

    assert.deepEqual(other.pixels, expected, label);
    store = fresh();
    store.copyPixels(
      randomStore(lcg(3), 2, 2, true),
      { x: 0, y: 0, width: 2, height: 2 },
      0,
      0,
      false,
    );
    assert.equal(store.solidPixel, null, label);
    assert.equal(store.pixels[2], pixel, "the pixels the copy left");

    // Disposed: no pixels at all.
    store = fresh();
    store.dispose();
    assert.deepEqual([store.solidPixel, store.pixels.length], [null, 0], label);

    // Drawn into on the GPU and read back: the GPU's pixels, never the colour's.
    store = fresh();
    const gpu = Uint32Array.of(1, 2, 3, 4, 5, 0xff000006);
    const copy = {
      version: -1,
      read: () => gpu.slice(),
      copy: () => false,
      fill: () => false,
      destroy: () => {},
    };
    store.copies.add(copy);
    store.drawnOnGpu(copy);
    // Its pixels unmade still, but no longer one colour to a renderer that has no texture of it.
    assert.equal(store.solidPixel, null, "the GPU's drawing, not the fill");
    const clone = store.clone();
    assert.deepEqual([clone.solidPixel, clone.pixels], [null, gpu], label);
    assert.deepEqual([store.solidPixel, store.pixels], [null, gpu], label);
  }
});

test("clones share private pixels only until a write or the first public view", () => {
  const box = { x: 0, y: 0, width: 3, height: 2 };
  const words = [1, 2, 3, 4, 5, 6].map((n) => 0xff000000 + n);
  // A public getter would itself detach the clone.
  const backing = (b: BitmapStore) => Reflect.get(b, "cpu") as Uint32Array;
  for (const original of [false, true]) {
    for (const view of ["readable", "texels", "pixels"] as const) {
      const first = new BitmapStore(3, 2, true, 0);
      first.setVector(box, words);
      const second = first.clone();
      const last = second.clone();
      const a = original ? first : second;
      const b = original ? second : first;
      const initial = backing(first);
      assert.equal(a.getPixel32(1, 0), words[1]);
      assert.deepEqual(b.getVector(box), words);
      assert.equal(backing(second), initial);
      assert.equal(backing(last), initial);

      const held = a[view].subarray(1, 3);
      assert.notEqual(backing(a), initial);
      const next = a.clone();
      a.setPixel32(1, 0, 0xff654321);
      assert.equal(held[0], 0xff654321);
      a.fillRect(box, 0xffabcdef);
      assert.deepEqual(held, Uint32Array.of(0xffabcdef, 0xffabcdef));
      held[1] = 0xff002244;
      assert.deepEqual(next.getVector(box), words);

      b.setPixel32(0, 0, 0xff223344);
      assert.notEqual(backing(b), initial);
      assert.equal(backing(last), initial);
      assert.deepEqual(last.getVector(box), words);
      last.dispose();
      assert.equal(b.getPixel32(0, 0), 0xff223344);
      assert.equal(a.getPixel32(2, 0), 0xff002244);
    }
  }
});

test("a write to a clone retains neither another clone's pixels nor an input view", () => {
  const box = { x: 0, y: 0, width: 2, height: 2 };
  const first = new BitmapStore(2, 2, false, 0);
  first.setWords(box, Uint8Array.of(255, 1, 2, 3, 255, 4, 5, 6), 0, 2, false);
  const a = first.clone();
  const b = a.clone();
  first.fillRect(box, 0xff765432);
  a.setWords(box, Uint8Array.of(255, 9, 8, 7), 0, 1, false);
  const c = b.clone();
  b.setVector(box, [0xff040506, 0xff112233]);
  assert.equal(first.solidPixel, 0xff765432);
  assert.equal(a.getPixel32(0, 0), 0xff090807);
  assert.equal(b.getPixel32(0, 0), 0xff040506);
  assert.deepEqual(c.getVector(box), [0xff010203, 0xff040506, 0xff000000, 0xff000000]);

  const library = Uint32Array.of(0xff010203, 0xff040506, 0xff000000, 0xff000000);
  for (const assigned of [false, true]) {
    const source = new BitmapStore(2, 2, false, 0, assigned ? undefined : library);
    if (assigned) {
      source.pixels = library;
    }

    const clone = source.clone();
    const previous = library[0];
    library[0] = 0xff123456;
    assert.equal(clone.getPixel32(0, 0), previous);
    library[0] = previous;
    assert.equal(source.readable, library);
  }
});

test("a clone made from an input getter takes a snapshot between writes", () => {
  const store = new BitmapStore(3, 1, false, 0);
  const box = { x: 0, y: 0, width: 3, height: 1 };
  const snapshots: BitmapStore[] = [];
  store.setVector(box, {
    length: 3,
    0: 0xff102030,
    get 1() {
      snapshots.push(store.clone());
      store.fillRect(box, 0xffabcdef);
      return 0xff112233;
    },
    2: 0xff445566,
  });
  assert.deepEqual(snapshots[0].getVector(box), [0xff102030, 0xff000000, 0xff000000]);
  assert.deepEqual(store.getVector(box), [0xffabcdef, 0xff112233, 0xff445566]);

  assert.throws(
    () =>
      store.setVector(box, {
        length: 1,
        get 0(): number {
          throw Error("value");
        },
      }),
    /value/,
  );
  store.fillRect(box, 0xff444444);
  assert.equal(store.solidPixel, 0xff444444);
});

test("a GPU fill detaches from a clone before it publishes a view", () => {
  const box = { x: 0, y: 0, width: 3, height: 2 };
  for (const key of ["readable", "texels"] as const) {
    const source = new BitmapStore(3, 2, true, 0xff112233);
    source.setPixel32(1, 0, 0xff445566);
    const clone = source.clone();
    const copy = {
      version: -1,
      read: () => assert.fail("read back a full GPU fill"),
      copy: () => false,
      fill: () => true,
      destroy: () => {},
    };
    source.drawnOnGpu(copy);
    source.fillRect(box, 0xff123456);
    const view = source[key].subarray(0, 2);
    assert.deepEqual(view, Uint32Array.of(0xff123456, 0xff123456));
    source.fillRect(box, 0xffabcdef);
    assert.deepEqual(view, Uint32Array.of(0xffabcdef, 0xffabcdef));
    assert.equal(clone.getPixel32(1, 0), 0xff445566);
  }
});

test("only private buffers can be reused after disposal, always fully overwritten", () => {
  const size = 257;
  const backing = (b: BitmapStore) => Reflect.get(b, "cpu") as Uint32Array;
  const create = (color = 0) => {
    const b = new BitmapStore(size, size, true, color);
    b.setPixel32(2, 0, 0xffccbbaa);
    return b;
  };

  const a = create(0xff001122);
  const bytes = backing(a);
  a.dispose();
  const b = create();
  assert.equal(backing(b), bytes);
  assert.equal(b.getPixel32(0, 0), 0);
  assert.equal(b.getPixel32(256, 256), 0);
  b.dispose();
  const c = create(0xff654321);
  assert.equal(backing(c), bytes);
  assert.equal(c.getPixel32(256, 256), 0xff654321);
  const clone = c.clone();
  c.dispose();
  const d = create(0xff123456);
  assert.notEqual(backing(d), bytes);
  assert.equal(clone.getPixel32(256, 256), 0xff654321);

  for (const key of ["readable", "pixels", "texels"] as const) {
    const store = create(0xff123456);
    const held = store[key].subarray(53, 59);
    store.dispose();
    const next = create(0xffabcdef);
    assert.notEqual(backing(next).buffer, held.buffer);
    held.fill(0xff0000ff);
    assert.equal(next.getPixel32(53, 0), 0xffabcdef);
    next.dispose();
  }

  const outside = new Uint32Array(size * size);
  const store = create();
  store.pixels = outside;
  store.dispose();
  const next = create(0xff123456);
  assert.notEqual(backing(next), outside);
  assert.equal(outside[2], 0);
  const tooLarge = new BitmapStore(513, 512, true, 0);
  tooLarge.setPixel32(0, 0, 1);
  const large = backing(tooLarge);
  tooLarge.dispose();
  const other = new BitmapStore(513, 512, true, 0);
  other.setPixel32(0, 0, 0xff888888);
  assert.notEqual(backing(other), large);
});

test("dispose drops the opaque view even when a Bitmap still holds the store", () => {
  const b = new BitmapStore(2, 1, false, 0);
  b.pixels[0] = 0x40102030;
  b.holdsAlpha = true;
  const view = b.drawable;
  assert.equal(view[0], 0xff102030);
  assert.equal(Reflect.get(b, "opaqueCopy"), view);

  b.dispose();
  assert.equal(Reflect.get(b, "opaqueCopy"), null);
  assert.equal(view[0], 0xff102030);
});

test("disposal midway through setVector cannot recycle the array that write is using", () => {
  const b = new BitmapStore(3, 1, false, 0);
  const other = new BitmapStore(3, 1, false, 0);
  const area = { x: 0, y: 0, width: 3, height: 1 };
  b.setVector(area, {
    length: 3,
    0: 0xff101010,
    get 1() {
      b.dispose();
      other.setPixel32(1, 0, 0xff202020);
      return 0xff303030;
    },
    2: 0xff404040,
  });
  assert.deepEqual(other.getVector(area), [0xff000000, 0xff202020, 0xff000000]);
});

test("full fills reuse private pixels and update every view once the array is exposed", () => {
  const full = { x: 0, y: 0, width: 23, height: 17 };
  const partial = { x: 2, y: 1, width: 4, height: 4 };
  for (const transparent of [true, false]) {
    for (const key of ["readable", "pixels", "texels"] as const) {
      const store = new BitmapStore(23, 17, transparent, 0xffabbccd);
      for (const color of [0, 0x7f102030, 0xff0000ff, 0]) {
        store.setPixel(1, 0, 0x123456);
        store.setPixel32(2, 0, 0x80ffaaff);
        store.fillRect(partial, 0xffff0099);
        store.getPixel32(1, 0);
        store.fillRect(full, color);
        const pixel = store.premultiplied(color);
        assert.equal(store.solidPixel, pixel);
        assert.equal(store.getPixel32(2, 0), store.unmultiplied(pixel));
        store.setPixel32(1, 0, 0xff123456);
        assert.equal(store.getPixel32(2, 2), store.unmultiplied(pixel));
      }

      const view = store[key].subarray(1, 9);
      assert.equal(view[0], 0xff123456);
      store.fillRect(full, 0x80ff0000);
      assert.ok(view.every((p) => p === store.premultiplied(0x80ff0000)));
      const replacement = new Uint32Array(23 * 17);
      store.pixels = replacement;
      store.fillRect(full, 0xff123456);
      assert.ok(replacement.every((p) => p === 0xff123456));
    }
  }
});

test("a full fill detaches without restoring or overwriting shared pixels", () => {
  const full = { x: 0, y: 0, width: 3, height: 2 };
  for (const uploaded of [true, false]) {
    const original = new Uint32Array(6).fill(0xffabcdef);
    const store = new BitmapStore(3, 2, true, 0, original, () => assert.fail("restored"));
    assert.equal(store.readable, original);
    if (uploaded) {
      store.uploaded();
    }

    store.fillRect(full, 0xff101010);
    assert.equal(store.solidPixel, 0xff101010);
    assert.equal(store.releasedPixels, false);
    store.setPixel32(2, 1, 0xff111111);
    assert.deepEqual(store.pixels, new Uint32Array(6).fill(0xff101010).fill(0xff111111, 5));
    assert.deepEqual(original, new Uint32Array(6).fill(0xffabcdef));
  }
});

test("a deferred fill over private pixels yields to a newer GPU fill", () => {
  const full = { x: 0, y: 0, width: 3, height: 2 };
  const shared = new Uint32Array(6).fill(0xffabcdef);
  for (const pixels of [undefined, shared]) {
    const store = new BitmapStore(3, 2, true, 0, pixels);
    if (!pixels) {
      store.setPixel32(0, 0, 0xff888888);
      store.fillRect(full, 0xff999999);
      assert.equal(store.solidPixel, 0xff999999);
    }

    const copy = {
      version: -1,
      read: () => assert.fail("read back a full GPU fill"),
      copy: () => false,
      fill: () => true,
      destroy: () => {},
    };
    store.copies.add(copy);
    store.drawnOnGpu(copy);
    store.fillRect(full, 0xff123456);
    assert.equal(store.getPixel32(0, 0), 0xff123456);
    const view = store.lostOnGpu(copy);
    assert.deepEqual(view, new Uint32Array(6).fill(0xff123456));
    store.fillRect(full, 0xff333333);
    assert.deepEqual(view, new Uint32Array(6).fill(0xff333333));
    assert.deepEqual(shared, new Uint32Array(6).fill(0xffabcdef));
  }
});

test("full fills stay lazy across pixel reads and update an array already given out", () => {
  const full = { x: -1, y: -2, width: 4, height: 5 };
  for (const transparent of [true, false]) {
    const store = new BitmapStore(3, 2, transparent, 0xff123456);
    const partial = { x: 1, y: 1, width: 2, height: 1 };
    for (const color of [0, 0x80402010, 0x00ffffff, 0xff336699]) {
      const before = store.version;
      store.fillRect(full, color);
      const pixel = store.premultiplied(color);
      assert.equal(store.version, before + 1);
      assert.equal(store.getPixel32(2, 1), store.unmultiplied(pixel));
      assert.equal(store.getPixel32(3, 1), 0);
      assert.equal(store.lastRead, store.version);
      assert.equal(store.solidPixel, pixel);
      assert.equal(store.clone().solidPixel, pixel);
    }

    store.fillRect(partial, 0xffabcdef);
    const pixels = store.readable;
    assert.deepEqual(pixels, new Uint32Array(6).fill(0xff336699).fill(0xffabcdef, 4));
    store.fillRect(full, 0x80336699);
    assert.equal(store.solidPixel, null);
    assert.equal(store.readable, pixels);
    assert.deepEqual(pixels, new Uint32Array(6).fill(store.premultiplied(0x80336699)));
  }
});

test("a large store made of one colour makes its pixels as it is made", () => {
  const store = new BitmapStore(4097, 4096, true, 0x80ffffff);
  assert.equal(store.solidPixel, null);
  assert.equal(store.pixels[4097 * 4096 - 1], 0x80808080);
  assert.equal(new BitmapStore(4096, 4096, true, 0).solidPixel, 0);
});

test("fillRect keeps row padding and clips narrow and wide rectangles alike", () => {
  const store = new BitmapStore(71, 5, true, 0);
  const pixels = store.pixels;
  const expected = pixels.slice();
  for (const w of [1, 15, 16, 63, 64, 65, 71]) {
    for (const x of [-2, 0, 3]) {
      const color = (0x80801234 + 883 * w + x) >>> 0;
      store.fillRect({ x, y: 1, width: w, height: 6 }, color);
      for (let y = 1; y < store.height; y++) {
        const row = y * store.width;
        expected.fill(premultiply(color), row + Math.max(0, x), row + Math.min(store.width, x + w));
      }

      assert.deepEqual(pixels, expected);
    }
  }
});

test("fillRect sets each pixel of its rect, clipped, as a pixel at a time does", () => {
  const next = generator(17);
  for (let k = 0; k < 300; k++) {
    const store = shuffledStore(next, false);
    const { width, height } = store;
    const expected = store.pixels.slice();
    const rect = {
      x: (next() % (width + 4)) - 2,
      y: (next() % (height + 4)) - 2,
      width: k % 3 === 0 ? width + 4 : next() % (width + 3),
      height: next() % (height + 3),
    };
    const argb = next();
    for (let y = Math.max(0, rect.y); y < Math.min(height, rect.y + rect.height); y++) {
      for (let x = Math.max(0, rect.x); x < Math.min(width, rect.x + rect.width); x++) {
        expected[y * width + x] = store.premultiplied(argb);
      }
    }

    store.fillRect(rect, argb);
    assert.deepEqual(store.pixels, expected, `${width}x${height}`);
  }
});

test("setPixel keeps each pixel's alpha and sets its colour, and setPixel32 sets both, as premultiplying does", () => {
  const next = generator(19);
  for (let k = 0; k < 300; k++) {
    const store = shuffledStore(next, false);
    const { width, height } = store;
    const expected = store.pixels.slice();
    for (let n = 0; n < 40; n++) {
      const x = (next() % (width + 2)) - 1;
      const y = (next() % (height + 2)) - 1;
      const rgb = next();
      if (x >= 0 && y >= 0 && x < width && y < height) {
        const alpha = unmultiply(expected[y * width + x]) & 0xff000000;
        expected[y * width + x] = store.premultiplied((alpha | (rgb & 0xffffff)) >>> 0);
      }

      store.setPixel(x, y, rgb);
      if (n % 4 === 0 && x >= 0 && y >= 0 && x < width && y < height) {
        expected[y * width + x] = store.premultiplied(rgb);
        store.setPixel32(x, y, rgb);
      }
    }

    assert.deepEqual(store.pixels, expected, `${width}x${height}`);
  }
});
