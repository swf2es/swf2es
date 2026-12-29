// What a SWF's shape covers and is hit by as a mask, held to what Flash Player 32 and adl draw and
// answer of the same shapes (the shape-masks cases hold the pictures).
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { readSwf } from "@swf2es/format";
import { Container, ShapeObject } from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { stageMade } from "../../../../packages/player/dist/display/picture.js";
import { hitsPoint } from "../../../../packages/player/dist/display/shape-hits.js";
import { framePassed } from "../../../../packages/player/dist/display/shapeobject.js";
import {
  flatten,
  type ShapeLayer,
  windingAt,
} from "../../../../packages/player/dist/display/shapes.js";
import {
  PATHS_IDLE_MS,
  shapesHoldingPaths,
} from "../../../../packages/player/dist/display/tag-shapes.js";
import { readLibrary } from "../../../../packages/player/dist/display/timeline.js";
import * as w from "../../../swf-writer.ts";

mock.timers.enable({ apis: ["Date"], now: Date.now() });

const UPRIGHT = { a: 1, b: 0, c: 0, d: 1 };

type Side = { fill0?: number; fill1: number; points: [number, number][] };

/** A shape of 40 by 14 pixels, its sides drawn from point to point. */
function shapeOf(sides: Side[], nonZero = false): ShapeObject {
  const tag = w.shape({
    id: 1,
    version: nonZero ? 4 : 3,
    nonZero,
    bounds: [0, 800, 0, 280],
    fills: [0xff112233, 0xff445566],
    paths: sides.map(({ fill0, fill1, points }) => ({
      fill0,
      fill1,
      commands: points.map(([x, y], i) =>
        i === 0 ? { move: [x * 20, y * 20] } : { line: [x * 20, y * 20] },
      ),
    })),
  });
  const bytes = w.swf({ version: 15, width: 40, height: 14, frameCount: 1, tags: [tag, w.end()] });
  const shape = readLibrary(readSwf(bytes)).characters.get(1);
  assert.ok(shape?.type === "shape");
  return new ShapeObject(shape);
}

function box(x: number, y: number, width: number, height: number, back = false) {
  const points: [number, number][] = [
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
    [x, y],
  ];
  return back ? points.reverse() : points;
}

const outer = box(2, 2, 12, 8);
const inner = box(5, 4, 6, 4);
const nested: Side[] = [
  { fill1: 1, points: outer },
  { fill1: 1, points: inner },
];
const both: Side[] = [{ fill0: 1, fill1: 1, points: outer }];
const turnedBack: Side[] = [nested[0], { fill1: 1, points: box(5, 4, 6, 4, true) }];
/** Two fills side by side, each drawn from the top of the side they share to its foot. */
const seam: Side[] = [
  {
    fill0: 1,
    fill1: 0,
    points: [
      [8, 2],
      [2, 2],
      [2, 10],
      [8, 10],
    ],
  },
  {
    fill0: 1,
    fill1: 2,
    points: [
      [8, 10],
      [8, 2],
    ],
  },
  {
    fill0: 0,
    fill1: 2,
    points: [
      [8, 2],
      [14, 2],
      [14, 10],
      [8, 10],
    ],
  },
];

/** The points half way down each of `across` pixels that `layer` covers, by its fills' own rule. */
function covered(layer: ShapeLayer, across = 40, y = 6): string {
  let out = "";
  for (let x = 0; x < across; x++) {
    const inside = layer.fills.some(({ contours, winding }) => {
      let turns = 0;
      for (const contour of contours) {
        turns += windingAt(flatten(contour), x + 0.5, y + 0.5);
      }

      return winding === "nonZero" ? turns !== 0 : turns % 2 !== 0;
    });
    out += inside ? "#" : ".";
  }

  return out;
}

/** As Flash's: a clip of 28 by 14 masked by `mask`, tested along the middle of its mask. */
function hits(mask: Container | ShapeObject, layered = false): string {
  const stage = new Container();
  stageMade(stage, { xMin: 0, yMin: 0, xMax: 200, yMax: 200 }, false);
  const root = new Container();
  root.loaderInfo = {} as never;
  stage.addChildAt(root, 0);
  const clip = new Container();
  root.addChildAt(clip, 0);
  const panel = new ShapeObject(null);
  panel.drawing = new Drawing();
  panel.drawing.beginFill({ type: "solid", color: 0xff1090d0 });
  panel.drawing.drawRect(0, 0, 28, 14);
  clip.addChildAt(mask, 0);
  clip.addChildAt(panel, 1);
  if (layered) {
    [mask.depth, mask.clipDepth, panel.depth] = [1, 2, 2];
  } else {
    panel.setMask(mask);
  }

  let out = "";
  for (let x = 0; x < 32; x++) {
    out += hitsPoint(clip, x, 6, true, stage) ? "h" : ".";
  }

  return out;
}

function sprite(...children: (Container | ShapeObject)[]): Container {
  const container = new Container();
  for (const [i, child] of children.entries()) {
    container.addChildAt(child, i);
  }

  return container;
}

const maskOf = (sides: Side[], nonZero = false) => {
  const shape = shapeOf(sides, nonZero).shape;
  assert.ok(shape);
  return shape.mask;
};

