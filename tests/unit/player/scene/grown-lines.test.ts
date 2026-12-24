// Lines a script goes on drawing (scene/grown-lines.ts): kept in stretches
// as they grow, they show what the same lines stroked anew do, and only the
// last stretch is stroked again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Tessellator } from "@swf2es/native/render";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import type { FillTessellator } from "../../../../packages/player/dist/scene/fills.js";
import { type DrawnLines, LineCache } from "../../../../packages/player/dist/scene/lines.js";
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

test("lines kept as they grow show what they do stroked anew, whatever their paints, caps and joins", () => {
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
      const anew = new LineCache(fresh, tessellate);
      const spare = copied(d.layers);
      for (const [n, layer] of d.layers.entries()) {
        const opaque = seed % 5 !== 0;
        const kept = lines.take(layer, key, null, opaque);
        const whole = anew.take(spare[n], key, null, opaque);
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
            `seed ${seed}, command ${i}, layer ${n}, at ${x}, ${y}: ${is}, anew ${was}`,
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
      const whole = new LineCache(fresh, tessellate).take(copied(d.layers)[0], key, null, true);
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
    // Whole as long as it stands, and taken apart as it is found to grow.
    assert.ok(take()?.handle);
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
