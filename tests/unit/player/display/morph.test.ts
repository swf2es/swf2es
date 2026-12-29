// A morph shape blended at a ratio, a MorphShape taking its ratio on as it is drawn, and the
// start bounds scripts are told of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShapeRecord } from "../../../../packages/format/dist/index.js";
import { readMorphShape, readPlace, readSwf } from "../../../../packages/format/dist/index.js";
import { bounds } from "../../../../packages/player/dist/display/bounds.js";
import { Container } from "../../../../packages/player/dist/display/container.js";
import { ShapeObject } from "../../../../packages/player/dist/display/display.js";
import { CLEAN, CONTENT } from "../../../../packages/player/dist/display/displayobject.js";
import { blend, morphAt } from "../../../../packages/player/dist/display/morph.js";
import { Places } from "../../../../packages/player/dist/display/places.js";
import { pointerHits } from "../../../../packages/player/dist/display/pointer-hits.js";
import { reportedBounds } from "../../../../packages/player/dist/display/reported-bounds.js";
import { hitsPoint } from "../../../../packages/player/dist/display/shape-hits.js";
import { framePassed } from "../../../../packages/player/dist/display/shapeobject.js";
import type { MorphCharacter } from "../../../../packages/player/dist/display/timeline.js";
import { syncHidden } from "../../../../packages/player/dist/scene/hidden.js";
import * as w from "../../../swf-writer.ts";

// A square whose top and left sides bend into curves, red to blue, its
// path filled on both sides.
const tag = w.morphShape({
  id: 1,
  startBounds: [0, 1200, 0, 1200],
  endBounds: [-200, 1400, -200, 1400],
  fills: [
    { start: 0xffff0000, end: 0xff0000ff },
    { start: 0xff00ff00, end: 0xff00ff00 },
  ],
  start: [
    {
      fill0: 1,
      fill1: 2,
      commands: [
        { move: [0, 0] },
        { line: [1200, 0] },
        { line: [1200, 1200] },
        { line: [0, 1200] },
        { line: [0, 0] },
      ],
    },
  ],
  end: [
    [
      { move: [600, -200] },
      { curve: [1400, -200, 1400, 600] },
      { line: [600, 1400] },
      { curve: [-200, 1400, -200, 600] },
      { line: [600, -200] },
    ],
  ],
});

function character(): MorphCharacter {
  const swf = readSwf(
    w.swf({ width: 100, height: 100, frameRate: 12, frameCount: 1, tags: [tag] }),
  );
  const t = swf.tags[0];
  const morph = readMorphShape(swf.bytes, t.code, t.offset, t.length);
  return { type: "morph", id: 1, morph, blends: new Map(), bitmap: () => null };
}

/** Where each record leaves the pen. */
function pens(records: ShapeRecord[]): [number, number][] {
  let x = 0;
  let y = 0;
  return records.map((r) => {
    if (r.type === "style") {
      x = r.moveTo?.x ?? x;
      y = r.moveTo?.y ?? y;
    } else if (r.type === "line") {
      x += r.dx;
      y += r.dy;
    } else {
      x += r.cx + r.ax;
      y += r.cy + r.ay;
    }

    return [x, y];
  });
}

test("a morph blends to its start and its end, a straight edge paired with a curve as a curve", () => {
  const c = character();
  const start = blend(c.morph, 0);
  assert.deepEqual(pens(start.records), [
    [0, 0],
    [1200, 0],
    [1200, 1200],
    [0, 1200],
    [0, 0],
  ]);
  assert.deepEqual(start.records[1], { type: "curve", cx: 600, cy: 0, ax: 600, ay: 0 });
  assert.deepEqual(start.fills[0], { type: "solid", color: 0xffff0000 });

  const end = blend(c.morph, 1);
  assert.deepEqual(end.records.slice(1), c.morph.end.slice(1));
  assert.deepEqual(end.fills[0], { type: "solid", color: 0xff0000ff });
  assert.deepEqual(end.bounds, { xMin: -200, xMax: 1400, yMin: -200, yMax: 1400 });
});

