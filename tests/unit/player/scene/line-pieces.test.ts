// Lines drawn in pieces (scene/line-pieces.ts): those a script goes on
// drawing, those whose union is dear to make and those the line builder has
// no room for show what their unions do, and of a line that grows only the
// last stretch is stroked again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Tessellator } from "@swf2es/native/render";
import { Container, ShapeObject } from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import type { ShapeLayer } from "../../../../packages/player/dist/display/shapes.js";
import type { FillTessellator } from "../../../../packages/player/dist/scene/fills.js";
import { type DrawnLines, LineCache } from "../../../../packages/player/dist/scene/lines.js";
import { strokePart, unsupported } from "../../../../packages/player/dist/scene/shapes.js";
import { layerStrokes } from "../../../../packages/player/dist/scene/strokes.js";
import { RenderView } from "../../../../packages/player/dist/scene/view.js";
import { CpuBackend } from "../../../../packages/render/dist/cpu/index.js";
import { Geometries, type GeometryHandle } from "../../../../packages/render/dist/index.js";
import { copied, numbers } from "../display/random-drawing.ts";

const { tessellate } = new Tessellator();

const lineOf = (color: number, width: number, cap = 0, join = 0) => ({
  width: width * 20,
  color,
  startCap: cap,
  endCap: cap,
  join,
  miterLimit: 3,
  noHScale: false,
  noVScale: false,
  pixelHinting: false,
  noClose: false,
  fill: null,
});

const gradient = {
  type: "gradient" as const,
  radial: false,
  spread: 0,
  linearRgb: false,
  focal: 0,
  stops: [
    { ratio: 0, color: 0xffff0000 },
    { ratio: 255, color: 0xff0000ff },
  ],
  matrix: { a: 0.2, b: 0.05, c: 0, d: 0.2, tx: 100, ty: 100 },
};

/** The tessellator, telling `built` the numbers of each run of lines it is given. */
function counting(built: number[]): FillTessellator {
  const { lines } = tessellate;
  return {
    layer: tessellate.layer,
    lines: {
      input: (n: number) => lines.input(n),
      build: (length: number) => {
        built.push(length);
        return lines.build(length);
      },
      get unwound() {
        return lines.unwound;
      },
    },
  } as FillTessellator;
}

/** What each of a geometry's triangles over (x, y) adds there: its colour, or where it samples. */
function* hits(geometries: Geometries, { id }: GeometryHandle, x: number, y: number) {
  const [x0, y0, x1, y1] = geometries.box.subarray(id * 4, id * 4 + 4);
  const data = geometries.get(id);
  assert.ok(data);
  if (x < x0 || x > x1 || y < y0 || y > y1) {
    return;
  }

  const { positions: p, indices, colors, texels } = data;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 2;
    const b = indices[t + 1] * 2;
    const c = indices[t + 2] * 2;
    if (
      (p[a] < x && p[b] < x && p[c] < x) ||
      (p[a] > x && p[b] > x && p[c] > x) ||
      (p[a + 1] < y && p[b + 1] < y && p[c + 1] < y) ||
      (p[a + 1] > y && p[b + 1] > y && p[c + 1] > y)
    ) {
      continue;
    }

    const side = (m: number, n: number) =>
      (p[n] - p[m]) * (y - p[m + 1]) - (p[n + 1] - p[m + 1]) * (x - p[m]);
    const [u, v, w] = [side(b, c), side(c, a), side(a, b)];
    if ((u > 0 && v > 0 && w > 0) || (u < 0 && v < 0 && w < 0)) {
      const all = u + v + w;
      const at = (k: number) =>
        texels ? (u * texels[a + k] + v * texels[b + k] + w * texels[c + k]) / all : 0;
      yield { color: colors[indices[t]], texel: texels ? [at(0), at(1)] : null };
    }
  }
}

/** `layer`'s lines each as one geometry, however dear: its paths' unions, or triangles where `opaque`. */
function unions(
  geometries: Geometries,
  layer: ShapeLayer,
  key: Float64Array,
  opaque: boolean,
): DrawnLines {
  const [a, b, c, d, least] = key;
  const pieces = layer.strokes.flatMap(({ paint }, i) => {
    const data = layerStrokes(layer, a, b, c, d, least, tessellate.lines, null, opaque, i, i + 1);
    assert.ok(data !== undefined && data !== "refused");
    const part = data && paint ? strokePart(data, a, b, c, d, paint) : { geometry: data };
    return part?.geometry
      ? [
          {
            part: { paint: null, mesh: null },
            handle: geometries.add(part.geometry),
            through: null,
          },
        ]
      : [];
  });
  return { handle: null, pieces };
}

