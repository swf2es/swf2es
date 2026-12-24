// The rectangle a layer covers for filters cast far (scene/cast-cover.ts): what shows of them is
// the same as with no layer's edge anywhere, on random chains worked out here by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Box,
  castCover,
  castsFar,
} from "../../../../packages/player/dist/scene/cast-cover.js";
import {
  BEVEL,
  BLUR,
  COLOR_MATRIX,
  CONVOLUTION,
  GLOW,
  GRADIENT,
} from "../../../../packages/render/dist/index.js";
import { random } from "./line-layers.ts";

interface Step {
  kind: number;
  values: Float32Array;
  x: number;
  y: number;
  blur: number;
}

/** A pass of `kind` cast by x and y, blurred `blur` pixels each way, its values as filters.ts has them. */
function step(kind: number, x: number, y: number, blur: number, gradientBevel = false): Step {
  const values = new Float32Array(24);
  // A run of twice its reach.
  values.set([blur * 2, blur * 2, 1, 1]);
  const at = { [GLOW]: 9, [BEVEL]: 13, [GRADIENT]: 5 }[kind];
  if (at) {
    values.set([x, y], at);
  }

  if (kind === GRADIENT) {
    values[9] = gradientBevel ? 1 : 0;
  }

  return { kind, values, x, y, blur };
}

const around = (a: Box, b: Box): Box => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];

const PRIME = 10007;

/**
 * What pixel x, y of what `steps` make of an object over `area` is, every
 * read past `cover` clamped to its edge, or found as it is where there is
 * none: the object a number at each pixel, a blur the sum round a pixel,
 * and each pass a sum of what it reads.
 */
function picture(steps: Step[], area: Box, cover: Box | null): (x: number, y: number) => number {
  const boxes = [area];
  for (const s of steps) {
    const box = boxes[boxes.length - 1];
    const reach = s.kind === COLOR_MATRIX ? 0 : s.blur;
    const cast = (by: number): Box => [
      box[0] + s.x * by - reach,
      box[1] + s.y * by - reach,
      box[2] + s.x * by + reach,
      box[3] + s.y * by + reach,
    ];
    const on = around(box, cast(1));
    boxes.push(s.kind === COLOR_MATRIX ? box : s.kind === BEVEL ? around(on, cast(-1)) : on);
  }

  const made = new Map<string, number>();
  const read = (k: number, x: number, y: number): number => {
    if (cover) {
      x = Math.max(cover[0], Math.min(cover[2] - 1, x));
      y = Math.max(cover[1], Math.min(cover[3] - 1, y));
    }

    const key = `${k} ${x} ${y}`;
    let n = made.get(key);
    if (n === undefined) {
      n = k === 0 ? object(x, y) : pass(k, x, y);
      made.set(key, n);
    }

    return n;
  };
  const object = (x: number, y: number) =>
    x >= area[0] && x < area[2] && y >= area[1] && y < area[3]
      ? 1 + (((x * 31 + y * 17) % 97) + 97)
      : 0;
  // A picture of its own, as a blur is drawn: read past the layer, its edge.
  const blurred = (k: number, x: number, y: number, blur: number): number => {
    if (cover) {
      x = Math.max(cover[0], Math.min(cover[2] - 1, x));
      y = Math.max(cover[1], Math.min(cover[3] - 1, y));
    }

    let sum = 0;
    for (let dy = -blur; dy <= blur; dy++) {
      for (let dx = -blur; dx <= blur; dx++) {
        sum += read(k, x + dx, y + dy);
      }
    }

    return sum % PRIME;
  };
  const pass = (k: number, x: number, y: number): number => {
    const s = steps[k - 1];
    const own = read(k - 1, x, y);
    const box = boxes[k];
    const inside = x >= box[0] && x < box[2] && y >= box[1] && y < box[3];
    switch (s.kind) {
      case COLOR_MATRIX:
        // It fills the box, whatever is in it.
        return inside ? (own * 3 + 13) % PRIME : own;
      case BLUR:
        return blurred(k - 1, x, y, s.blur);
      case GRADIENT:
        if (!inside) {
          return own;
        }

        return (own * 3 + 11 + 5 * blurred(k - 1, x - s.x, y - s.y, s.blur)) % PRIME;
      case BEVEL:
        return (
          (own * 3 +
            5 * blurred(k - 1, x - s.x, y - s.y, s.blur) +
            7 * blurred(k - 1, x + s.x, y + s.y, s.blur)) %
          PRIME
        );
      default:
        return (own * 3 + 5 * blurred(k - 1, x - s.x, y - s.y, s.blur)) % PRIME;
    }
  };

  return (x, y) => read(steps.length, x, y);
}

