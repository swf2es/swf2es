// What a script's shape test passes over by a container's test bounds, on random lists that move
// between frames and tests: testChecks asks each container passed over in full too, which must
// find nothing there, nor make a picture of anything; and the boxes its containers keep of what
// they hold, which are compared with ones made anew.
//
//   SWF2ES_FUZZ_STEPS=100000 SWF2ES_FUZZ_SEED=3 node --test tests/unit/player/display/test-bounds.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readSwf, type Shape } from "@swf2es/format";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  BitmapObject,
  CONTENT,
  Container,
  type DisplayObject,
  ShapeObject,
  StaticTextObject,
  TRANSFORM,
} from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { apply, toStage } from "../../../../packages/player/dist/display/geometry.js";
import { ShapeMask } from "../../../../packages/player/dist/display/mask-shapes.js";
import {
  pictureDrawn,
  picturesFlushed,
  pictureTaken,
  qualitySet,
  redrawing,
  stageMade,
} from "../../../../packages/player/dist/display/picture.js";
import {
  extentThrough,
  heldThrough,
  ownTwips,
} from "../../../../packages/player/dist/display/reported-bounds.js";
import { hitsPoint } from "../../../../packages/player/dist/display/shape-hits.js";
import { framePassed } from "../../../../packages/player/dist/display/shapeobject.js";
import { testChecks } from "../../../../packages/player/dist/display/test-bounds.js";
import {
  type MorphCharacter,
  readLibrary,
  type ShapeCharacter,
} from "../../../../packages/player/dist/display/timeline.js";
import { probeFont } from "../../../player/cases/common.ts";
import * as w from "../../../swf-writer.ts";
import { numbers, randomCommand } from "./random-drawing.ts";

const STEPS = Number(process.env.SWF2ES_FUZZ_STEPS ?? 60000);
const SEED = Number(process.env.SWF2ES_FUZZ_SEED ?? 1);

/** A SWF's shape 1, whose recorded bounds are less than it draws, and its text 3 in its font 2. */
const library = readLibrary(
  readSwf(
    w.swf({
      width: 100,
      height: 100,
      frameRate: 24,
      frameCount: 1,
      tags: [
        w.shape({
          id: 1,
          bounds: [100, 300, 100, 300],
          fills: [0x305070],
          lines: [{ width: 80, color: 0 }],
          paths: [
            {
              fill1: 1,
              line: 1,
              commands: [
                { move: [0, 0] },
                { curve: [500, -100, 600, 300] },
                { line: [100, 700] },
                { line: [0, 0] },
              ],
            },
          ],
        }),
        probeFont(2),
        w.staticText({
          id: 3,
          bounds: [0, 200, -100, 0],
          matrix: { tx: 100, ty: 200 },
          records: [
            {
              font: 2,
              height: 400,
              color: 0,
              glyphs: [
                [0, 300],
                [1, 300],
                [0, 300],
              ],
            },
          ],
        }),
        w.showFrame(),
        w.end(),
      ],
    }),
  ),
);

const TWIPS = 20;
const image = new BitmapStore(4, 4, true, 0xff336699);
const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** Passes over a container, counted as each asks whether to check itself. */
let passed = 0;
function counting(): () => void {
  const before = testChecks.on;
  Object.defineProperty(testChecks, "on", {
    configurable: true,
    get: () => {
      passed++;
      return true;
    },
  });
  return () => Object.defineProperty(testChecks, "on", { value: before, writable: true });
}