/** What lines show at (x, y) over nothing: how opaque, and of what, blended in their order. */
function shown(geometries: Geometries, lines: DrawnLines | null, x: number, y: number) {
  const sum = [0, 0, 0, 0];
  const texels: number[][] = [];
  const pieces = lines?.handle ? [{ handle: lines.handle, through: null }] : (lines?.pieces ?? []);
  for (const { handle, through } of pieces) {
    if (through?.every((mask) => hits(geometries, mask, x, y).next().done)) {
      continue;
    }

    for (const { color, texel } of hits(geometries, handle, x, y)) {
      const alpha = (color >>> 24) / 255;
      for (let k = 0; k < 4; k++) {
        const own = k === 3 ? 1 : ((color >>> (8 * k)) & 255) / 255;
        sum[k] = sum[k] * (1 - alpha) + own * alpha;
      }

      if (texel) {
        texels.push(texel);
      }
    }
  }

  return [...sum, ...texels.flat()];
}

const near = (a: number[], b: number[]) =>
  a.length === b.length && a.every((n, i) => Math.abs(n - b[i]) < 1e-3 * (1 + Math.abs(n)));

/**
 * Draws on, `random` choosing what: mostly on the line it is at, as a pen's
 * moves are, or by drawPath where `how` is 1, or many short ones where 3.
 */
function draw(d: Drawing, pen: { x: number; y: number }, random: () => number, how: number): void {
  const step = () => (random() - 0.5) * 24;
  const move = () => {
    pen.x = Math.max(0, Math.min(200, pen.x + step()));
    pen.y = Math.max(0, Math.min(200, pen.y + step()));
    return [pen.x, pen.y] as const;
  };
  const from = [pen.x, pen.y];
  const choice = random();
  if (choice < 0.04) {
    d.lineTo(pen.x, pen.y);
  } else if (choice < 0.08) {
    [pen.x, pen.y] = [100, 100];
    d.lineTo(100, 100);
  } else if (choice < 0.09) {
    const color = random() < 0.5 ? 0xff20a040 : 0x90a02040;
    d.lineStyle(
      lineOf(color, 1 + random() * 6, Math.floor(random() * 3), Math.floor(random() * 3)),
    );
    if (random() < 0.3) {
      d.lineGradient(gradient);
    }
  } else if (choice < (how === 3 ? 0.4 : 0.1)) {
    d.moveTo(...move());
  } else if (choice > 0.9) {
    d.curveTo(pen.x + step(), pen.y + step(), ...move());
  } else if (how === 1) {
    d.drawPath([1, 2, 2], [...from, ...move(), ...move()], "evenOdd");
  } else {
    d.lineTo(...move());
  }
}

