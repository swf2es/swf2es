// Points in twips through Flash's matrices, and the pointer's place.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  concatTwips,
  invertTwips,
  joinPlaced,
  pointerIn,
  rectTwips,
  throughBoth,
  transformTwips,
  twipsMatrix,
} from "../../../../packages/player/dist/display/twips.js";
import { numbers } from "./random-drawing.ts";

const matrix = (a: number, b: number, c: number, d: number, tx: number, ty: number) => ({
  a,
  b,
  c,
  d,
  tx,
  ty,
});

/** Where the stage's (x, y) is through the inverse of `m`, in pixels; null where it has none. */
function back(m: ReturnType<typeof matrix>, x: number, y: number): number[] | null {
  const inverse = invertTwips(twipsMatrix(m));
  return inverse && transformTwips(inverse, x * 20, y * 20).map((v) => v / 20);
}

test("an inverse rounds as Flash's, however small the scale, down to a float's least normal one", () => {
  // The corpus's displayobject_globaltolocal.
  assert.deepEqual(
    back(
      matrix(
        3.15385365486145,
        1.2377461194992065,
        1.8607524633407593,
        0.7510890364646912,
        -21966.3,
        -23941.95,
      ),
      -619.2,
      264.85,
    ),
    [-441637.5, 760018.95],
  );
  assert.deepEqual(
    back(
      matrix(0.0033320572692900896, 0, 0, 0.010955226607620716, 34931.45, -7388.2),
      417.9,
      -287.45,
    ),
    [-10358030.8, 648160.95],
  );
  assert.deepEqual(back(matrix(2 ** -16, 0, 0, 2 ** -16, 100, 100), 100.5, 100.5), [32768, 32768]);
  assert.deepEqual(back(matrix(1, 0, 0, 2 ** -126, 100, 0), 100.5, 0), [0.5, 0]);
  assert.equal(back(matrix(1, 0, 0, 2 ** -127, 100, 0), 100.5, 0), null);
  assert.deepEqual(back(matrix(1, 0, 1, 2 ** -127, 100, 0), 100.5, 0), [0.5, 0]);
  assert.equal(back(matrix(1, 1, 1, 1, 0, 0), 1, 1), null);
});

test("the pointer is measured from an object's corner on a whole pixel of the screen", () => {
  // Flash Player 32's mouseX and mouseY, the pointer at (111, 50) and the stage 5 pixels in.
  const at = (m: ReturnType<typeof matrix>) => pointerIn({ ...m, tx: m.tx + 5 }, 111, 50, 1);
  assert.deepEqual(at(matrix(1, 0, 0, 1, 10.35, 20.5)), [96, 30]);
  assert.deepEqual(at(matrix(3, 0, 0, 3, 0, 0)), [35.35, 16.65]);
  assert.deepEqual(at(matrix(0.3, 0, 0, 0.7, 5.05, 3)), [336.65, 67.15]);
  assert.deepEqual(at(matrix(0.6, 0.8, -0.8, 0.6, 5.05, 3)), [98.2, -52.6]);
  assert.deepEqual(at(matrix(0, 0, 0, 1, 5.05, 3)), [5.55, 2.5]);
});

test("a box through matrices is the one around its corners, each taken on its own", () => {
  const random = numbers(1);
  const below = (n: number) => Math.floor(random() * n);
  const some = <T>(of: readonly T[]): T => of[below(of.length)];
  const scale = () =>
    some([
      0,
      1,
      -1,
      random(),
      random() * 4 - 2,
      random() * 2e6,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]);
  const place = () => some([0, below(8000) / 20, random() * 400 - 200, random() * 1e8]);
  const placed = () => {
    const skewed = below(2) === 0;
    const [b, c] = skewed ? [scale(), scale()] : [0, 0];
    return matrix(scale(), b, c, scale(), place(), place());
  };
  const around = (corners: number[][]) => {
    const across = corners.map(([x]) => x);
    const down = corners.map(([, y]) => y);
    return [Math.min(...across), Math.min(...down), Math.max(...across), Math.max(...down)].map(
      (v) => v + 0,
    );
  };
  // Without the wrap to an int transformTwips has, which a box's sides do not.
  const through = (m: ReturnType<typeof matrix>, [x, y]: number[]) => {
    const [tx, ty] = transformTwips({ ...m, tx: 0, ty: 0 }, Math.fround(x), Math.fround(y));
    return [tx + m.tx, ty + m.ty];
  };

  for (let i = 0; i < 20_000; i++) {
    const [xMin, yMin] = [below(2000) / 20 - 50, below(2000) / 20 - 50];
    const r = { xMin, yMin, xMax: xMin + below(400) / 20, yMax: yMin + below(400) / 20 };
    const twips = rectTwips(r, null);
    const corners = [twips.xMin, twips.xMax].flatMap((x) => [
      [x, twips.yMin],
      [x, twips.yMax],
    ]);
    const [up, own] = [twipsMatrix(placed()), placed()];
    const sides = (box: typeof r) => [box.xMin, box.yMin, box.xMax, box.yMax].map((v) => v + 0);

    assert.deepEqual(sides(rectTwips(r, up)), around(corners.map((p) => through(up, p))));

    const box = { ...twips };
    const whole = concatTwips(up, twipsMatrix(own));
    joinPlaced(box, r, up, own);
    assert.deepEqual(sides(box), around([...corners, ...corners.map((p) => through(whole, p))]));

    const down = twipsMatrix(placed());
    assert.deepEqual(
      sides(throughBoth(twips, up, down)),
      around(corners.map((p) => through(down, through(up, p)))),
    );
  }
});