test("a shape test passes over no container in which it would find anything", () => {
  const random = numbers(SEED);
  const below = (n: number) => Math.floor(random() * n);
  const done = counting();
  passed = 0;
  let hits = 0;
  let kept = 0;

  /** A shape somewhere within 130 pixels, its recorded bounds elsewhere. */
  const shaped = (): ShapeCharacter => {
    const drawing = new Drawing();
    const [x, y] = [below(100), below(100)];
    drawing.beginFill({ type: "solid", color: 0xff112233 });
    switch (below(3)) {
      case 0:
        for (let k = 0; k < 12; k++) {
          randomCommand(drawing, random);
        }

        break;
      case 1:
        drawing.drawRect(x, y, 5 + below(25), 5 + below(25));
        break;
      default:
        drawing.beginFill({ type: "image", image, matrix, repeat: true, smooth: false });
        drawing.drawTriangles([x, y, x + 30, y, x, y + 30], null, [0, 0, 1, 0, 0, 1], 0);
    }

    const [xMin, yMin] = [below(2000), below(2000)];
    const bounds = { xMin, yMin, xMax: xMin + 400, yMax: yMin + 400 };
    return {
      type: "shape",
      id: 9,
      shape: { bounds, edgeBounds: null },
      layers: drawing.layers,
      mask: squareMask(x, y, 30),
    };
  };
  const blends = new Map(Array.from({ length: 4 }, (_, ratio) => [ratio, shaped()] as const));
  const morphs = [0, 1].map(
    () =>
      ({
        type: "morph",
        id: 8,
        morph: {
          startBounds: { xMin: 0, yMin: 0, xMax: 400, yMax: 400 },
          startEdgeBounds: null,
        },
        blends,
        bitmap: () => null,
      }) as unknown as MorphCharacter,
  );

  const place = (o: DisplayObject, far: number) => {
    const turned = below(4) === 0;
    const a = turned ? random() * 2 - 1 : below(6) === 0 ? 0.5 + random() : 1;
    const b = turned ? random() * 2 - 1 : 0;
    o.moving();
    // Off the stage at times, where it is drawn in no picture.
    const off = below(10) === 0 ? 300 : 0;
    o.setMatrix({ a, b, c: -b, d: a, tx: below(far) - far / 4 + off, ty: below(far) - far / 4 });
    o.invalidate(TRANSFORM);
  };
  const leaf = (): DisplayObject => {
    switch (below(8)) {
      case 0:
        return new BitmapObject(new BitmapStore(1 + below(40), 1 + below(40), true, 0));
      case 1:
        return new ShapeObject(library.characters.get(1) as ShapeCharacter);
      case 2:
        return new ShapeObject(shaped());
      case 3:
      case 5:
        return ShapeObject.ofMorph(morphs[0]);
      case 4: {
        const text = library.characters.get(3);
        assert.ok(text?.type === "static");
        return new StaticTextObject(text, library.characters);
      }

      default: {
        const o = new Container();
        o.drawing = new Drawing();
        for (let k = 0; k < 8; k++) {
          randomCommand(o.drawing, random);
        }

        return o;
      }
    }
  };

  let stage = new Container();
  let root = new Container();
  let groups: Container[] = [];
  let all: DisplayObject[] = [];
  const add = (o: DisplayObject, to: Container) => {
    place(o, o instanceof Container && !o.drawing ? 160 : 60);
    to.addChildAt(o, below(to.children.length + 1));
  };
  const made = () => {
    stage = new Container();
    stageMade(stage, { xMin: 0, yMin: 0, xMax: 200, yMax: 200 }, below(6) === 0);
    root = new Container();
    root.loaderInfo = {} as never;
    stage.addChildAt(root, 0);
    groups = [root];
    all = [root];
    for (let i = 0; i < 9; i++) {
      const group = new Container();
      add(group, groups[below(groups.length)]);
      groups.push(group);
      all.push(group);
    }

    for (let i = 0; i < 24; i++) {
      const o = leaf();
      add(o, groups[below(groups.length)]);
      all.push(o);
    }
  };

  // As a script reads it: the boxes its containers keep are checked against ones made anew.
  const measured = (o: DisplayObject) => {
    const asked = passed;
    heldThrough(o, o.matrix);
    ownTwips(o, below(3) > 0);
    // As far down through a matrix that differs across alone, whose box is made anew after.
    const m = { ...o.matrix, a: random(), c: random() };
    const down = extentThrough(o, m, false);
    const r = heldThrough(o, m);
    assert.equal(down, r === null ? 0 : r.yMax - r.yMin);
    kept += passed - asked;
    passed = asked;
  };
  const change = (o: DisplayObject) => {
    // A MorphShape's ratio mostly: it is blended when first asked for.
    switch (o instanceof ShapeObject && o.morph && below(2) ? 5 : below(14)) {
      case 0:
        o.setVisible(!o.visible);
        break;
      case 1: {
        const other = all[below(all.length)];
        const none = o.mask || o === root || other === root || o === other || below(2);
        o.setMask(none ? null : other);
        break;
      }

      case 2:
        o.clipDepth = o.clipDepth > 0 || o === root || below(2) ? 0 : 1 + below(20);
        o.invalidate(TRANSFORM);
        break;
      case 3:
        o.scroll =
          o.scroll || o === root
            ? null
            : { xMin: below(30), yMin: below(30), xMax: 30 + below(60), yMax: 30 + below(60) };
        o.invalidate(TRANSFORM);
        break;
      case 4:
        if (o.space) {
          o.setMatrix({ ...o.matrix });
        } else if (o !== root && below(4) === 0) {
          o.set3D("rotationY", below(80));
        }

        break;
      case 5:
        if (o instanceof ShapeObject && o.morph) {
          o.takeMorph(morphs[below(2)]);
          o.ratio = below(4);
          o.invalidate(CONTENT);
        } else if (o instanceof ShapeObject) {
          o.takeShape(shaped());
          o.invalidate(CONTENT);
        }

        break;
      case 6:
        if (o.drawing) {
          redrawing(o, o.drawing);
          randomCommand(o.drawing, random);
          o.invalidate(CONTENT);
        }

        break;
      case 7: {
        const to = groups[below(groups.length)];
        if (o !== root && !o.encloses(to)) {
          o.parent?.removeChild(o);
          to.addChildAt(o, below(to.children.length + 1));
        }

        break;
      }

      case 8:
        if (o instanceof BitmapObject) {
          o.store?.dispose();
          o.store = new BitmapStore(1 + below(40), 1 + below(40), true, 0);
        }

        break;
      case 9:
        pictureTaken(o);
        break;
      default:
        place(o, o instanceof Container && !o.drawing ? 160 : 60);
    }
  };

  try {
    made();
    for (let i = 0; i < STEPS; i++) {
      const kind = below(20);
      if (kind < 9) {
        const o = all[below(all.length)];
        // Where one of them is, mostly, or was before it moved.
        const [x, y] = below(4)
          ? apply(toStage(o, root), below(50), below(50))
          : [below(240) - 20, below(240) - 20];
        const tested = below(3) ? groups[below(3) ? 0 : below(groups.length)] : (o.parent ?? o);
        if (hitsPoint(tested, x, y, true, below(3) ? root : stage)) {
          hits++;
        }
      } else if (kind < 11) {
        change(all[below(all.length)]);
        measured(all[below(all.length)]);
      } else if (kind === 11 && below(4) === 0) {
        if (below(2)) {
          picturesFlushed();
        } else {
          qualitySet(below(4) === 0);
        }
      } else if (kind === 12 && below(20) === 0) {
        made();
      } else if (kind > 12) {
        pictureDrawn(stage);
        if (below(3)) {
          framePassed();
        }
      }
    }
  } finally {
    done();
  }

  assert.ok(passed > STEPS / 20, `${passed} passed over`);
  assert.ok(hits > STEPS / 100, `${hits} hits`);
  assert.ok(kept > STEPS / 50, `${kept} boxes kept`);
});

