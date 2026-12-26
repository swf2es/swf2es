// BitmapData.copyPixels as a game that draws its sprites into one bitmap
// calls it: tiles of a 512 by 512 sheet copied to scattered places of a
// 1,024 by 768 bitmap, a call at a time, in node. Times a call by the tile's
// size, by how much of the source is clear, solid or between, and by what
// the call does with it. With two built checkouts it times them
// interleaved, the order flipped each run, and says whether their pixels
// are equal, for a change that must copy as before, faster.
//
//   node tests/bench/copy-pixels.ts [<checkout A> <checkout B>] [runs, 7]
//     [--sizes 8,16,32,64,128,256] [--ms 5] [mode...] [kind...]
//
// Modes: merge (mergeAlpha into a transparent bitmap), into-opaque (into an
// opaque one), mask (mergeAlpha through an alpha bitmap), own-mask (through
// the source's own alpha), mask-replace (an alpha bitmap without
// mergeAlpha), replace (neither, which moves the pixels as they are), few
// (merge into a bitmap made anew every 8 calls), sources (merge from 256
// bitmaps of one tile each), changed (merge, a pixel of the sheet set
// before each call) and frame (a game's frame: the bitmap filled, 200 tiles
// merged and the bitmap read once, as a texture takes it; its times are a
// tile's share). Kinds: every (every alpha in turn, as BitmapOps.as), sprite
// (a solid disc with a soft edge on nothing), solid, clear and half (alpha
// 128). Without modes, all of them; without kinds, every and sprite, and for
// merge alone the other three too. --ms is how long a run times each case.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { setTimeout as turn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

type Bitmaps = typeof import("../../packages/player/dist/bitmap/bitmap.js");
type Kernels = typeof import("../../packages/player/dist/bitmap/kernel.js");
type Store = InstanceType<Bitmaps["BitmapStore"]>;

const MODES = [
  "merge",
  "into-opaque",
  "mask",
  "own-mask",
  "mask-replace",
  "replace",
  "few",
  "sources",
  "changed",
  "frame",
] as const;
const KINDS = ["every", "sprite", "solid", "clear", "half"] as const;
type Mode = (typeof MODES)[number];
type Kind = (typeof KINDS)[number];

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(name);
  return at < 0 ? fallback : args.splice(at, 2)[1];
};
const sizes = option("--sizes", "8,16,32,64,128,256").split(",").map(Number);
const budget = Number(option("--ms", "5"));
assert.ok(budget > 0 && sizes.every((n) => Number.isInteger(n) && n > 0 && n <= 256));
const modes = MODES.filter((mode) => args.includes(mode));
const kinds = KINDS.filter((kind) => args.includes(kind));
const rest = args.filter((a) => !([...MODES, ...KINDS] as readonly string[]).includes(a));
const numbers = rest.filter((a) => /^\d+$/.test(a));
const dirs = rest.filter((a) => !/^\d+$/.test(a));
assert.ok(dirs.length === 0 || dirs.length === 2, "pass both checkout paths or neither");
const runs = Number(numbers[0] ?? 7);

const checkouts = dirs.length > 0 ? dirs : [new URL("../..", import.meta.url).pathname];
const load = <T>(name: string): Promise<T[]> =>
  Promise.all(
    checkouts.map((dir) => import(`${resolve(dir)}/packages/player/dist/bitmap/${name}.js`)),
  );
const builds = await load<Bitmaps>("bitmap");
const kernels = await load<Kernels>("kernel");

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const SHEET = 512;
const WIDTH = 1024;
const HEIGHT = 768;
/**
 * What each case copies untimed, in pixels and 64 a call, in the frame
 * before the timed one: past where a store's pixels move into the module.
 */
const WARM = 1 << 22;
/** Times as many where they are moved as they are, which count for less. */
const WARM_MOVES = 8;
/** Tiles a frame of `frame` merges. */
const SPRITES = 200;

/** A sheet of `size` tiles, `kind` in each, as straight ARGB. */
function art(kind: Kind, size: number, salt: number): Uint32Array {
  const pixels = new Uint32Array(SHEET * SHEET);
  for (let i = 0; i < pixels.length; i++) {
    const x = (i % SHEET) % size;
    const y = Math.floor(i / SHEET) % size;
    let alpha = 128;
    switch (kind) {
      case "every":
        alpha = ((i + salt) * 7) & 0xff;
        break;
      case "sprite": {
        const from = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2);
        alpha = Math.round(255 * Math.max(0, Math.min(1, size * 0.42 - from)));
        break;
      }
      case "solid":
        alpha = 255;
        break;
      case "clear":
        alpha = 0;
        break;
    }

    pixels[i] = ((alpha << 24) | (Math.imul(i + salt, 2654435761) & 0xffffff)) >>> 0;
  }

  return pixels;
}

interface Case {
  mode: Mode;
  kind: Kind;
  size: number;
}

/** What `mode` does with a tile, and a hash of all it wrote. */
interface Setup {
  /** `n` calls. */
  run(n: number): void;
  hash(): number;
}