test("a blend's points are whole twips, its paths stay closed and keep both their fills", () => {
  const c = character();
  const half = blend(c.morph, 21845 / 65535);
  const at = pens(half.records);
  assert.deepEqual(at[0], at[at.length - 1]);
  for (const [x, y] of at) {
    assert.ok(Number.isInteger(x) && Number.isInteger(y));
  }

  const style = half.records[0];
  assert.equal(style.type === "style" && style.fill0, 1);
  assert.equal(style.type === "style" && style.fill1, 2);
});

test("a blend's shape keeps its bounds alone, drawn into layers once, and is kept for its ratio", () => {
  const c = character();
  const half = morphAt(c, 21845);
  assert.deepEqual(Object.keys(half.shape).sort(), ["bounds", "edgeBounds"]);
  assert.ok(half.layers.length > 0);
  assert.equal(morphAt(c, 21845), half);
});

test("a morph starts with its 64 latest blends, the one asked for again among them", () => {
  const c = character();
  const first = morphAt(c, 0);
  for (let ratio = 1; ratio < 64; ratio++) {
    morphAt(c, ratio);
  }

  assert.equal(morphAt(c, 0), first);
  morphAt(c, 100);
  assert.equal(c.blends.size, 64);
  assert.equal(c.blends.has(1), false);
  assert.equal(morphAt(c, 0), first);
});

test("a looping morph grows to keep its ratios after they return following eviction", () => {
  for (const length of [96, 256]) {
    const c = character();
    for (let frame = 0; frame < length * 3; frame++) {
      morphAt(c, frame % length);
    }

    assert.equal(c.blends.size, length);
    const shapes = new Map(c.blends);
    for (let ratio = 0; ratio < length; ratio++) {
      assert.equal(morphAt(c, ratio), shapes.get(ratio));
    }
  }
});

test("fresh morph ratios keep 64 blends, and a growing loop keeps at most 256", () => {
  const c = character();
  for (let ratio = 0; ratio < 1024; ratio++) {
    morphAt(c, ratio);
  }

  assert.equal(c.blends.size, 64);
  for (let frame = 0; frame < 300 * 4; frame++) {
    morphAt(c, frame % 300);
  }

  assert.equal(c.blends.size, 256);
});

test("clearing a morph's blends resets its growth history", () => {
  const c = character();
  for (let frame = 0; frame < 256 * 3; frame++) {
    morphAt(c, frame % 256);
  }

  c.blends.clear();
  for (let ratio = 1000; ratio < 1100; ratio++) {
    morphAt(c, ratio);
  }

  assert.equal(c.blends.size, 64);
});

/** A PlaceObject2 moving depth 1 to `ratio`, as record 0 of its places. */
function ratioPlace(ratio: number): Places {
  const swf = readSwf(
    w.swf({
      width: 100,
      height: 100,
      frameRate: 12,
      frameCount: 1,
      tags: [w.place({ depth: 1, move: true, ratio })],
    }),
  );
  const places = new Places();
  places.add(readPlace(swf.bytes, swf.tags[0]));
  return places;
}

test("a MorphShape blends at its first place's ratio, and blends a later one's once a frame passes", () => {
  const c = character();
  const shape = ShapeObject.ofMorph(c);
  shape.applyPlace(ratioPlace(65535), 0);
  assert.equal(shape.shape, morphAt(c, 65535));
  assert.equal(shape.blending, false);

  shape.applyPlace(ratioPlace(30000), 0);
  assert.equal(shape.shape, morphAt(c, 65535));
  assert.equal(shape.blending, true);

  // A script's draw blends it, and it is blending still until the frame passes.
  assert.equal(shape.drawn(), morphAt(c, 30000));
  assert.equal(shape.blending, true);

  framePassed();
  assert.equal(shape.blending, false);

  // Placed away and back within a frame, it is at the ratio the frame began with.
  shape.applyPlace(ratioPlace(1000), 0);
  shape.applyPlace(ratioPlace(30000), 0);
  assert.equal(shape.blending, false);
});