test("lines kept as they grow show what their unions do, whatever their paints, caps and joins", () => {
  let checked = 0;
  let through = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const random = numbers(seed);
    const how = seed % 4;
    const geometries = new Geometries();
    const lines = new LineCache(geometries, tessellate);
    const d = new Drawing();
    const pen = { x: 100, y: 100 };
    const color = seed % 2 ? 0xff2040a0 : 0x802040a0;
    d.lineStyle(lineOf(color, 1 + random() * 6, seed % 3, (seed >> 2) % 3));
    if (seed % 7 === 3) {
      d.lineGradient(gradient);
    }

    if (how === 2) {
      // Each contour closed back to its start by a line, till it goes on.
      d.beginFill({ type: "solid", color: 0xff112233 });
    }

    d.moveTo(100, 100);
    // Turned and stretched, or not.
    const key =
      seed % 5 === 3 ? Float64Array.of(0.8, 0.5, -0.7, 1.1, 1) : Float64Array.of(1, 0, 0, 1, 1);
    const place = (x: number, y: number) =>
      [key[0] * x + key[2] * y, key[1] * x + key[3] * y] as const;
    for (let i = 0; i < 300; i++) {
      draw(d, pen, random, how);
      if (random() < 0.94 && i !== 299) {
        continue;
      }

      const fresh = new Geometries();
      const spare = copied(d.layers);
      for (const [n, layer] of d.layers.entries()) {
        const opaque = seed % 5 !== 0;
        const kept = lines.take(layer, key, null, opaque);
        const whole = unions(fresh, spare[n], key, opaque);
        through += kept?.pieces?.some((piece) => piece.through) ? 1 : 0;
        if (n < d.layers.length - 1 && random() < 0.8) {
          continue;
        }

        for (let k = 0; k < 40; k++) {
          // About the pen, the first point and anywhere.
          const [x, y] =
            k < 10
              ? place(pen.x + (random() - 0.5) * 16, pen.y + (random() - 0.5) * 16)
              : k < 20
                ? place(100 + (random() - 0.5) * 16, 100 + (random() - 0.5) * 16)
                : place(random() * 200, random() * 200);
          const [is, was] = [shown(geometries, kept, x, y), shown(fresh, whole, x, y)];
          checked++;
          assert.ok(
            near(is, was),
            `seed ${seed}, command ${i}, layer ${n}, at ${x}, ${y}: ${is}, their unions ${was}`,
          );
        }
      }

      geometries.endFrame();
    }
  }

  assert.ok(
    checked > 20_000 && through > 50,
    `${checked} points, ${through} layers through a mask`,
  );
});

/** How a path ends: where its pen is, back at its start, or in a fill, which closes it by a line. */
const ENDS = ["open", "home", "filled"] as const;

test("a line cut anywhere has its joins there, its caps at its ends alone and none where it closes", () => {
  // Teeth that touch nowhere but at their corners, and a way back below them.
  const tooth = (i: number) => [20 + i * 12, i % 2 ? 40 : 20] as const;
  let checked = 0;
  for (const [cap, join, end, faint] of [0, 1, 2].flatMap((cap) =>
    [0, 1, 2].flatMap((join) =>
      ENDS.flatMap((end) => [true, false].map((faint) => [cap, join, end, faint] as const)),
    ),
  )) {
    const geometries = new Geometries();
    const lines = new LineCache(geometries, tessellate);
    const key = Float64Array.of(1, 0, 0, 1, 1);
    const d = new Drawing();
    d.lineStyle(lineOf(faint ? 0x802040a0 : 0xff2040a0, 5, cap, join));
    if (end === "filled") {
      d.beginFill({ type: "solid", color: 0xff112233 });
    }

    // Points drawn twice, a line between them that leads nowhere: the first, and those of the
    // corners the stretches are cut at, 106 and 213 commands in, before the cut and after it.
    d.moveTo(...tooth(0));
    d.lineTo(...tooth(0));
    for (let i = 1; i <= 222; i++) {
      d.lineTo(...tooth(i));
      if (i % 5 === 2) {
        d.lineTo(...tooth(i));
      }

      const checking = i === 60 || i === 130 || i === 222;
      if (checking && end === "home") {
        d.lineTo(tooth(i)[0], 60);
        d.lineTo(10, 60);
        d.lineTo(...tooth(0));
      }

      const kept = lines.take(d.layers[0], key, null, true);
      geometries.endFrame();
      if (!checking) {
        continue;
      }

      // Nothing kept but what is drawn.
      const drawn = kept?.pieces?.flatMap((piece) => [piece.handle, ...(piece.through ?? [])]);
      assert.equal(geometries.count, drawn?.length ?? 1);
      assert.equal(drawn !== undefined, i > 100);

      const fresh = new Geometries();
      const whole = unions(fresh, copied(d.layers)[0], key, true);
      for (const at of [0, 1, 86, 87, 88, 176, 177, 178, i - 1, i]) {
        for (let k = 0; at <= i && k < 64; k++) {
          const x = tooth(at)[0] + (k % 8) * 1.6 - 5.63;
          const y = tooth(at)[1] + Math.floor(k / 8) * 1.6 - 5.67;
          checked++;
          assert.deepEqual(
            shown(geometries, kept, x, y).map((n) => n.toFixed(3)),
            shown(fresh, whole, x, y).map((n) => n.toFixed(3)),
            `caps ${cap}, joins ${join}, ${end}, corner ${at} of ${i}, at ${x}, ${y}`,
          );
        }
      }
    }
  }

  assert.ok(checked > 70_000, `${checked} points`);
});