test("what is in a container keeps boxes only where its matrix was asked for before", () => {
  const leaf = new Container();
  leaf.addChildAt(new ShapeObject(square(0, 0, 20)), 0);
  const inner = new Container();
  inner.addChildAt(leaf, 0);
  const other = new Container();
  other.addChildAt(new ShapeObject(square(40, 0, 20)), 0);
  const outer = new Container();
  outer.addChildAt(inner, 0);
  outer.addChildAt(other, 1);
  const placed = (o: DisplayObject, degrees: number, tx = 0) => {
    const r = (degrees * Math.PI) / 180;
    o.setMatrix({ a: Math.cos(r), b: Math.sin(r), c: -Math.sin(r), d: Math.cos(r), tx, ty: 0 });
    o.invalidate(TRANSFORM);
  };
  const width = () => Math.round(extentThrough(outer, outer.matrix, true) / TWIPS);
  const boxes = () => [outer, inner, leaf, other].map((o) => o.heldBoxes ?? []);
  // One that has only the matrix noted on it was made at no time.
  const kept = () => boxes().map((all) => all.filter((box) => box.at > 0).length);

  // Turned before each read, as a matrix that never returns.
  for (let i = 0; i < 20; i++) {
    placed(outer, i * 7);
    width();
  }

  assert.deepEqual(kept(), [4, 0, 0, 0]);
  assert.deepEqual(
    boxes().map((all) => all.length),
    [4, 0, 0, 0],
  );

  // Asked for again as a part of it has moved: at every depth, but for the part, until that rests.
  placed(outer, 0);
  assert.equal(width(), 60);
  placed(leaf, 0, -10);
  assert.equal(width(), 70);
  assert.deepEqual(kept(), [4, 1, 0, 1]);
  placed(leaf, 0, -20);
  assert.equal(width(), 80);
  assert.deepEqual(kept(), [4, 1, 1, 1]);

  // A part that turns on each time has its last two matrices noted, and no more.
  for (let i = 0; i < 20; i++) {
    placed(inner, 1 + i * 7);
    width();
  }

  assert.deepEqual(kept(), [4, 1, 1, 1]);
  assert.deepEqual(
    boxes().map((all) => all.length),
    [4, 3, 1, 1],
  );

  // One that swings between two is found at them again, and what is in it with it.
  for (let i = 0; i < 4; i++) {
    placed(inner, i % 2 === 0 ? 5 : -5);
    width();
  }

  assert.deepEqual(kept(), [4, 3, 3, 1]);
});

