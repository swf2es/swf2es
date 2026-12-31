// The numbers of what is in display objects, by which kept pictures are found: alike for alike art,
// whichever object holds it; other for any change of what a picture would show; and, made anew of
// what the dirty flags tell alone, the same as made of everything.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  BitmapObject,
  Container,
  type DisplayObject,
  ShapeObject,
  TextObject,
} from "../../../../packages/player/dist/display/display.js";
import {
  CLEAN,
  CONTENT,
  TRANSFORM,
} from "../../../../packages/player/dist/display/displayobject.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import { ShapeMask } from "../../../../packages/player/dist/display/mask-shapes.js";
import { told } from "../../../../packages/player/dist/scene/inside-check.js";
import {
  type Inside,
  insideOf,
  keyOf,
  TEXT,
  UNTOLD,
  UNTURNED,
} from "../../../../packages/player/dist/scene/insides.js";

const bounds = { xMin: 0, yMin: 0, xMax: 80, yMax: 60 };
const place = (tx: number, a = 1) => ({ a, b: 0, c: 0, d: 1, tx, ty: 0 });
const HALVED = { rMul: 0.5, gMul: 1, bMul: 1, aMul: 1, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };

function character(id: number) {
  return {
    type: "shape" as const,
    id,
    shape: { bounds, edgeBounds: null },
    layers: [],
    mask: new ShapeMask({ read: () => assert.fail("read as a mask"), used: () => {} }),
  };
}

const BODY = character(1);
const TRIM = character(2);
const store = new BitmapStore(2, 2, true, 0);

/** A part: a body, and a clip of a trim and a bitmap on it. */
function part() {
  const root = new Container();
  const body = new ShapeObject(BODY);
  const clip = new Container();
  const trim = new ShapeObject(TRIM);
  const bitmap = new BitmapObject(store);
  root.addChildAt(body, 0);
  root.addChildAt(clip, 1);
  clip.addChildAt(trim, 0);
  clip.addChildAt(bitmap, 1);
  clip.setMatrix(place(5));
  trim.setMatrix(place(3, 0.5));
  return { root, body, clip, trim, bitmap };
}

const numbers = (n: Inside) => [n.a, n.b, n.holds, n.leaves];
/** Of `o` with nothing known of it before, in a frame of its own. */
let frames = 0;
const anew = (o: DisplayObject) => numbers(insideOf(o, ++frames, false));

function clean(o: DisplayObject): void {
  o.dirty = CLEAN;
  if (o instanceof Container) {
    o.descendantsDirty = false;
    for (const child of o.children) {
      clean(child);
    }
  }
}

test("alike art has one number, wherever and in what colour it is drawn", () => {
  const a = part();
  const b = part();
  b.root.setMatrix(place(40, 2));
  b.root.colorTransform = HALVED;
  assert.deepEqual(anew(a.root), anew(b.root));
  assert.equal((a.root.inside as Inside).leaves, 3);
  assert.equal(told(a.root), told(b.root));
});

test("each change of what is in it has a number of its own, and none once taken back", () => {
  const p = part();
  const glow = filterDefaults("glow");
  /** `o` with `fields` set, its flags as those who set them set them. */
  const set = (o: DisplayObject, fields: object, what = TRANSFORM) => {
    Object.assign(o, fields);
    o.invalidate(what);
  };
  const changes: [string, () => void, () => void][] = [
    ["a child moved", () => p.trim.setMatrix(place(4, 0.5)), () => p.trim.setMatrix(place(3, 0.5))],
    ["one scaled", () => p.trim.setMatrix(place(3, 0.6)), () => p.trim.setMatrix(place(3, 0.5))],
    [
      "coloured",
      () => set(p.trim, { colorTransform: HALVED }),
      () => set(p.trim, { colorTransform: null }),
    ],
    ["hidden", () => p.trim.setVisible(false), () => p.trim.setVisible(true)],
    ["blended", () => p.clip.setBlendMode("add"), () => p.clip.setBlendMode("normal")],
    ["filtered", () => set(p.clip, { filters: [glow] }), () => set(p.clip, { filters: [] })],
    ["clipping", () => set(p.body, { clipDepth: 9 }), () => set(p.body, { clipDepth: 0 })],
    [
      "smoothed",
      () => set(p.bitmap, { smoothing: true }, CONTENT),
      () => set(p.bitmap, { smoothing: false }, CONTENT),
    ],
    ["taken away", () => p.clip.removeChild(p.bitmap), () => p.clip.addChildAt(p.bitmap, 1)],
    [
      "in another order",
      () => {
        p.clip.removeChild(p.bitmap);
        p.clip.addChildAt(p.bitmap, 0);
      },
      () => {
        p.clip.removeChild(p.bitmap);
        p.clip.addChildAt(p.bitmap, 1);
      },
    ],
  ];
  // Looked at on every frame, its flags cleared after each as the stage's walk does.
  let frame = 1;
  const next = () => {
    const known = numbers(insideOf(p.root, frame, frame > 1));
    frame++;
    clean(p.root);
    // The words made from the whole, for what no flag told.
    return { known, words: told(p.root) };
  };
  const first = next();
  const seen = new Map([[String(first.known), "as it was"]]);
  const words = new Map([[first.words, "as it was"]]);
  for (const [name, change, back] of changes) {
    change();
    const { known, words: says } = next();
    assert.equal(seen.get(String(known)), undefined, name);
    assert.equal(words.get(says), undefined, name);
    seen.set(String(known), name);
    words.set(says, name);
    back();
    assert.deepEqual(next().known, first.known, `${name}, and back`);
  }
});

test("a bitmap's pixels and a script's drawing change the number, a drawing its object's alone", () => {
  const p = part();
  const before = anew(p.root);
  store.setPixel32(0, 0, 0xff102030);
  assert.notDeepEqual(anew(p.root), before);

  const drawn = () => {
    const root = new Container();
    const art = new ShapeObject(null);
    art.drawing = new Drawing();
    art.drawing.beginFill({ type: "solid", color: 0xff204060 });
    art.drawing.drawRect(0, 0, 4, 4);
    art.drawing.endFill();
    root.addChildAt(art, 0);
    return root;
  };
  assert.notDeepEqual(anew(drawn()), anew(drawn()));
});

test("what no number tells of, or no picture shows turned, is said to be in it", () => {
  const p = part();
  assert.equal(insideOf(p.root, 0, false).holds, 0);
  p.trim.mask = p.bitmap;
  assert.notEqual(insideOf(p.root, 1, false).holds & UNTOLD, 0);
  p.trim.mask = null;
  p.clip.filters = [{ ...filterDefaults("dropShadow"), distance: 4 }];
  assert.equal(insideOf(p.root, 2, false).holds, UNTURNED);
  p.clip.filters = [];
  p.clip.addChildAt(new TextObject(null), 0);
  assert.equal(insideOf(p.root, 3, false).holds, TEXT);
});

test("a key is of the inside and the filters over it", () => {
  const p = part();
  const n = insideOf(p.root, 0, false);
  const key = (filters: Parameters<typeof keyOf>[1]) => {
    const into = new Int32Array(2);
    const holds = keyOf(n, filters, into);
    return [...into, holds];
  };
  const glow = filterDefaults("glow");
  assert.deepEqual(key([glow]), key([{ ...glow }]));
  assert.notDeepEqual(key([glow]), key([]));
  assert.notDeepEqual(
    key([glow]),
    key([{ ...glow, blurX: glow.blurX + 1, blurY: glow.blurY + 1 }]),
  );
  assert.equal(key([{ ...glow, blurX: glow.blurX + 1 }])[2], UNTURNED);
});
