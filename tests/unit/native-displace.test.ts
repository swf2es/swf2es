// BitmapData.applyFilter's displacement map, by the render module
// (displace.zig), held to the JS the player had (displacement-reference.ts)
// bit for bit: random sources, maps smaller and larger than them or none,
// rects, destinations and points, the source, the map and the destination
// one bitmap or apart; the filter's values as the player's filter objects
// may hold them (components of any bit, scales of any number, NaN and the
// infinities among them, points whole or infinite, any mode, alpha and
// colour) and places past an int, where the JS's shifts wrapped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapKernel } from "@swf2es/native/render";
import { BitmapStore } from "../../packages/player/dist/bitmap/bitmap.js";
import { applyFilter } from "../../packages/player/dist/bitmap/filters.js";
import { type Filter, filterDefaults } from "../../packages/player/dist/display/filters.js";
import { applyDisplacement, displaceReference } from "./player/bitmap/displacement-reference.ts";

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

// More steps, or another seed, as player/playerglobal/flash/display/BitmapData.test.ts takes them.
const STEPS = Number(process.env.SWF2ES_FUZZ_STEPS ?? 10000);
const SEED = Number(process.env.SWF2ES_FUZZ_SEED ?? 40421);

const SCALES = [
  0,
  -0,
  1,
  -1,
  0.5,
  2,
  -2,
  2.75,
  10,
  -33.25,
  127.5,
  255,
  -256,
  1000,
  65535,
  -65535,
  Math.fround(12.3),
  1e10,
  -1e300,
  5e-324,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
];
const MODES = ["wrap", "clamp", "ignore", "color", "other"];
const COMPONENTS = [0, 1, 2, 4, 8, 1, 2, 4, 8, 3, 16, 7];
const POINTS = [
  0,
  0,
  1,
  -1,
  2,
  -3,
  5,
  -7,
  12,
  2 ** 31,
  -(2 ** 31),
  2 ** 32 + 3,
  1e20,
  -1e20,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
];

/** Pixels of every kind a store holds, premultiplied: clear, opaque, half and any alpha. */
function pixelsOf(r: () => number, n: number, transparent: boolean): Uint32Array {
  return Uint32Array.from({ length: n }, () => {
    const pick = Math.floor(r() * 6);
    const a = transparent ? [0, 255, 255, 128, 1, Math.floor(r() * 256)][pick] : 255;
    const c = () => Math.floor((Math.floor(r() * 256) * a) / 255);
    return ((a << 24) | (c() << 16) | (c() << 8) | c()) >>> 0;
  });
}

