// A store's texture is uploaded in part where only a part of its pixels
// changed (BitmapStore.changedSince), so a write counted in too small a rect
// would show pixels gone by. Random writes of every kind, by scripts, by
// draws on either side, across lost contexts, idle textures and a second
// view, must leave each texture as the pixels of a store that has none and
// took the same writes. Half of them are copied into so often at some point
// that their pixels move into native memory of their own (copy-targets.ts),
// and back once the copies stop; those of the stores without textures never do.
//
// SWF2ES_FUZZ_STEPS and SWF2ES_FUZZ_SEED run it longer, or from another seed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawBitmap } from "../../../../packages/player/dist/bitmap/composite.js";
import { copyTargetsFrame } from "../../../../packages/player/dist/bitmap/copy-targets.js";
import { applyFilter } from "../../../../packages/player/dist/bitmap/filters.js";
import { drawKept } from "../../../../packages/player/dist/bitmap/kept.js";
import {
  colorTransform,
  copyChannel,
  floodFill,
  merge,
  noise,
  pixelDissolve,
  scroll,
  threshold,
} from "../../../../packages/player/dist/bitmap/ops.js";
import { BitmapOutput } from "../../../../packages/player/dist/bitmap/output.js";
import { alike, bytesOf, HeldTextures, type Rect } from "./held-textures.ts";

const steps = Number(process.env.SWF2ES_FUZZ_STEPS ?? 4000);
const first = Number(process.env.SWF2ES_FUZZ_SEED ?? 1) >>> 0;

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** The store's native memory (its private `placed`), where its pixels lie in one now. */
const placed = (store: BitmapStore): boolean => {
  const { placed: target, cpu } = store as unknown as {
    placed: { pixels: Uint32Array } | null;
    cpu: Uint32Array;
  };
  return target !== null && target.pixels === cpu;
};

test("a store changed in part uploads that part alone", () => {
  const view = new HeldTextures();
  const store = new BitmapStore(300, 200, true, 0x80402010);
  view.shown(store);
  const sent = (change: () => void): number => {
    const before = view.sent;
    change();
    assert.ok(alike(view.shown(store), bytesOf(store)));
    return view.sent - before;
  };

  assert.equal(
    sent(() => store.setPixel32(7, 9, 0xffffffff)),
    1,
  );
  assert.equal(
    sent(() => store.setPixel(299, 199, 0x123456)),
    1,
  );
  // Two of them are sent as what holds both.
  assert.equal(
    sent(() => {
      store.setPixel32(10, 20, 0xff00ff00);
      store.setPixel32(14, 22, 0xff00ff00);
    }),
    15,
  );
  assert.equal(
    sent(() => store.fillRect({ x: 290, y: -5, width: 20, height: 10 }, 0xff112233)),
    50,
  );
  const tile = new BitmapStore(16, 16, true, 0x40ff0000);
  assert.equal(
    sent(() => store.copyPixels(tile, { x: 0, y: 0, width: 16, height: 16 }, -4, 100, true)),
    12 * 16,
  );
  // As a stroke of the CPU's.
  assert.equal(
    sent(() => {
      const output = new BitmapOutput(store, 50, 60);
      output.complete(new Uint32Array(12 * 8).fill(0xff884422), 12, 8);
    }),
    12 * 8,
  );
  // What is not known to be a part is the whole.
  assert.equal(
    sent(() => {
      store.pixels[5] = 0xff000000;
      store.changed();
    }),
    300 * 200,
  );
  // And read back from a draw on the GPU, the texture has all but what changed since.
  view.draw(store, { x: 1, y: 1, width: 20, height: 20 }, 0xff010203);
  assert.equal(
    sent(() => {
      assert.equal(store.getPixel32(2, 2), 0xff010203);
      store.setPixel32(3, 3, 0xffaabbcc);
    }),
    1,
  );
});