test("a script's shape test misses a blending MorphShape, the pointer's meets its last blend", () => {
  const c = character();
  const root = new Container();
  root.loaderInfo = {} as never;
  const shape = ShapeObject.ofMorph(c);
  root.addChildAt(shape, 0);
  shape.applyPlace(ratioPlace(0), 0);
  framePassed();
  shape.applyPlace(ratioPlace(65535), 0);
  // Sampled an eighth of a pixel from the point: in the start, outside the end.
  const scripts = () => hitsPoint(shape, 57.5, 57.5, true, root);
  const pointers = () => pointerHits(shape, 57.5, 57.5, root, "HIGH", "shown");

  assert.equal(scripts(), false);
  assert.equal(pointers(), true);

  framePassed();
  assert.equal(scripts(), false);
  assert.equal(pointers(), false);
  assert.equal(hitsPoint(shape, 30, 30, true, root), true);
});

test("scripts are told a MorphShape's start bounds, in a container too, whatever blend it draws", () => {
  const c = character();
  const clip = new Container();
  const shape = ShapeObject.ofMorph(c);
  clip.addChildAt(shape, 0);
  shape.applyPlace(ratioPlace(65535), 0);
  const start = { xMin: 0, yMin: 0, xMax: 60, yMax: 60 };

  assert.deepEqual(reportedBounds(shape, true), start);
  assert.deepEqual(reportedBounds(clip, true), start);
  assert.deepEqual(bounds(clip, true), { xMin: -10, yMin: -10, xMax: 70, yMax: 70 });
});

test("a MorphShape swapped to a shape and back to its morph at the same ratio draws the morph", async () => {
  const { Player } = await import("../../../../packages/player/dist/player.js");
  const square = w.shape({
    id: 2,
    bounds: [0, 200, 0, 200],
    fills: [0x00ff00],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [200, 0] },
          { line: [200, 200] },
          { line: [0, 200] },
          { line: [0, 0] },
        ],
      },
    ],
  });
  const player = new Player(
    w.swf({
      width: 100,
      height: 100,
      frameRate: 12,
      frameCount: 3,
      tags: [
        tag,
        square,
        w.place({ depth: 1, character: 1, ratio: 30000 }),
        w.showFrame(),
        w.place({ depth: 1, move: true, character: 2 }),
        w.showFrame(),
        w.place({ depth: 1, move: true, character: 1 }),
        w.showFrame(),
        w.end(),
      ],
    }),
  );
  const drawn = () => (player.root.depths.get(1) as InstanceType<typeof ShapeObject>).drawn();
  assert.equal(drawn()?.id, 1);

  player.tick();
  assert.equal(drawn()?.id, 2);

  player.tick();
  const shape = drawn();
  assert.equal(shape?.id, 1);
  const morph = (player.root.depths.get(1) as InstanceType<typeof ShapeObject>).morph;
  assert.ok(morph);
  assert.equal(shape, morphAt(morph, 30000));
});

for (const snapshotting of [false, true]) {
  test(`hidden morph cleanup refreshes bounds, snapshotting=${snapshotting}`, () => {
    const c = character();
    const root = new Container();
    const nested = new Container();
    const shape = ShapeObject.ofMorph(c);
    root.addChildAt(nested, 0);
    nested.addChildAt(shape, 0);
    shape.ratio = 65535;
    shape.invalidate(CONTENT);
    const flags = [root.dirty, nested.dirty, shape.dirty];
    assert.equal(shape.shape, morphAt(c, 0));

    syncHidden(root, snapshotting);

    assert.equal(shape.shape, morphAt(c, 65535));
    assert.deepEqual(shape.shape?.shape.bounds, c.morph.endBounds);
    assert.deepEqual(
      [root.dirty, nested.dirty, shape.dirty],
      snapshotting ? flags : [CLEAN, CLEAN, CLEAN],
    );
    assert.equal(root.descendantsDirty, snapshotting);
    assert.equal(nested.descendantsDirty, snapshotting);
  });
}
