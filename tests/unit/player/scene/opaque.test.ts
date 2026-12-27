// Opaque backgrounds as the view draws them, frame after frame: what fills
// them is Flash's by the player's cases (tests/player/cases/backgrounds.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTENT, Container } from "../../../../packages/player/dist/display/display.js";
import { backgrounds } from "../../../../packages/player/dist/display/displayobject.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import { ownBox } from "../../../../packages/player/dist/display/opaque-box.js";
import { ShapeObject } from "../../../../packages/player/dist/display/shapeobject.js";
import { RenderView } from "../../../../packages/player/dist/scene/view.js";
import { CpuBackend } from "../../../../packages/render/dist/cpu/index.js";

const width = 32;
const height = 8;
const GREEN = 0xff00ff00;
const at = (tx: number, ty = 0) => ({ a: 1, b: 0, c: 0, d: 1, tx, ty });

function rectangle(size: number, color: number): Drawing {
  const d = new Drawing();
  d.beginFill({ type: "solid", color });
  d.drawRect(0, 0, size, 4);
  d.endFill();
  return d;
}

/** A clear rectangle, which only its opaque background, or one it is in, shows. */
function box(size: number): ShapeObject {
  const s = new ShapeObject(null);
  s.drawing = rectangle(size, 0);
  return s;
}

function scene() {
  const backend = new CpuBackend();
  const view = new RenderView({ width, height, backend, checked: true });
  view.background = 0;
  const stage = new Container();
  const sprite = new Container();
  const child = box(4);
  stage.addChildAt(sprite, 0);
  sprite.addChildAt(child, 0);
  /** Its frame's first row of pixels: where the green ones begin and how many there are. */
  const green = (mode?: "midpoint" | "sample") => {
    if (mode) {
      view.renderPositions(stage, mode);
    } else {
      view.render(stage);
    }

    const row = Array.from(backend.takeFrame() ?? []).slice(0, width);
    return [row.indexOf(GREEN), row.filter((pixel) => pixel === GREEN).length];
  };

  return { view, stage, sprite, child, green };
}

test("an opaque background follows what its object holds, frame after frame", (t) => {
  const { view, stage, sprite, child, green } = scene();
  t.after(() => view.destroy());
  // A Shape's box ends half a pixel past what it draws.
  assert.deepEqual(green(), [-1, 0]);
  sprite.setOpaqueBackground(0x00ff00);
  assert.equal(view.unchanged(stage), false);
  assert.deepEqual(green(), [0, 5]);
  assert.equal(view.unchanged(stage), true);
  assert.deepEqual(green(), [0, 5]);

  child.setMatrix(at(8));
  assert.deepEqual(green(), [8, 5]);
  const other = box(2);
  sprite.addChildAt(other, 1);
  assert.deepEqual(green(), [0, 13]);
  other.setMatrix(at(20));
  assert.deepEqual(green(), [8, 15]);
  sprite.removeChild(other);
  assert.deepEqual(green(), [8, 5]);

  // Deeper, and the object itself.
  const inner = new Container();
  sprite.addChildAt(inner, 1);
  inner.addChildAt(other, 0);
  assert.deepEqual(green(), [8, 15]);
  inner.setMatrix(at(-4));
  assert.deepEqual(green(), [8, 11]);
  sprite.setMatrix(at(2));
  assert.deepEqual(green(), [10, 11]);
  other.filters = [{ ...filterDefaults("blur"), blurX: 8, blurY: 8 }];
  other.invalidate(CONTENT);
  assert.ok(green()[1] > 11);

  sprite.setOpaqueBackground(0x0000ff);
  assert.deepEqual(green(), [-1, 0]);
  sprite.setOpaqueBackground(0x00ff00);
  assert.ok(green()[1] > 11);
  sprite.setOpaqueBackground(null);
  assert.equal(view.unchanged(stage), false);
  assert.deepEqual(green(), [-1, 0]);
});

test("two masks that each hold what the other masks end the measuring of a box in one", () => {
  const masks = [new Container(), new Container()];
  const held = new Container();
  const masked = [box(8), box(6)];
  held.addChildAt(masked[0], 0);
  masks[1].addChildAt(held, 0);
  masks[0].addChildAt(masked[1], 0);
  masked[0].setMask(masks[0]);
  masked[1].setMask(masks[1]);
  // As far as the narrower of the two, and a Shape's half a pixel.
  assert.deepEqual(ownBox(held, 0), { xMin: 0, yMin: 0, xMax: 7, yMax: 5 });
});

test("one set again to its colour draws nothing anew", (t) => {
  const { view, stage, sprite, green } = scene();
  t.after(() => view.destroy());
  sprite.setOpaqueBackground(0x00ff00);
  green();
  sprite.setOpaqueBackground(0x00ff00);
  assert.equal(view.unchanged(stage), true);
});

test("halfway between two frames, one is with what it is under, below a blend's layer too", (t) => {
  const { view, stage, sprite, child, green } = scene();
  t.after(() => view.destroy());
  const outer = new Container();
  stage.removeChild(sprite);
  stage.addChildAt(outer, 0);
  outer.addChildAt(sprite, 0);
  sprite.setOpaqueBackground(0x00ff00);
  for (const mode of ["normal", "add"]) {
    sprite.setBlendMode(mode);
    outer.setMatrix(at(0));
    green("sample");
    outer.setMatrix(at(8));
    assert.deepEqual(green("midpoint"), [4, 5], mode);
    assert.deepEqual(green("sample"), [8, 5], mode);
    // Its box is measured where what it holds is to be, not halfway.
    child.setMatrix(at(4));
    assert.deepEqual(green("midpoint"), [12, 5], mode);
    child.setMatrix(at(0));
    green("sample");
  }
});

test("until an object is given one, a blend looks for none in it", (t) => {
  const { view, sprite, child, green } = scene();
  t.after(() => {
    backgrounds.given = true;
    view.destroy();
  });
  let asked = 0;
  Object.defineProperty(child, "opaqueBackground", {
    get() {
      asked++;
      return null;
    },
  });
  sprite.setBlendMode("add");
  backgrounds.given = false;
  green();
  const walked = asked;
  backgrounds.given = true;
  child.invalidate(CONTENT);
  green();
  assert.equal(asked, 2 * walked + 1);
});