/** A square of `size` at (x, y) whose SWF recorded its bounds at `recorded` across. */
function square(x: number, y: number, size: number, recorded = x): ShapeCharacter {
  const drawing = new Drawing();
  drawing.beginFill({ type: "solid", color: 0xff112233 });
  drawing.drawRect(x, y, size, size);
  const bounds = {
    xMin: recorded * 20,
    yMin: y * 20,
    xMax: (recorded + size) * 20,
    yMax: (y + size) * 20,
  };
  return {
    type: "shape",
    id: 9,
    shape: { bounds, edgeBounds: null },
    layers: drawing.layers,
    mask: squareMask(x, y, size),
  };
}

/** A mask that covers a square of `size` at (x, y). */
function squareMask(x: number, y: number, size: number): ShapeMask {
  const line = (dx: number, dy: number) => ({ type: "line" as const, dx: dx * 20, dy: dy * 20 });
  const moveTo = { x: x * 20, y: y * 20 };
  const shape: Shape = {
    id: 9,
    bounds: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
    edgeBounds: null,
    fills: [{ type: "solid", color: 0xff112233 }],
    lines: [],
    records: [
      { type: "style", moveTo, fill0: null, fill1: 1, line: null, styles: null },
      line(size, 0),
      line(0, size),
      line(-size, 0),
      line(0, -size),
    ],
    nonZero: false,
    strokes: null,
    truncated: false,
  };
  return new ShapeMask({ read: () => shape, used: () => {} });
}