test("of a line that grows, only the end is stroked again, or the stretch that was let go of", () => {
  const built: number[] = [];
  const geometries = new Geometries();
  const lines = new LineCache(geometries, counting(built));
  const random = numbers(3);
  // Teeth on a wide spiral, which cross now and then.
  let turn = 0;
  const point = () => {
    turn += 0.1;
    const far = turn * 3 + random() * 20;
    return [Math.cos(turn) * far, Math.sin(turn) * far] as const;
  };
  for (const color of [0xff2040a0, 0x802040a0]) {
    const d = new Drawing();
    d.lineStyle(lineOf(color, 4));
    for (let i = 0; i < 1000; i++) {
      d.lineTo(...point());
    }

    const [layer] = d.layers;
    const key = Float64Array.of(1, 0, 0, 1, 1);
    const take = () => {
      built.length = 0;
      geometries.endFrame();
      const taken = lines.take(layer, key, null, true);
      for (const { handle, through } of taken?.pieces ?? []) {
        for (const { id } of [handle, ...(through ?? [])]) {
          geometries.use(id);
        }
      }

      return taken;
    };
    // Whole as long as it stands, half clear through a mask, and taken apart as it is found to grow.
    const [mask] = take()?.pieces ?? [];
    assert.equal(mask?.through?.length, color >>> 24 === 255 ? undefined : 1);
    assert.equal(built.length, 1);
    d.lineTo(...point());
    assert.equal(take()?.handle, null);
    assert.equal(built.length, 10);
    for (let i = 0; i < 300; i++) {
      d.lineTo(...point());
      take();
      // Two at most, as one fills up: some 320 numbers each, and what each run of lines has.
      assert.ok(built.length <= 2 && Math.max(...built) < 400, `${built}`);
    }

    // Unchanged, nothing; one let go of, that one.
    const pieces = take()?.pieces;
    assert.ok(pieces);
    assert.deepEqual(built, []);
    const [first] = pieces[0].through ?? [pieces[0].handle];
    geometries.remove(first.id);
    assert.equal(take()?.pieces?.length, pieces.length);
    assert.deepEqual(built.map(Math.sign), [1]);

    // In stretches from the first through another transform too, as a zoom has one a frame.
    key[0] = 1.5;
    assert.ok(take()?.pieces && Math.max(...built) < 400);
  }
});

/** Lines drawn once, by what they do, each of `n` points of `random`'s. */
const DRAWN: Record<string, (d: Drawing, random: () => number, n: number) => void> = {
  chords: (d, random, n) => {
    for (let i = 0; i < n; i++) {
      d.lineTo(random() * 200, random() * 200);
    }
  },
  curves: (d, random, n) => {
    for (let i = 0; i < n / 4; i++) {
      d.curveTo(random() * 200, random() * 200, random() * 200, random() * 200);
    }
  },
  // Never across itself but for its width, which reaches over many of its steps.
  graph: (d, random, n) => {
    for (let i = 0; i < n * 2; i++) {
      d.lineTo((i * 200) / (n * 2), random() * 200);
    }
  },
  // Paths apart, each a union over the others, and between them lines of their own.
  strokes: (d, random, n) => {
    for (let i = 0; i < n; i++) {
      if (i % 40 === 0) {
        if (i % 80 === 0) {
          d.lineStyle(lineOf(i % 160 ? 0x90a02040 : 0xff20a040, 3));
        }

        d.moveTo(random() * 200, random() * 200);
      }

      d.lineTo(random() * 200, random() * 200);
    }
  },
  // The paths of drawPath, all one union.
  path: (d, random, n) => {
    for (let i = 0; i < n; i += 4) {
      const data = Array.from({ length: 8 }, () => random() * 200);
      d.drawPath([1, 2, 2, 2], data, "evenOdd");
    }
  },
};