test("the kernel displaces as the JS reference does, to the bit, whatever the filter", () => {
  const r = random(SEED);
  const pick = <T>(values: readonly T[]) => values[Math.floor(r() * values.length)];
  let written = 0;
  let wrapped = 0;
  for (let k = 0; k < STEPS; k++) {
    const sw = 1 + Math.floor(r() * 24);
    const sh = 1 + Math.floor(r() * 20);
    const transparent = r() < 0.85;
    const pixels = pixelsOf(r, sw * sh, transparent);
    // A map smaller or larger than the source, or the source itself, or the destination, or none.
    const mapKind = pick(["own", "own", "own", "own", "source", "dest", "none"]);
    const mw = 1 + Math.floor(r() * 30);
    const mh = 1 + Math.floor(r() * 26);
    const mapTransparent = r() < 0.8;
    const mapPixels = pixelsOf(r, mw * mh, mapTransparent);
    const f: Filter = {
      ...filterDefaults("displacementMap"),
      componentX: pick(COMPONENTS),
      componentY: pick(COMPONENTS),
      scaleX: r() < 0.3 ? Math.fround((r() - 0.5) * 200) : pick(SCALES),
      scaleY: r() < 0.3 ? Math.fround((r() - 0.5) * 200) : pick(SCALES),
      mode: pick(MODES),
      alpha: pick([0, 1, 0.5, 128 / 255, Math.floor(r() * 256) / 255, -1, 2, Number.NaN]),
      color: pick([0, 0xffffff, Math.floor(r() * 0x1000000), 0x12345678, -5, 3.5, Number.NaN]),
      mapPoint: [pick(POINTS), pick(POINTS)],
    };
    // Rects about the source, now and then far past it, or where 256 times a place passes an int.
    const far = r() < 0.08;
    const past = r() < 0.08;
    const rect = far
      ? {
          x: pick([-0x3ffffffd, 0x3fffffff - 40, -(2 ** 23) - 3]),
          y: -2,
          width: 40,
          height: sh + 4,
        }
      : past
        ? { x: 2 ** 23 - 6, y: 2 ** 23 - 4, width: 16, height: 12 }
        : {
            x: Math.floor(r() * (sw + 10)) - 6,
            y: Math.floor(r() * (sh + 10)) - 6,
            width: Math.floor(r() * (sw + 8)),
            height: Math.floor(r() * (sh + 8)),
          };
    // Now and then a rect reaching as far right as an edge does, which wraps over a long way.
    if (!far && !past && r() < 0.05) {
      rect.width = 0x3fffffff - rect.x;
    }

    // The point usually brings the rect to the destination; where it lies far, it does so too.
    const dx = far || past ? -rect.x + Math.floor(r() * 8) - 4 : Math.floor(r() * 14) - 6;
    const dy = far || past ? -rect.y + Math.floor(r() * 8) - 4 : Math.floor(r() * 14) - 6;
    const dw = 1 + Math.floor(r() * 24);
    const dh = 1 + Math.floor(r() * 20);
    const destTransparent = r() < 0.7;
    const alias = r() < 0.15;
    const ground = Uint32Array.from({ length: dw * dh }, () => (r() * 2 ** 32) >>> 0);
    const run = (by: typeof applyFilter) => {
      const source = new BitmapStore(sw, sh, transparent, 0);
      source.pixels.set(pixels);
      const dest = alias ? source : new BitmapStore(dw, dh, destTransparent, 0);
      if (!alias) {
        dest.pixels.set(ground);
      }

      let map: BitmapStore | null = null;
      if (mapKind === "own") {
        map = new BitmapStore(mw, mh, mapTransparent, 0);
        map.pixels.set(mapPixels);
      } else if (mapKind === "source") {
        map = source;
      } else if (mapKind === "dest") {
        map = dest;
      }

      const drawn = by(dest, source, rect, dx, dy, f, map);
      return { drawn, version: dest.version, pixels: Array.from(dest.pixels) };
    };
    const expected = run(applyDisplacement);
    assert.deepEqual(
      run(applyFilter),
      expected,
      `case ${k}, seed ${SEED}: ${JSON.stringify({ f, rect, dx, dy, mapKind, alias })}`,
    );
    if (!alias && expected.pixels.some((p, i) => p !== ground[i])) {
      written++;
    }

    if (past) {
      wrapped++;
    }
  }

  // Many cases wrote pixels, so the comparisons are of pixels displaced.
  assert.ok(written > STEPS / 3, `${written} cases wrote`);
  assert.ok(wrapped > STEPS / 30, `${wrapped} cases past an int`);
});