test("whatever is written, by whom and when, textures hold the pixels", async () => {
  let seed = first;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const int = (n: number) => Math.floor(rand() * n);
  const pick = <T>(of: readonly T[]): T => of[int(of.length)];
  const color = () => pick([0, 0xff000000, 0xffffffff, (rand() * 2 ** 32) >>> 0]) >>> 0;

  /** A store with textures, and the one with none that takes the same writes. */
  interface Pair {
    held: BitmapStore;
    plain: BitmapStore;
  }
  const make = (): Pair => {
    const [width, height] = pick([
      [48, 40],
      [64, 40],
      [7, 5],
      [1, 9],
      [90, 70],
    ]);
    const transparent = rand() < 0.5;
    if (rand() < 0.3) {
      // A library bitmap, which lets go of its pixels while a texture holds them.
      const pixels = Uint32Array.from({ length: width * height }, (_, i) =>
        transparent ? (i * 0x01010101) >>> 0 : (0xff000000 | (i * 77)) >>> 0,
      );
      const shape = { width, height, transparent, pixels };
      return {
        held: BitmapStore.of(shape, () => pixels),
        plain: BitmapStore.of({ ...shape, pixels: pixels.slice() }),
      };
    }

    const fill = color();
    return {
      held: new BitmapStore(width, height, transparent, fill),
      plain: new BitmapStore(width, height, transparent, fill),
    };
  };
  /** One whose plain store never moves its pixels, whatever is copied into it. */
  const still = (pair: Pair): Pair => {
    Object.assign(pair.plain, { movesPixels: () => false });
    return pair;
  };
  const pairs = Array.from({ length: 6 }, () => still(make()));
  // The copies into native memory, and those straight after a write that threw.
  let copies = 0;
  let kept = 0;
  const views = [new HeldTextures(), new HeldTextures()];

  /** Within the store or partly, now and then past it, small as a rule. */
  const rect = (s: BitmapStore): Rect => {
    const most = rand() < 0.2 ? 1.4 : 0.3;
    return {
      x: int(s.width + 4) - 4,
      y: int(s.height + 4) - 4,
      width: 1 + int(s.width * most),
      height: 1 + int(s.height * most),
    };
  };
  const inside = (s: BitmapStore): Rect => {
    const x = int(s.width);
    const y = int(s.height);
    return { x, y, width: 1 + int(s.width - x), height: 1 + int(s.height - y) };
  };
  const both = (pair: Pair, write: (store: BitmapStore, of: (p: Pair) => BitmapStore) => void) => {
    write(pair.held, (p) => p.held);
    write(pair.plain, (p) => p.plain);
  };

  type Write = (pair: Pair) => void;
  const writes: Record<string, Write> = {
    setPixel(pair) {
      const [x, y, c] = [int(pair.held.width + 1), int(pair.held.height + 1), color()];
      const alpha = rand() < 0.5;
      both(pair, (s) => (alpha ? s.setPixel32(x, y, c) : s.setPixel(x, y, c)));
    },
    fillRect(pair) {
      const whole = rand() < 0.15;
      const { width, height } = pair.held;
      const r = whole ? { x: 0, y: 0, width, height } : rect(pair.held);
      const c = color();
      both(pair, (s) => s.fillRect(r, c));
    },
    copyPixels(pair) {
      const source = rand() < 0.3 ? pair : pick(pairs);
      const mask = rand() < 0.3 ? (rand() < 0.4 ? source : pick(pairs)) : null;
      const s = source.held;
      const r = rand() < 0.4 ? { x: 0, y: 0, width: s.width, height: s.height } : rect(s);
      const { x, y } = rect(pair.held);
      const merges = rand() < 0.5;
      const [ax, ay] = rand() < 0.5 ? [0, 0] : [int(9) - 4, int(9) - 4];
      both(pair, (to, of) =>
        to.copyPixels(of(source), r, x, y, merges, mask ? of(mask) : null, ax, ay),
      );
    },
    setVector(pair) {
      const r = rect(pair.held);
      const values = Array.from({ length: int(r.width * r.height + 9) }, color);
      both(pair, (s) => void s.setVector(r, values));
    },
    // One of its elements runs a script, which shows the store midway, or throws; another copies
    // the store before, as native memory then keeps its pixels, and straight after.
    setGetter(pair) {
      const r = inside(pair.held);
      const count = r.width * r.height;
      const at = int(count);
      const throws = rand() < 0.5;
      const c = color();
      const to = pairs.find((p) => p !== pair && placed(p.held)) ?? pick(pairs);
      const copied = () => {
        const { width, height } = pair.held;
        both(to, (s, of) => s.copyPixels(of(pair), { x: 0, y: 0, width, height }, 0, 0, false));
      };
      copied();
      copied();
      both(pair, (s) => {
        const values = Array.from({ length: count }, () => c);
        Object.defineProperty(values, at, {
          get: () => {
            if (s === pair.held) {
              views[0].shown(s);
            }

            if (throws) {
              throw new Error("mid-write");
            }

            return c;
          },
        });
        try {
          s.setVector(r, values);
        } catch (e) {
          assert.equal((e as Error).message, "mid-write");
        }
      });
      copied();
      kept += Number(throws && to !== pair && placed(to.held));
      assert.ok(alike(bytesOf(to.held), bytesOf(to.plain)), "a copy after a write midway");
    },
    setWords(pair) {
      const r = inside(pair.held);
      const count = rand() < 0.7 ? r.width * r.height : 1 + int(r.width * r.height);
      const bytes = Uint8Array.from({ length: count * 4 + 3 }, () => int(256));
      const [at, little] = [int(4), rand() < 0.5];
      both(pair, (s) => s.setWords(r, bytes, at, count, little));
    },
    scroll(pair) {
      const [x, y] = [int(13) - 6, int(13) - 6];
      both(pair, (s) => scroll(s, x, y));
    },
    colorTransform(pair) {
      const r = rect(pair.held);
      const muls = { rMul: rand() * 2, gMul: 1, bMul: rand(), aMul: rand() < 0.5 ? 1 : rand() };
      const ct = { ...muls, rAdd: int(80) - 40, gAdd: 0, bAdd: 9, aAdd: 0 };
      both(pair, (s) => colorTransform(s, r, ct));
    },
    copyChannel(pair) {
      const source = pick(pairs);
      const r = rect(source.held);
      const { x, y } = rect(pair.held);
      const [from, to] = [pick([1, 2, 4, 8]), pick([1, 2, 4, 8])];
      both(pair, (s, of) => copyChannel(s, of(source), r, x, y, from, to));
    },
    merge(pair) {
      const source = pick(pairs);
      const r = rect(source.held);
      const { x, y } = rect(pair.held);
      both(pair, (s, of) => merge(s, of(source), r, x, y, [128, 90, 256, 200]));
    },
    threshold(pair) {
      const source = pick(pairs);
      const r = rect(source.held);
      const { x, y } = rect(pair.held);
      const [op, value, c, copies] = [pick(["<", ">=", "=="]), color(), color(), rand() < 0.5];
      both(pair, (s, of) => void threshold(s, of(source), r, x, y, op, value, c, 0xff00ff, copies));
    },
    dissolve(pair) {
      const source = pick(pairs);
      const r = rect(source.held);
      const { x, y } = rect(pair.held);
      const [start, count, c] = [int(500), int(300), color()];
      both(pair, (s, of) => void pixelDissolve(s, of(source), r, x, y, start, count, c));
    },
    floodFill(pair) {
      const [x, y, c] = [int(pair.held.width), int(pair.held.height), color()];
      both(pair, (s) => void floodFill(s, x, y, c));
    },
    noise(pair) {
      const start = int(1000);
      both(pair, (s) => noise(s, start, 0, 255, 15, false));
    },
    filter(pair) {
      const source = rand() < 0.4 ? pair : pick(pairs);
      const r = rect(source.held);
      const { x, y } = rect(pair.held);
      const filter = pick([
        { kind: "blur", blurX: 4, blurY: 3, quality: 1 },
        {
          kind: "colorMatrix",
          matrix: [0, 1, 0, 0, 9, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0],
        },
        { kind: "convolution", matrixX: 0, matrixY: 0 },
      ]);
      both(pair, (s, of) => {
        // Only what each reads of a filter.
        const f = filter as unknown as Parameters<typeof applyFilter>[5];
        applyFilter(s, of(source), r, x, y, f);
      });
    },
    draw(pair) {
      const source = rand() < 0.2 ? pair : pick(pairs);
      const [a, b] = rand() < 0.5 ? [1, 0] : [0.4 + rand(), rand() - 0.5];
      const { x: tx, y: ty } = rect(pair.held);
      const m = { a, b, c: -b, d: a, tx: rand() < 0.6 ? tx : tx + rand(), ty };
      const mode = pick(["normal", "normal", "add", "multiply", "erase", "alpha", "invert"]);
      const layer = pick([null, "bitmap", "drawing"] as const);
      const clip = rand() < 0.3 ? rect(pair.held) : null;
      const smooth = rand() < 0.5;
      both(pair, (s, of) => drawBitmap(s, of(source), m, null, mode, clip, smooth, false, layer));
    },
    stamp(pair) {
      const { x, y, width, height } = inside(pair.held);
      const c = pick([0x80402010, 0xff305070, 0]);
      const pixels = new Uint32Array(width * height).fill(c);
      const mode = pick(["add", "screen", "multiply", "overlay", "erase", "over"]);
      both(pair, (s) =>
        mode === "over"
          ? new BitmapOutput(s, x, y).complete(pixels, width, height)
          : drawKept(s, pixels, x, y, width, height, null, mode),
      );
    },
    // What takes the array, or gives another, writes it anywhere, though told of a part after.
    raw(pair) {
      const at = int(pair.held.width * pair.held.height);
      const [bare, given] = [rand() < 0.5, rand() < 0.3];
      both(pair, (s) => {
        if (given) {
          s.pixels = s.readable.slice().fill(0xff102030, at);
        } else {
          s.pixels[at] = 0xff336699;
        }

        if (bare) {
          s.changed();
        } else {
          s.setPixel32(0, 0, 0xff112233);
        }
      });
    },
    gpu(pair) {
      const { held, plain } = pair;
      if (held.holdsAlpha) {
        return;
      }

      const r = inside(held);
      const c = held.transparent ? pick([0, 0x80402010, 0xff998877]) : 0xff557799;
      const view = pick(views);
      if (rand() < 0.05) {
        // Lost, and the pixels as they were: the next change shows them.
        void held.readable;
        view.draw(held, r, c);
        view.unreadable = true;
        void held.readable;
        view.unreadable = false;
        both(pair, (s) => s.setPixel32(0, 0, c));
        return;
      }

      view.draw(held, r, c);
      const { pixels } = plain;
      for (let y = r.y; y < r.y + r.height; y++) {
        pixels.fill(c, y * plain.width + r.x, y * plain.width + r.x + r.width);
      }

      plain.changed();
    },
    clone(pair) {
      const at = pairs.indexOf(pair);
      const next = still({ held: pair.held.clone(), plain: pair.plain.clone() });
      pairs[(at + 1) % pairs.length] = next;
    },
    dispose(pair) {
      both(pair, (s) => s.dispose());
      pairs[pairs.indexOf(pair)] = still(make());
    },
    // Copied into so much in one frame that its pixels move in the next, by copies that change none.
    place(pair) {
      const { width, height } = pair.held;
      const nothing = new BitmapStore(width, height, true, 0);
      const whole = { x: 0, y: 0, width, height };
      const count = Math.ceil((1.1 * 2 ** 20) / (width * height + 64));
      for (let i = 0; i <= count && !placed(pair.held); i++) {
        if (i === count) {
          copyTargetsFrame();
        }

        both(pair, (s) => s.copyPixels(nothing, whole, 0, 0, true));
      }
    },
    // Frames without a copy, after which pixels that moved are back.
    idle() {
      if (rand() < 0.7) {
        return;
      }

      for (let i = 0; i < 130; i++) {
        copyTargetsFrame();
      }

      assert.ok(pairs.every(({ held }) => !placed(held)));
    },
  };
  const names = Object.keys(writes);
  const often = [
    "setPixel",
    "fillRect",
    "copyPixels",
    "copyPixels",
    "draw",
    "gpu",
    "stamp",
    "place",
  ];

  const log: string[] = [];
  for (let step = 0; step < steps; step++) {
    if (step % 250 === 249) {
      // Memories let go of count against how many there may be until they are collected.
      gc();
      await turn();
    }

    const pair = pick(pairs);
    const name = rand() < 0.4 ? pick(often) : pick(names);
    copies += Number(name === "copyPixels" && placed(pair.held));
    log.push(name);
    const again = () => `SWF2ES_FUZZ_SEED=${first} SWF2ES_FUZZ_STEPS=${step + 1}: ${log.slice(-9)}`;
    try {
      writes[name](pair);
      // Several changes between frames as a rule, and a view that shows a store only now and then.
      for (const [i, view] of views.entries()) {
        if (rand() < (i ? 0.1 : 0.5)) {
          const { held, plain } = pick(pairs);
          assert.ok(alike(view.shown(held), bytesOf(plain)), `view ${i} shows other pixels`);
        }

        if (rand() < 0.2) {
          view.named(pick(pairs).held);
        }

        if (rand() < 0.3) {
          view.frames(rand() < 0.03 ? 200 : 1);
        }
      }
    } catch (cause) {
      throw new Error(again(), { cause });
    }

    if (rand() < 0.01) {
      // What only the GPU held goes with a context: read first, as a player asked to would.
      for (const { held } of pairs) {
        void held.readable;
      }

      pick(views).lose();
    }
  }

  assert.ok(copies > steps / 200, `${copies} copies into stores whose pixels had moved`);
  assert.ok(kept > steps / 2000, `${kept} of them after a write that threw`);
});
