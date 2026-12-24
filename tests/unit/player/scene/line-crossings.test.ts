// How often a line crosses itself (scene/line-crossings.ts), of figures
// whose crossings are known, on both sides of what counts as often: 32.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CURVE, LINE, MOVE, type Path } from "../../../../packages/player/dist/display/shapes.js";
import { crossOften } from "../../../../packages/player/dist/scene/line-crossings.js";

const often = (...paths: Path[]) => crossOften(paths, 0, paths.length);

/** The star of `n` points, each joined to the `k`th on, which crosses itself n (k - 1) times. */
function star(n: number, k: number, curved = false): Path {
  const path: Path = [];
  for (let i = 0; i <= n; i++) {
    const at = (turn: number) => {
      const angle = (turn * k * 2 * Math.PI) / n;
      return [100 + Math.cos(angle) * 80, 100 + Math.sin(angle) * 80] as const;
    };
    const [x, y] = at(i);
    if (i > 0 && curved) {
      // Straight, by a control point on the way.
      const [x0, y0] = at(i - 1);
      path.push(CURVE, x0 + (x - x0) * 0.1, y0 + (y - y0) * 0.1, x, y);
    } else {
      path.push(i ? LINE : MOVE, x, y);
    }
  }

  return path;
}

test("a star crosses itself as often as its points and their stride make it", () => {
  assert.equal(often(star(16, 3)), false);
  assert.equal(often(star(11, 4)), true);
  assert.equal(often(star(16, 3, true)), false);
  assert.equal(often(star(11, 4, true)), true);
});

test("paths across each other count together, and the paths before and after do not", () => {
  const bars = (n: number, down: boolean): Path[] =>
    Array.from({ length: n }, (_, i) =>
      down ? [MOVE, i * 10, -5, LINE, i * 10, 200] : [MOVE, -5, i * 10, LINE, 200, i * 10],
    );
  assert.equal(often(...bars(4, true), ...bars(8, false)), false);
  assert.equal(often(...bars(3, true), ...bars(11, false)), true);
  const between = [star(11, 4), ...bars(4, true), ...bars(8, false), star(11, 4)];
  assert.equal(crossOften(between, 1, 13), false);
});

test("legs that meet, retrace each other or lead nowhere do not cross", () => {
  // Out from the middle and back, as often as may be, and a point drawn over and over.
  const spokes: Path = [MOVE, 0, 0];
  for (let i = 0; i < 100; i++) {
    spokes.push(LINE, Math.cos(i) * 50, Math.sin(i) * 50, LINE, 0, 0, LINE, 0, 0);
  }

  assert.equal(often(spokes), false);
  const zigzag: Path = [MOVE, 0, 0];
  for (let i = 1; i < 100; i++) {
    zigzag.push(LINE, i, i % 2 ? 50 : 0);
  }

  assert.equal(often(zigzag), false);
});
