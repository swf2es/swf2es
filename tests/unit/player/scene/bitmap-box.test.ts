// The bitmap of a cached or filtered object in a draw (bitmapBox and placedBox), as Flash Player
// 32 has it: numbers read there off what a colour matrix that fills clear pixels fills. The
// player's drawn-bitmap-edges cases hold what adl gives of them.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Container,
  type DisplayObject,
  ShapeObject,
} from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import { placedBox } from "../../../../packages/player/dist/scene/bitmap-box.js";

const HIGH = 4;
const MEDIUM = 2;
const LOW = 1;
const matrix = (tx: number, ty = 0) => ({ a: 1, b: 0, c: 0, d: 1, tx, ty });

/** A square of `size` from `from`, `o`'s own, with a line `line` twips wide round it where given. */
function square(
  o: Container | ShapeObject,
  size: number,
  from = 0,
  line: number | null = null,
): DisplayObject {
  const drawing = new Drawing();
  if (line !== null) {
    drawing.lineStyle({
      width: line,
      color: 0xffff0000,
      startCap: 0,
      endCap: 0,
      join: 0,
      miterLimit: 3,
      noHScale: false,
      noVScale: false,
      pixelHinting: false,
      noClose: false,
      fill: null,
    });
  }

  drawing.beginFill({ type: "solid", color: 0xffff0000 });
  drawing.drawRect(from, from, size, size);
  drawing.endFill();
  o.drawing = drawing;
  return o;
}

const sprite = (size: number, from = 0) => square(new Container(), size, from);
const shape = (size: number, from = 0) => square(new ShapeObject(null), size, from);

function holding(o: DisplayObject, tx: number, ty = 0): Container {
  const holder = new Container();
  o.setMatrix(matrix(tx, ty));
  holder.addChildAt(o, 0);
  return holder;
}

/** The pixels `o` covers across, from the one at `tx` of the draw it stands at, and down where they differ. */
function across(o: DisplayObject, tx = 0, grid = HIGH, old = false): string {
  const box = placedBox(o, holding(o, tx), matrix(0), 1, 0, 0, 1, { grid, old })?.pixels;
  assert.ok(box);
  const [left, top, right, bottom] = box;
  const wide = `${left}..${right}`;
  return left === top && right === bottom ? wide : `${wide}/${top}..${bottom}`;
}

const downTo = (o: DisplayObject, tx = 0, grid = HIGH, old = false) =>
  across(o, tx, grid, old).split("/")[0];

test("an object's own place does not widen its bitmap, its size on Flash's grid does", () => {
  for (const [size, wide, asShape, inOld] of [
    [9, 9, 10, 10],
    [9.1, 9, 10, 10],
    [9.25, 10, 10, 11],
    [9.5, 10, 10, 11],
    [9.75, 10, 11, 11],
    [9.9, 10, 11, 11],
  ]) {
    assert.equal(across(sprite(size)), `0..${wide}`, `a sprite of ${size}`);
    assert.equal(across(shape(size)), `0..${asShape}`, `a Shape of ${size}`);
    assert.equal(across(sprite(size), 0, HIGH, true), `0..${inOld}`, `up to SWF 8, ${size}`);
    assert.equal(downTo(sprite(size), 0.6), `0..${wide}`, `at 0.6, ${size}`);
    assert.equal(downTo(sprite(size), 0.9), `1..${wide + 1}`, `at 0.9, ${size}`);
  }
});

test("a child's place is rounded to the grid, a tie to the even part", () => {
  const places = [0, 0.1, 0.15, 0.35, 0.4, 0.65, 0.9];
  const row = (grid: number, old: boolean, size = 9) =>
    places.map((x) => downTo(holding(sprite(size), x), 0, grid, old)).join(" ");
  assert.equal(row(HIGH, false), "0..9 0..9 0..10 0..10 0..10 0..10 1..10");
  assert.equal(row(HIGH, false, 9.5), "0..10 0..10 0..10 0..10 0..10 0..11 1..11");
  assert.equal(row(MEDIUM, false), "0..9 0..9 0..9 0..10 0..10 0..10 1..10");
  assert.equal(row(LOW, false), "0..9 0..9 0..9 0..9 0..9 1..10 1..10");
  assert.equal(row(HIGH, true), "0..10 0..10 0..11 0..11 0..11 0..11 1..11");
  assert.equal(row(MEDIUM, true), "0..10 0..10 0..10 0..11 0..11 0..11 1..11");
  assert.equal(row(LOW, true), "0..9 0..9 0..9 0..9 0..9 1..10 1..10");
  // Within one at 0.3, each rounded before they add up.
  const twice = places.map((x) => downTo(holding(holding(sprite(9), x), 0.3))).join(" ");
  assert.equal(twice, "0..10 0..10 0..10 0..10 0..10 1..10 1..11");
});

test("a cached child is as one that is not", () => {
  const kept = sprite(9.5);
  kept.cachedAsBitmap = true;
  assert.equal(downTo(holding(kept, 0.4)), "0..10");
  assert.equal(downTo(holding(kept, 0.4), 0, HIGH, true), "0..11");
});

test("a filtered child is as its filters grow its own bitmap", () => {
  const filtered = (o: DisplayObject, filter: object) => {
    o.filters = [filter as never];
    return across(holding(o, 0));
  };

  const blur = { ...filterDefaults("blur"), blurX: 8, blurY: 8, quality: 1 };
  assert.equal(filtered(sprite(9), blur), "-4..13");
  assert.equal(filtered(shape(9), blur), "-4..14");
  const row = {
    ...filterDefaults("convolution"),
    matrixX: 5,
    matrixY: 1,
    matrix: [1, 1, 1, 1, 1],
    divisor: 5,
  };
  assert.equal(filtered(sprite(9), row), "-2..11/0..9");
  // How far a displacement map moves what it draws is not known.
  const holder = holding(sprite(9), 0);
  holder.children[0].filters = [filterDefaults("displacementMap")];
  assert.equal(placedBox(holder, holder, matrix(0), 1, 0, 0, 1, { grid: HIGH, old: false }), null);
});

test("hidden children count, and a mask cuts what it masks", () => {
  const holder = holding(sprite(9), 0);
  const hidden = sprite(9, 5);
  hidden.visible = false;
  holder.addChildAt(hidden, 1);
  assert.equal(across(holder), "0..14");
  const masked = holding(sprite(9), 0);
  const mask = sprite(9.3, 3);
  masked.addChildAt(mask, 1);
  masked.children[0].mask = mask;
  mask.maskOf = masked.children[0];
  assert.equal(across(masked), "3..9");
});

test("a scroll rectangle's edges are rounded to whole pixels, a tie to the even one", () => {
  for (const [edge, wide] of [
    [5.5, 6],
    [6.2, 6],
    [6.5, 6],
    [6.6, 7],
    [7.5, 8],
  ]) {
    const o = sprite(60, -20);
    o.scroll = { xMin: 0, yMin: 0, xMax: edge, yMax: edge };
    assert.equal(across(o), `0..${wide}`, `${edge}`);
  }
});

test("a line past the fills takes its width in whole pixels on every side", () => {
  for (const [width, wide] of [
    [0, "0..9"],
    [0.5, "0..9"],
    [0.6, "-1..10"],
    [1, "-1..10"],
    [1.5, "-1..11"],
    [2.5, "-1..11"],
    [3, "-2..11"],
    [4, "-2..12"],
  ] as const) {
    const o = square(new Container(), 9, 0, width * 20);
    assert.equal(across(o), wide, `a line of ${width}`);
  }
});