test("a mask's shape covers by the sum of its edges, and by itself as it is drawn", () => {
  const summed = (sides: Side[]) => covered(maskOf(sides).summed(UPRIGHT), 16);
  const alone = (sides: Side[]) => covered(maskOf(sides).alone(), 16);
  assert.equal(summed(nested), "..############..");
  assert.equal(alone(nested), "..###......###..");
  assert.equal(summed(both), "..############..");
  assert.equal(alone(both), "................");
  assert.equal(summed(turnedBack), "..###......###..");
  assert.equal(alone(turnedBack), "..###......###..");

  // The side its fill is on makes no difference to a sum, nor does which fill it is.
  assert.equal(summed([nested[0], { fill0: 2, fill1: 0, points: inner }]), "..############..");
  // A mask layer by itself has its fills as one, where the two overlap in none.
  const over: Side[] = [nested[0], { fill1: 2, points: box(8, 2, 12, 8) }];
  assert.equal(covered(maskOf(over).alone(), 24), "..######......######....");
  assert.equal(covered(maskOf(over).summed(UPRIGHT), 24), "..##################....");
  // Its shape's own winding holds there too.
  assert.equal(covered(maskOf(nested, true).alone(), 16), "..############..");
});

test("edges that do not join cover on to the screen's right, however the shape is turned", () => {
  const mask = maskOf(seam);
  const open = covered(mask.summed(UPRIGHT));
  // The left square, its side with the right one, and on: Flash's own picture of it.
  assert.equal(open.slice(14), "#".repeat(26));
  // Mirrored, the screen's right is the shape's left.
  assert.equal(covered(mask.summed({ a: -1, b: 0, c: 0, d: 1 })).slice(0, 2), "##");
  assert.equal(covered(mask.summed({ a: -1, b: 0, c: 0, d: 1 })).slice(14), ".".repeat(26));

  // A quarter turn makes the side they share lie along the screen, where it is missed by none.
  for (const m of [
    { a: 0, b: -1, c: 1, d: 0 },
    { a: 0, b: 1, c: -1, d: 0 },
  ]) {
    const turned = mask.summed(m);
    assert.equal(covered(turned, 16), "..############..");
    assert.equal(covered(turned, 16, 1), ".".repeat(16));
    assert.equal(covered(turned, 16, 12), ".".repeat(16));
  }

  // It goes on past any bitmap.
  const far = (layer: ShapeLayer) => Math.max(...layer.fills[0].contours.flat());
  assert.ok(far(mask.summed(UPRIGHT)) >= 16384);
  assert.ok(far(mask.summed({ a: 0.01, b: 0, c: 0, d: 0.01 })) * 0.01 >= 16384);
});

test("a mask's layer stays the same as it moves and scales, and as its paths are let go of", () => {
  const joined = maskOf(nested);
  const layer = joined.summed(UPRIGHT);
  assert.equal(joined.summed({ a: 0, b: 2, c: -2, d: 0 }), layer);
  const open = maskOf(seam);
  const right = open.summed(UPRIGHT);
  assert.equal(open.summed({ a: 1.2, b: 0, c: 0.3, d: 1.1 }), open.summed(UPRIGHT));
  const left = open.summed({ a: -1, b: 0, c: 0, d: 1 });
  assert.notEqual(left, right);
  assert.equal(open.summed(UPRIGHT), right);

  const contours = right.fills[0].contours;
  mock.timers.tick(PATHS_IDLE_MS + 1000);
  framePassed();
  assert.equal(shapesHoldingPaths(), 0);
  assert.equal(open.summed(UPRIGHT), right);
  assert.notEqual(right.fills[0].contours, contours);
  assert.deepEqual(right.fills[0].contours, contours);
  assert.equal(joined.summed(UPRIGHT), layer);
  assert.equal(covered(layer, 16), "..############..");
});

test("a shape test goes by the turns of the edges with a fill on one side", () => {
  const ring = "...hhh......hhh.................";
  const whole = "...hhhhhhhhhhhh.................";
  const none = ".".repeat(32);
  for (const layered of [false, true]) {
    assert.equal(hits(sprite(shapeOf(nested)), layered), whole);
    assert.equal(hits(sprite(shapeOf(both)), layered), none);
    assert.equal(hits(sprite(shapeOf(turnedBack)), layered), ring);
    // A layer by itself is hit in the hole it leaves.
    assert.equal(hits(shapeOf(nested), layered), whole);
  }

  // What does not join is hit on to the left, as far as what is masked goes.
  assert.equal(hits(sprite(shapeOf(seam))), ".hhhhhhhhhhhhhh.................");
  const mirrored = shapeOf(seam);
  mirrored.matrix = { a: -1, b: 0, c: 0, d: 1, tx: 30, ty: 0 };
  assert.equal(hits(sprite(mirrored)), ".hhhhhhhhhhhhhhhhhhhhhhhhhhhh...");
});

test("a shape test sums the turns of all in a mask", () => {
  const long = (back: boolean) => shapeOf([{ fill1: 1, points: box(8, 4, 12, 4, back) }]);
  const first = () => shapeOf([nested[0]]);
  assert.equal(hits(sprite(first(), long(false))), "...hhhhhhhhhhhhhhhhhh...........");
  assert.equal(hits(sprite(first(), long(true))), "...hhhhhh......hhhhhh...........");

  // One mirrored turns the other way; in a sprite of its own, hidden, it counts as well.
  const mirrored = long(false);
  mirrored.matrix = { a: -1, b: 0, c: 0, d: 1, tx: 28, ty: 0 };
  const inside = sprite(mirrored);
  inside.setVisible(false);
  assert.equal(hits(sprite(first(), inside)), "...hhhhhh......hhhhhh...........");
});