/** A stage with a root in it, and in that `child`. */
function staged(child: DisplayObject): { stage: Container; root: Container } {
  const stage = new Container();
  stageMade(stage, { xMin: 0, yMin: 0, xMax: 200, yMax: 200 }, false);
  const root = new Container();
  root.loaderInfo = {} as never;
  stage.addChildAt(root, 0);
  root.addChildAt(child, 0);
  return { stage, root };
}

test("a container is passed over by the blend its MorphShape is to be drawn as, not its last", () => {
  const blends = new Map([
    [0, square(0, 0, 20)],
    [1, square(100, 0, 20, 160)],
  ]);
  const fields = { type: "morph", id: 8, morph: {}, blends, bitmap: () => null };
  const morph = fields as unknown as MorphCharacter;
  const o = ShapeObject.ofMorph(morph);
  const { stage, root } = staged(o);
  // Pictures an updateAfterEvent draws, which pass no frame, after which it would be blended.
  const drawn = () => {
    for (let i = 0; i < 4; i++) {
      pictureDrawn(stage);
    }
  };
  const place = (tx: number) => {
    root.moving();
    root.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx, ty: 0 });
    root.invalidate(TRANSFORM);
  };
  const checks = testChecks.on;
  testChecks.on = true;
  try {
    drawn();
    assert.equal(hitsPoint(root, 10, 10, true, stage), true);
    assert.equal(hitsPoint(root, 110, 10, true, stage), false);

    o.takeMorph(morph);
    o.ratio = 1;
    o.invalidate(CONTENT);
    drawn();
    assert.equal(hitsPoint(root, 110, 10, true, stage), true);
    assert.equal(hitsPoint(root, 10, 10, true, stage), false);

    // Brought onto the stage, a test in its recorded bounds alone makes a picture of it.
    place(500);
    drawn();
    place(0);
    assert.equal(hitsPoint(root, 170, 10, true, stage), false);
  } finally {
    testChecks.on = checks;
  }
});

test("a container is met by half the width of a line in it", () => {
  const drawing = new Drawing();
  drawing.lineStyle({
    width: 40 * 20,
    color: 0xff112233,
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
  drawing.moveTo(50, 50);
  drawing.lineTo(100, 50);
  // Its SWF recorded its bounds elsewhere.
  const shape = { ...square(0, 0, 5), layers: drawing.layers };
  const { stage, root } = staged(new ShapeObject(shape));
  pictureDrawn(stage);
  pictureDrawn(stage);
  assert.equal(hitsPoint(root, 75, 67, true, stage), true);
  assert.equal(hitsPoint(root, 75, 75, true, stage), false);
});

test("a container moved again since a test found it is asked where that found it, as before", () => {
  const checks = testChecks.on;
  testChecks.on = true;
  try {
    // Off the stage as it was last drawn; or taken off the list, and put on it again.
    for (const again of [false, true]) {
      const group = new Container();
      group.addChildAt(new ShapeObject(square(-20, -20, 40)), 0);
      const { stage, root } = staged(group);
      // Turned by an eighth: its box on the stage has corners that it does not reach.
      const k = Math.SQRT1_2;
      const at = (tx: number, ty: number) => {
        group.moving();
        group.setMatrix({ a: k, b: k, c: -k, d: k, tx, ty });
        group.invalidate(TRANSFORM);
      };
      at(400, 100);
      for (let i = 0; i < 4; i++) {
        pictureDrawn(stage);
      }

      if (again) {
        root.removeChild(group);
        root.addChildAt(group, 0);
      }

      at(100, 100);
      assert.equal(hitsPoint(group, 100, 100, true, root), true);
      // By now the point is in its box alone, but a picture was made of it where it was.
      at(120, 120);
      assert.equal(hitsPoint(group, 100, 100, true, root), true, again ? "again" : "moved");
      assert.equal(hitsPoint(group, 90, 90, true, root), false, "out of its box");
    }
  } finally {
    testChecks.on = checks;
  }
});