const SHOWN: Box = [0, 0, 14, 10];

test("what shows of filters cast far is the same in the layer as with no edge to it", () => {
  const next = random(1);
  const whole = (least: number, most: number) => least + Math.floor(next() * (most - least + 1));
  const seen = { nothing: 0, cut: 0, drawn: 0 };
  for (let n = 0; n < 4000; n++) {
    const steps = Array.from({ length: whole(1, 3) }, () => {
      const kind = [GLOW, GLOW, BEVEL, GRADIENT, BLUR, COLOR_MATRIX][whole(0, 5)];
      const still = kind === BLUR || kind === COLOR_MATRIX;
      const reach = next() < 0.2 ? 2000 : 40;
      return step(
        kind,
        still ? 0 : whole(-reach, reach),
        still || next() < 0.4 ? 0 : whole(-reach, reach),
        kind === COLOR_MATRIX ? 0 : whole(0, 2),
      );
    });
    const left = whole(-60, 40);
    const top = whole(-60, 40);
    const area: Box = [left, top, left + whole(1, 50), top + whole(1, 50)];
    const cover = castCover(steps, area, SHOWN, 1, 0);
    const name = `case ${n}: ${JSON.stringify({ area, cover, steps: steps.map(({ kind, x, y, blur }) => [kind, x, y, blur]) })}`;
    const truth = picture(steps, area, null);
    const layer = cover ? picture(steps, area, cover) : () => 0;
    let any = false;
    for (let y = SHOWN[1]; y < SHOWN[3]; y++) {
      for (let x = SHOWN[0]; x < SHOWN[2]; x++) {
        const inside = cover && x >= cover[0] && x < cover[2] && y >= cover[1] && y < cover[3];
        const shown = inside ? layer(x, y) : 0;
        const expected = truth(x, y);
        any ||= expected !== 0;
        if (shown !== expected) {
          assert.fail(`${name}: ${shown} at ${x} ${y}, not ${expected}`);
        }
      }
    }

    if (!any) {
      seen.nothing++;
    } else if (cover && (cover[0] > area[0] || cover[2] < area[2])) {
      seen.cut++;
    } else {
      seen.drawn++;
    }
  }

  // Each kind of answer among them.
  assert.ok(seen.nothing > 100 && seen.cut > 100 && seen.drawn > 500, JSON.stringify(seen));
});

test("a second cast that reads between an object and its first keeps the layer to what shows", () => {
  // Cast 574 onto the target, and from there 170 on, off it: read there from where nothing is.
  const steps = [step(GLOW, 574, 0, 2), step(GLOW, 169, -18, 2)];
  const cover = castCover(steps, [-442, 3, -432, 9], [0, 0, 240, 120], 1, 2);
  assert.ok(cover && cover[2] - cover[0] < 700 && cover[3] - cover[1] < 40, String(cover));
});

test("only casts past 512 units have a layer of their own, and only of filters whose reads are known", () => {
  assert.equal(castsFar([step(GLOW, 512, -512, 4)]), false);
  assert.equal(castsFar([step(GLOW, 513, 0, 4)]), true);
  assert.equal(castsFar([step(BLUR, 0, 0, 4), step(BEVEL, 0, -513, 4)]), true);
  assert.equal(castsFar([step(GRADIENT, -900, 0, 4)]), true);
  assert.equal(castsFar([step(GLOW, 900, 0, 4), step(CONVOLUTION, 0, 0, 0)]), false);
  assert.equal(castsFar([]), false);
});
