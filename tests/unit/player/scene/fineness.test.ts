import assert from "node:assert/strict";
import { test } from "node:test";
import { FLATNESS, Tessellator } from "@swf2es/native/render";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import type { ShapeLayer } from "../../../../packages/player/dist/display/shapes.js";
import {
  FINEST,
  finenessOf,
  flatnessOf,
  placedFineness,
  stepOf,
} from "../../../../packages/player/dist/scene/fineness.js";

test("a shape up to four times its size has the chords of its own size", () => {
  assert.equal(finenessOf(1, 0, 0, 1, 1), 0);
  assert.equal(finenessOf(4, 0, 0, 4, 1), 0);
  assert.equal(finenessOf(-4, 0, 0, 4, 1), 0);
  assert.equal(finenessOf(0, 0, 0, 0, 1), 0);
  // Turned by 30 degrees at four times its size, by the larger stretch and not the axes' sum.
  assert.equal(finenessOf(3.46, 2, -2, 3.46, 1), 0);
  assert.equal(flatnessOf(0), FLATNESS);
});

test("each step holds for twice the stretch of the one before, its chords half as far off", () => {
  for (let fine = 1; fine < FINEST; fine++) {
    const most = 4 * 2 ** fine;
    assert.equal(finenessOf(most, 0, 0, most, 1), fine);
    assert.equal(finenessOf(most * 1.001, 0, 0, 1, 1), fine + 1);
    assert.equal(flatnessOf(fine), FLATNESS / 2 ** fine);
    // On the screen, whatever the step, within a twelfth of a pixel.
    assert.ok(flatnessOf(fine) * most <= 1 / 12);
  }

  assert.equal(finenessOf(1e30, 0, 0, 1e30, 1), FINEST);
  // Of no size to speak of.
  assert.equal(finenessOf(Number.POSITIVE_INFINITY, 0, 0, 1, 1), 0);
  assert.equal(finenessOf(Number.NaN, 0, 0, 1, 1), 0);
});

test("a step is by the stretch on the canvas, whichever way it is the largest", () => {
  // A stage shown four times its size, and one a quarter.
  assert.equal(finenessOf(4, 0, 0, 4, 1 / 4), 2);
  assert.equal(finenessOf(16, 0, 0, 16, 4), 0);
  // Along one axis, and along a diagonal, which a skew stretches past either axis.
  assert.equal(finenessOf(1, 0, 0, 5, 1), 1);
  assert.equal(finenessOf(3, 3, 3, 3, 1), 1);
  // A glyph's own place within its text's.
  const m = { a: 0.5, b: 0, c: 0, d: 0.5, tx: 90, ty: 90 };
  assert.equal(placedFineness(8, 0, 0, 8, m, 1), 0);
  assert.equal(placedFineness(9, 0, 0, 9, m, 1), 1);
});

/** A layer of `count` rounded squares, each of eight curves. */
function rounded(count: number): ShapeLayer {
  const d = new Drawing();
  d.beginFill({ type: "solid", color: 0xff0088ff });
  for (let i = 0; i < count; i++) {
    d.drawRoundRect(i * 20, 0, 18, 18, 18, 18);
  }

  d.endFill();
  return d.layers[0];
}

test("a layer takes the step asked for, where it has curves", () => {
  const straight = new Drawing();
  straight.beginFill({ type: "solid", color: 0xff0088ff });
  // Coordinates that would read as a curve's command, were they not stepped over.
  straight.drawRect(3, 4, 3, 4);
  straight.endFill();
  const cubic = new Drawing();
  cubic.beginFill({ type: "solid", color: 0xff0088ff });
  cubic.cubicCurveTo(0, 10, 10, 10, 10, 0);
  cubic.endFill();
  for (let fine = 0; fine <= 4; fine++) {
    assert.equal(stepOf(straight.layers[0], fine), 0);
    assert.equal(stepOf(rounded(1), fine), fine);
    assert.equal(stepOf(cubic.layers[0], fine), fine);
  }
});

test("a layer of many curves stops at the step its chords allow", () => {
  // The chords counted are those the tessellator makes.
  const tessellator = new Tessellator();
  try {
    const layer = rounded(100);
    const { contours } = layer.fills[0];
    const vertices = (fine: number) =>
      (tessellator.tessellate.layer([contours], [false], false, flatnessOf(fine))?.[0]?.vertices
        .length ?? 0) / 2;
    const step = stepOf(layer, FINEST);
    assert.ok(step > 0 && step < FINEST);
    assert.ok(vertices(step) <= 16_384 && vertices(step + 1) > 16_384);
    assert.equal(stepOf(layer, step + 1), step);
    assert.equal(stepOf(layer, step - 1), step - 1);
  } finally {
    tessellator.dispose();
  }
});