test("lines drawn once show what their unions do, dear ones through a mask", () => {
  const ways = new Map<string, number>();
  for (const [name, points] of Object.entries(DRAWN)) {
    for (let seed = 1; seed <= 12; seed++) {
      const random = numbers(seed);
      const d = new Drawing();
      d.lineStyle(lineOf(0x802040a0, 1 + random() * 8, seed % 3, (seed >> 1) % 3));
      if (seed % 4 === 3) {
        d.lineGradient(gradient);
      }

      d.moveTo(100, 100);
      points(d, random, [12, 40, 120][seed % 3]);
      const key =
        seed % 5 === 3 ? Float64Array.of(0.8, 0.5, -0.7, 1.1, 1) : Float64Array.of(1, 0, 0, 1, 1);
      const geometries = new Geometries();
      const fresh = new Geometries();
      const lines = new LineCache(geometries, tessellate);
      for (const [n, layer] of d.layers.entries()) {
        const opaque = seed % 2 === 0;
        const kept = lines.take(layer, key, null, opaque);
        const whole = unions(fresh, layer, key, opaque);
        const way = kept?.pieces?.some((piece) => piece.through) ? "masked" : "filled";
        ways.set(`${name} ${way}`, (ways.get(`${name} ${way}`) ?? 0) + 1);
        for (let k = 0; k < 400; k++) {
          const [u, v] = [random() * 200, random() * 200];
          const x = key[0] * u + key[2] * v;
          const y = key[1] * u + key[3] * v;
          const [is, was] = [shown(geometries, kept, x, y), shown(fresh, whole, x, y)];
          assert.ok(
            near(is, was),
            `${name}, seed ${seed}, layer ${n}, at ${x}, ${y}: ${is}, their unions ${was}`,
          );
        }
      }
    }
  }

  for (const name of Object.keys(DRAWN)) {
    for (const way of ["masked", "filled"]) {
      assert.ok(ways.get(`${name} ${way}`), `${name}, ${way}: ${[...ways]}`);
    }
  }
});

test("a line goes the same way through every transform, as it stands and as it grows", () => {
  const random = numbers(5);
  for (const [name, points] of Object.entries(DRAWN)) {
    for (const n of [12, 40, 120]) {
      const d = new Drawing();
      d.lineStyle(lineOf(0x802040a0, 4));
      d.moveTo(100, 100);
      points(d, random, n);
      const [layer] = d.layers;
      const at = layer.strokes.at(-1)?.paths.at(-1)?.slice(-2) as [number, number];
      const masked = (lines: LineCache, key: Float64Array) =>
        Boolean(lines.take(layer, key, null, false)?.pieces?.some((piece) => piece.through));
      const lines = new LineCache(new Geometries(), tessellate);
      const first = masked(lines, Float64Array.of(1, 0, 0, 1, 1));
      for (const by of [0.1, 0.9, 1.1, 5]) {
        assert.equal(masked(lines, Float64Array.of(by, by / 9, 0, -by, 1)), first, `${name} ${n}`);
      }

      // On by a line that leads nowhere, which has it grow and no more.
      d.lineTo(...at);
      assert.equal(masked(lines, Float64Array.of(1, 0, 0, 1, 1)), first, `${name} ${n}, grown`);
    }
  }
});

test("the outlines of artwork, long as they are, stay one geometry but for a longer one drawn half clear", () => {
  for (const [legs, whole] of [
    [100, true],
    [400, false],
  ] as const) {
    const d = new Drawing();
    d.lineStyle(lineOf(0x802040a0, 2));
    d.moveTo(200, 100);
    for (let i = 1; i <= legs; i++) {
      const [turn, far] = [(i / legs) * 2 * Math.PI, 80 + 20 * Math.cos(i)];
      d.lineTo(100 + Math.cos(turn) * far, 100 + Math.sin(turn) * far);
    }

    const lines = new LineCache(new Geometries(), tessellate);
    const taken = lines.take(d.layers[0], Float64Array.of(1, 0, 0, 1, 1), null, false);
    assert.equal(Boolean(taken?.handle), whole);
  }
});