function setup(b: Bitmaps, { mode, kind, size }: Case): Setup {
  const store = (width: number, height: number, transparent: boolean, argb: Uint32Array): Store => {
    const s = new b.BitmapStore(width, height, transparent, 0);
    s.pixels.set(argb.map((v) => b.premultiply(transparent ? v : v | 0xff000000)));
    return s;
  };

  const straight = art(kind, size, 13);
  const sheet = store(SHEET, SHEET, true, straight);
  const mask =
    mode === "own-mask"
      ? sheet
      : mode === "mask" || mode === "mask-replace"
        ? store(SHEET, SHEET, true, art("every", size, 17))
        : null;
  const opaque = mode === "into-opaque";
  let into = store(WIDTH, HEIGHT, !opaque, new Uint32Array(WIDTH * HEIGHT).fill(0x80405060));
  const merges = mode !== "replace" && mode !== "mask-replace" && !opaque;
  const across = Math.floor(SHEET / size);
  const places = Array.from({ length: 1021 }, (_, i) => {
    const tile = Math.imul(i, 7) % (across * across);
    return {
      rect: {
        x: (tile % across) * size,
        y: Math.floor(tile / across) * size,
        width: size,
        height: size,
      },
      x: Math.imul(i, 7919) % (WIDTH - size),
      y: Math.imul(i, 104729) % (HEIGHT - size),
    };
  });
  const whole = { x: 0, y: 0, width: size, height: size };
  const sources =
    mode === "sources" || mode === "own-mask"
      ? places.slice(0, 256).map(({ rect }) => {
          const s = new b.BitmapStore(size, size, true, 0);
          s.copyPixels(sheet, rect, 0, 0, false);
          return s;
        })
      : [];

  let k = 0;
  let sum = 0;
  return {
    run(n) {
      for (let i = 0; i < n; i++) {
        const { rect, x, y } = places[k % places.length];
        switch (mode) {
          case "own-mask":
          case "sources": {
            const s = sources[k % sources.length];
            into.copyPixels(s, whole, x, y, true, mode === "own-mask" ? s : null, 0, 0);
            break;
          }
          case "few":
            if (k % 8 === 0) {
              into = new b.BitmapStore(256, 256, true, 0);
            }

            into.copyPixels(sheet, rect, x % (257 - size), y % (257 - size), true);
            break;
          case "changed":
            sheet.setPixel32(k % SHEET, 0, k);
            into.copyPixels(sheet, rect, x, y, true);
            break;
          case "frame":
            if (k % SPRITES === 0) {
              sum = (sum + into.readable[k % 1000]) >>> 0;
              into.fillRect({ x: 0, y: 0, width: WIDTH, height: HEIGHT }, 0xff102030);
            }

            into.copyPixels(sheet, rect, x, y, true);
            break;
          default:
            into.copyPixels(sheet, rect, x, y, merges, mask, rect.x, rect.y);
        }

        k++;
      }
    },
    hash() {
      let hash = sum;
      for (const p of into.readable) {
        hash = (Math.imul(hash, 31) + p) >>> 0;
      }

      return hash;
    },
  };
}

const cases = (modes.length > 0 ? modes : MODES).flatMap((mode) =>
  (kinds.length > 0
    ? kinds
    : mode === "merge"
      ? KINDS
      : (["every", "sprite"] as const).filter((kind) => kind === "every" || mode !== "replace")
  ).flatMap((kind) => sizes.map((size): Case => ({ mode, kind, size }))),
);

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
const show = (ns: number) => ns.toFixed(ns < 100 ? 1 : 0);

console.log(
  `copyPixels, ns a call, median of ${runs} [least-most]${builds.length > 1 ? ", A against B" : ""}, then ns a pixel`,
);
let differ = 0;
for (const c of cases) {
  // What the case before made is let go of, as a page's between its frames: not in the task
  // that made it, which holds on to what a WeakRef is made of.
  await turn(1);
  gc();
  await turn(1);
  // Each build does the same calls in the same order, so that their pixels must be equal.
  const setups = builds.map((b) => setup(b, c));
  const warm = c.mode === "replace" ? WARM * WARM_MOVES : WARM;
  for (const s of setups) {
    s.run(Math.ceil(warm / (c.size * c.size + 64)));
  }

  for (const { drawKernelFrame } of kernels) {
    drawKernelFrame();
  }

  let calls = 50;
  for (;;) {
    const started = performance.now();
    for (const s of setups) {
      s.run(calls);
    }

    const took = (performance.now() - started) / setups.length;
    if (took > budget) {
      calls = Math.max(8, Math.round((calls * budget) / took));
      break;
    }

    calls *= 2;
  }

  const times = setups.map((): number[] => []);
  for (let run = 0; run < runs; run++) {
    const order = setups.length === 1 ? [0] : run % 2 === 0 ? [0, 1] : [1, 0];
    for (const i of order) {
      const started = performance.now();
      setups[i].run(calls);
      times[i].push(((performance.now() - started) * 1e6) / calls);
    }
  }

  const [a, b] = times.map(median);
  const range = (t: number[]) => `[${show(Math.min(...t))}-${show(Math.max(...t))}]`;
  const hashes = setups.map((s) => s.hash());
  const same = hashes.every((h) => h === hashes[0]);
  differ += Number(!same);
  const name = `${c.mode} ${c.kind} ${c.size}`.padEnd(26);
  const pixels = c.size * c.size;
  const first = `${show(a).padStart(7)} ${range(times[0]).padEnd(15)}`;
  console.log(
    b === undefined
      ? `${name}${first} ${(a / pixels).toFixed(3)}`
      : `${name}${first}${show(b).padStart(7)} ${range(times[1]).padEnd(15)} ${(a / b).toFixed(2)}x  ${(a / pixels).toFixed(3)} ${(b / pixels).toFixed(3)}${same ? "" : "  PIXELS DIFFER"}`,
  );
}

process.exit(differ === 0 ? 0 : 1);
