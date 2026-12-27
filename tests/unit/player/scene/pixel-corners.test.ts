// Where on a gradient a pixel reads it (scene/pixel-corners.ts): its top left
// corner whatever places the shape, against the place worked out from it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GradientFill } from "../../../../packages/player/dist/display/shapes.js";
import { readsElsewhere } from "../../../../packages/player/dist/scene/pixel-corners.js";
import type { RenderView } from "../../../../packages/player/dist/scene/view.js";

interface Drawn {
  quality?: string;
  /** Canvas pixels a stage pixel, and samples a side of each. */
  shown?: number;
  samples?: number;
  /** As BitmapData.draw draws, not the stage. */
  alone?: boolean;
}

const HALF = [1 / 80, 0, 0, 1 / 80, 0, 0];

function gradient(radial: boolean, m = HALF): GradientFill {
  const [a, b, c, d, tx, ty] = m;
  return {
    type: "gradient",
    radial,
    focal: 0,
    stops: [],
    spread: 0,
    linearRgb: false,
    matrix: { a, b, c, d, tx, ty },
  };
}

/** How far on `paint` is read, or null for where its texels say, placed by a b c d tx ty. */
function reads(paint: GradientFill, places: number[], drawn: Drawn = {}): number[] | null {
  const { quality = "HIGH", shown = 1, samples = 1, alone = false } = drawn;
  const corner = new Float64Array(2);
  const view = {
    places: Float64Array.from([9, 9, 9, ...places]),
    target: { scale: shown * samples, pixel: samples },
    stageQuality: quality,
    drawRoot: alone ? {} : null,
    corner,
  };
  return readsElsewhere(view as unknown as RenderView, paint, 3) ? Array.from(corner) : null;
}

/** Shape pixels each way in the gradient's own place, as HALF scales them. */
function inShape(paint: GradientFill, by: number[] | null): number[] {
  assert.ok(by);
  const across = paint.radial ? 819.2 / 80 : 1638.4 / 80 / 256;
  return by.map((n) => Math.round(n * across * 1e6) / 1e6 + 0);
}

test("a shape at its own size on whole pixels is read at its texels", () => {
  for (const radial of [false, true]) {
    assert.equal(reads(gradient(radial), [1, 0, 0, 1, 40, -7]), null);
    assert.equal(reads(gradient(radial), [1, 0, 0, 1, 40, -7], { samples: 4 }), null);
    assert.equal(reads(gradient(radial), [1, 0, 0, 1, 40, -7], { samples: 4, alone: true }), null);
  }
});

test("one drawn at another scale, turned or mirrored half a pixel of the screen back", () => {
  const radial = gradient(true);
  // Half a pixel of the shape's forward again, and half of the screen's back.
  assert.deepEqual(inShape(radial, reads(radial, [4, 0, 0, 4, 40, 40])), [0.375, 0.375]);
  assert.deepEqual(inShape(radial, reads(radial, [0.25, 0, 0, 0.5, 40, 40])), [-1.5, -0.5]);
  assert.deepEqual(inShape(radial, reads(radial, [0, 1, -1, 0, 40, 40])), [0, 1]);
  assert.deepEqual(inShape(radial, reads(radial, [-1, 0, 0, 1, 40, 40])), [1, 0]);
  assert.deepEqual(inShape(radial, reads(radial, [1, 0, 1, 1, 40, 40])), [0.5, 0]);
  const linear = gradient(false);
  assert.deepEqual(inShape(linear, reads(linear, [4, 0, 0, 4, 40, 40])), [0.375, 0]);
  // Through the gradient's own turn, down the shape.
  const down = gradient(false, [0, 1 / 80, -1 / 80, 0, 0, 0]);
  assert.deepEqual(inShape(down, reads(down, [1, 0, 0, 4, 40, 40])), [0.375, 0]);
  // On a canvas of more pixels, a pixel is the canvas's, whatever samples it has.
  for (const samples of [1, 4]) {
    const shown = reads(radial, [2, 0, 0, 2, 40, 40], { shown: 2, samples });
    assert.deepEqual(inShape(radial, shown), [0.375, 0.375]);
  }
});

test("a shape at a fraction of a pixel has its gradient on its quality's grid", () => {
  const radial = gradient(true);
  const at = (tx: number, drawn?: Drawn) => {
    const by = reads(radial, [1, 0, 0, 1, tx, 0], drawn);
    // Less what a pixel of the canvas's own has it read further by.
    const further = (by ? inShape(radial, by)[0] : 0) - (0.5 - 0.5 / (drawn?.shown ?? 1));
    return Math.round((tx - further) * 1e4) / 1e4;
  };
  const twips = [1, 2, 3, 5, 7, 8, 10, 11, 15, 18].map((n) => n / 20);
  const placed = (drawn?: Drawn) => twips.map((tx) => at(tx, drawn));
  assert.deepEqual(placed({ quality: "LOW" }), [0, 0, 0, 0, 0, 0, 0, 1, 1, 1]);
  assert.deepEqual(placed({ quality: "MEDIUM" }), [0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 1, 1]);
  const high = [0, 0, 0.25, 0.25, 0.25, 0.5, 0.5, 0.5, 0.75, 1];
  assert.deepEqual(placed(), high);
  assert.deepEqual(placed({ quality: "BEST" }), high);
  // Of the canvas's pixels: a quarter of one is an eighth of the stage's shown twice as large.
  assert.equal(at(0.1, { shown: 2 }), 0.125);
  assert.equal(at(-0.1), 0);

  // In a draw into a bitmap, on the sample before.
  const drawn = (samples: number) => placed({ samples, alone: true });
  assert.deepEqual(drawn(1), new Array(10).fill(0));
  assert.deepEqual(drawn(2), [0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(drawn(4), [0, 0, 0, 0.25, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75]);
  assert.equal(at(0.5 - 1e-9, { samples: 2, alone: true }), 0.5, "short of it by a rounding");
});

test("nothing is read elsewhere through what collapses it", () => {
  assert.equal(reads(gradient(true, [0, 0, 0, 0, 0, 0]), [4, 0, 0, 4, 0, 0]), null);
  assert.equal(reads(gradient(true), [4, 0, 8, 0, 0, 0]), null);
  assert.equal(reads(gradient(true), [1e-60, 0, 0, 1e-60, 0, 0]), null, "past any float");
});