test("lines the builder has no room for are drawn all the same", () => {
  const key = Float64Array.of(1, 0, 0, 1, 1);
  const random = numbers(9);
  const short = new Tessellator({ memoryLimit: 2 << 20 }).tessellate;
  // A hundred short ones half clear, and one of whole alpha.
  for (const [points, color, count] of [
    [6, 0x802040a0, 100],
    [900, 0xff2040a0, 1],
  ]) {
    const d = new Drawing();
    d.beginFill({ type: "solid", color: 0xff112233 });
    d.lineStyle(lineOf(color, 20));
    const ends: [number, number][] = [];
    for (let k = 0; k < count; k++) {
      d.moveTo(random() * 200, random() * 200);
      for (let i = 0; i < points; i++) {
        const end: [number, number] = [random() * 200, random() * 200];
        d.curveTo(random() * 200, random() * 200, ...end);
        ends.push(end);
      }
    }

    const [layer] = d.layers;
    const [a, b, c, e, least] = key;
    // Not by assert.equal, which would print all of a geometry.
    const whole = layerStrokes(layer, a, b, c, e, least, short.lines, null, true);
    assert.ok(whole === "refused", `${count} of ${points} fit`);
    const geometries = new Geometries();
    const taken = new LineCache(geometries, short).take(layer, key, null, true);
    for (let k = 0; k < ends.length; k += Math.ceil(ends.length / 50)) {
      assert.ok(shown(geometries, taken, ...ends[k])[3] > 0.49, `${count} of ${points}: ${k}`);
    }
  }
});

test("a thousand half clear chords of a small square, and curves by the thousand, are all drawn", () => {
  const key = Float64Array.of(1, 0, 0, 1, 1);
  const random = numbers(4);
  for (const [count, curved, color] of [
    [1000, false, 0x802040a0],
    [30_000, true, 0xff2040a0],
  ] as const) {
    const d = new Drawing();
    d.lineStyle(lineOf(color, 4));
    const ends: [number, number][] = [];
    for (let i = 0; i < count; i++) {
      const end: [number, number] = [random() * 200, random() * 200];
      if (curved) {
        d.curveTo(random() * 800, random() * 800, ...end);
      } else {
        d.lineTo(...end);
      }

      ends.push(end);
    }

    const geometries = new Geometries();
    const taken = new LineCache(geometries, tessellate).take(d.layers[0], key, null, true);
    const most = curved ? 12 : 1;
    assert.ok(taken?.pieces && taken.pieces.length <= most, `${taken?.pieces?.length} pieces`);
    // Each at least a point of its own, as many show one alike.
    for (let k = 0; k < count; k += count / 20) {
      assert.ok(shown(geometries, taken, ...ends[k])[3] > 0.49, `${k} of ${count}`);
    }
  }
});

test("a dear line within as many masks as a stencil counts is drawn, and told of", () => {
  // Bars across and down: 100 crossings, each drawn twice where no union is made.
  const bars = new Drawing();
  bars.lineStyle(lineOf(0x800000ff, 2));
  bars.moveTo(2, -2);
  for (let i = 0; i < 10; i++) {
    const down = i % 2 === 0;
    bars.lineTo(i * 4 + 2, down ? 44 : -2);
    bars.lineTo(i * 4 + 6, down ? 44 : -2);
  }

  bars.lineTo(44, 2);
  for (let i = 0; i < 10; i++) {
    const back = i % 2 === 0;
    bars.lineTo(back ? -2 : 44, i * 4 + 2);
    bars.lineTo(back ? -2 : 44, i * 4 + 6);
  }

  const shape = (drawing: Drawing) => Object.assign(new ShapeObject(null), { drawing });
  const window = new Drawing();
  window.beginFill({ type: "solid", color: 0xff000000 });
  window.drawRect(0, 0, 40, 40);
  window.endFill();
  const seen = (depth: number) => {
    const backend = new CpuBackend();
    const view = new RenderView({ width: 40, height: 40, backend, checked: true });
    const stage = new Container();
    let within = stage;
    for (let i = 0; i < depth; i++) {
      const next = new Container();
      const mask = shape(window);
      within.addChildAt(mask, 0);
      within.addChildAt(next, 1);
      next.setMask(mask);
      within = next;
    }

    within.addChildAt(shape(bars), 0);
    const before = unsupported.masks;
    // A second time from its span, where it has one.
    view.render(stage);
    view.render(stage);
    const pixels = backend.takeFrame();
    assert.ok(pixels);
    view.destroy();
    // Along a bar, and where two cross.
    return [pixels[4 * 40 + 6], pixels[6 * 40 + 6], unsupported.masks - before];
  };

  const [along, crossing, counted] = seen(254);
  assert.equal(along, 0xff7f7fff);
  assert.equal(crossing, along);
  assert.equal(counted, 0);
  const [alongFull, crossingFull, countedFull] = seen(255);
  assert.equal(alongFull, along);
  assert.notEqual(crossingFull, along);
  assert.equal(countedFull, 2);
});