test("a displacement of a large bitmap is displaced whole, in tiles, as the reference has it", () => {
  const r = random(9);
  for (const [width, height, f] of [
    [1500, 1300, { mode: "wrap", scaleX: 40, scaleY: -25, mapPoint: [3, -2] }],
    [1400, 1100, { mode: "clamp", scaleX: 255, scaleY: 3, mapPoint: [0, 0] }],
    [1200, 1000, { mode: "color", scaleX: Number.NaN, scaleY: 9, mapPoint: [-7, 11] }],
    [1100, 1100, { mode: "ignore", scaleX: 65535, scaleY: -65535, mapPoint: [0, 5] }],
  ] as const) {
    const source = new BitmapStore(width, height, true, 0);
    source.pixels.set(pixelsOf(r, width * height, true));
    const map = new BitmapStore(width - 100, height + 50, true, 0);
    map.pixels.set(pixelsOf(r, map.width * map.height, true));
    const filter = {
      ...filterDefaults("displacementMap"),
      ...f,
      mapPoint: [f.mapPoint[0], f.mapPoint[1]] as [number, number],
      componentX: 1,
      componentY: 8,
      color: 0x336699,
      alpha: 0.5,
    };
    const rect = { x: 0, y: 0, width, height };
    const dest = new BitmapStore(width, height, true, 0);
    applyFilter(dest, source, rect, 0, 0, filter, map);
    // Windows of it, each the reference's over the window alone.
    for (const [x, y] of [
      [0, 0],
      [width - 64, height - 64],
      [Math.floor(width / 2) - 32, Math.floor(height / 3)],
      [511, 1023 % (height - 64)],
      [width - 64, 0],
    ]) {
      const window = displaceReference(source, rect, { x, y, width: 64, height: 64 }, filter, map);
      for (let row = 0; row < 64; row++) {
        const at = (y + row) * width + x;
        assert.deepEqual(
          Array.from(dest.pixels.subarray(at, at + 64)),
          Array.from(window.subarray(row * 64, row * 64 + 64)),
          `${filter.mode} ${width}x${height}, window at ${x}, ${y}, row ${row}`,
        );
      }
    }
  }
});

test("a displacement over a million pixels every frame keeps its instance", () => {
  const wasm = globalThis.WebAssembly as unknown as {
    Instance: new (module: WebAssembly.Module, imports?: object) => WebAssembly.Instance;
  };
  const Instance = wasm.Instance;
  let instances = 0;
  wasm.Instance = new Proxy(Instance, {
    construct(target, args) {
      instances++;
      return Reflect.construct(target, args);
    },
  });
  try {
    const r = random(3);
    const kernel = new BitmapKernel();
    const source = {
      width: 1024,
      height: 1024,
      transparent: true,
      pixels: pixelsOf(r, 1 << 20, true),
    };
    const map = {
      width: 1024,
      height: 1024,
      transparent: true,
      pixels: pixelsOf(r, 1 << 20, true),
    };
    const area = { x: 0, y: 0, width: 1024, height: 1024 };
    const capacities: number[] = [];
    for (const mode of ["wrap", "clamp", "wrap", "color", "ignore"]) {
      const f = {
        ...filterDefaults("displacementMap"),
        componentX: 1,
        componentY: 2,
        scaleX: 30,
        scaleY: 30,
        mode,
      };
      assert.ok(kernel.displace(source, area, area, f, map));
      capacities.push(kernel.capacity);
    }

    assert.equal(instances, 1);
    assert.ok(capacities[0] > 0 && capacities[0] <= 8 << 20, `${capacities[0]} bytes`);
    assert.ok(capacities.every((c) => c === capacities[0]));
  } finally {
    wasm.Instance = Instance;
  }
});

test("values the player never keeps are refused, and nothing is written", () => {
  const kernel = new BitmapKernel();
  const source = { width: 4, height: 4, transparent: true, pixels: new Uint32Array(16) };
  const area = { x: 0, y: 0, width: 4, height: 4 };
  const f = { ...filterDefaults("displacementMap"), mapPoint: [0, 0] as [number, number] };
  assert.ok(kernel.displace(source, area, area, f, null));
  for (const mapPoint of [
    [0.5, 0],
    [0, Number.NaN],
  ]) {
    assert.equal(kernel.displace(source, area, area, { ...f, mapPoint }, null), null);
  }

  for (const rect of [
    { x: 0, y: 0, width: 0, height: 4 },
    { x: 0.5, y: 0, width: 4, height: 4 },
    { x: -(2 ** 31), y: 0, width: 4, height: 4 },
    { x: 0, y: 0, width: 2 ** 31, height: 4 },
  ]) {
    assert.equal(kernel.displace(source, rect, area, f, null), null, JSON.stringify(rect));
    assert.equal(kernel.displace(source, area, rect, f, null), null, JSON.stringify(rect));
  }

  assert.equal(
    kernel.displace({ ...source, pixels: new Uint32Array(15) }, area, area, f, null),
    null,
  );
  assert.equal(kernel.displace(source, area, area, f, { ...source, width: 0 }), null);
});
