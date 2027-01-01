// The numbers of what is in display objects, by which kept pictures are found: alike for alike art,
// whichever object holds it; other for any change of what a picture would show; and, made anew of
// what the dirty flags tell alone, the same as made of everything.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Fill } from "../../../../packages/format/dist/index.js";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  BitmapObject,
  Container,
  type DisplayObject,
  ShapeObject,
  StaticTextObject,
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

test("a drawing redrawn and put back, or a text, has not the number it had before", () => {
  const art = new ShapeObject(null);
  art.drawing = new Drawing();
  const root = new Container();
  for (const o of [art, new TextObject(null)]) {
    root.addChildAt(o, 0);
    const before = anew(root);
    root.removeChild(o);
    o.invalidate(CONTENT);
    root.addChildAt(o, 0);
    assert.notDeepEqual(anew(root), before);
    root.removeChild(o);
  }
});

test("a static text has no picture while a TextSnapshot has some of it selected", () => {
  const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const definition = { id: 3, bounds, matrix, records: [] };
  const character = { type: "static" as const, id: 3, definition };
  const text = new StaticTextObject(character, new Map());
  const root = new Container();
  root.addChildAt(text, 0);
  const before = anew(root);
  const words = new Set([told(root)]);
  clean(root);

  /** In the next frame, by the flags alone. */
  const next = (selected: Uint8Array | undefined, selectColor?: number) => {
    Object.assign(text.glyphs, { selected, selectColor });
    text.invalidate(CONTENT);
    const n = insideOf(root, ++frames, true);
    clean(root);
    return n;
  };
  for (const color of [0xffffff00, 0xff00ffff]) {
    assert.equal(next(Uint8Array.of(1, 0), color).holds, UNTOLD);
    words.add(told(root));
  }

  assert.equal(words.size, 3);
  assert.deepEqual(numbers(next(undefined)), before);
});

test("what no number tells of, or no picture shows turned, is said to be in it", () => {
  const p = part();
  assert.equal(insideOf(p.root, 0, false).holds, 0);
  p.trim.mask = p.bitmap;
  assert.notEqual(insideOf(p.root, 1, false).holds & UNTOLD, 0);
  p.trim.mask = null;
  p.clip.filters = [{ ...filterDefaults("dropShadow"), distance: 4 }];
  assert.equal(insideOf(p.root, 2, false).holds, UNTURNED);
  // An alpha offset fills the box of what it filters; a colour's does not.
  const offset = (at: number) => {
    const matrix = filterDefaults("colorMatrix").matrix.map((n, i) => (i === at ? 64 : n));
    p.clip.filters = [{ ...filterDefaults("colorMatrix"), matrix }];
    return insideOf(p.root, 2 + at, false).holds;
  };
  assert.deepEqual([offset(4), offset(19)], [0, UNTOLD]);
  // A gradient with colour where nothing is fills it too; an inner one keeps to what it filters.
  let frame = 21;
  const ramp = (alphas: number[], type: string) => {
    const colors = [0xff0000, 0x00ff00];
    p.clip.filters = [
      { ...filterDefaults("gradientGlow"), distance: 0, colors, alphas, ratios: [0, 255], type },
    ];
    return insideOf(p.root, ++frame, false).holds;
  };
  assert.deepEqual([ramp([0, 1], "outer"), ramp([1, 1], "outer")], [0, UNTOLD]);
  assert.equal(ramp([1, 1], "inner"), 0);
  p.clip.filters = [];
  // Text of embedded outlines; any other is made for the screen's pixels.
  const text = new TextObject(null);
  text.embedFonts = true;
  p.clip.addChildAt(text, 0);
  assert.equal(insideOf(p.root, 30, false).holds, TEXT);
  text.antiAliasType = "advanced";
  assert.equal(insideOf(p.root, 31, false).holds, UNTOLD);
  text.antiAliasType = "normal";
  text.embedFonts = false;
  assert.equal(insideOf(p.root, 32, false).holds, UNTOLD);
});

test("drawings that go by the stage's axes or its corner say so, a script's and a SWF's", () => {
  const tiles = new BitmapStore(4, 4, true, 0);
  const flat = { a: 0, b: 0, c: 0, d: 0, tx: 0, ty: 0 };
  const image = (repeat: boolean, matrix = flat) => ({
    type: "image" as const,
    image: tiles,
    matrix,
    repeat,
    smooth: false,
  });
  const gradient = {
    type: "gradient" as const,
    radial: false,
    focal: 0,
    stops: [],
    spread: 0,
    linearRgb: false,
    matrix: flat,
  };
  const line = {
    width: 40,
    color: 0xffffffff,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  };
  const filled = (paint: Parameters<Drawing["beginFill"]>[0]) => (d: Drawing) => {
    d.beginFill(paint);
    d.drawRect(0, 0, 9, 9);
  };
  const lined = (more: Partial<typeof line>) => (d: Drawing) => {
    d.lineStyle({ ...line, ...more });
    d.lineTo(9, 9);
  };
  const triangles = (culling: number) => (d: Drawing) => {
    d.beginFill({ type: "solid", color: 0xffffffff });
    d.drawTriangles([0, 0, 9, 0, 0, 9], [0, 1, 2], null, culling);
  };
  // What a script's drawing holds; what a SWF's shape of the same fills and lines does.
  const cases: [string, (d: Drawing) => void, number, number][] = [
    ["a bitmap", filled(image(true, { ...flat, a: 1, d: 1 })), 0, 0],
    ["one repeating from the stage's corner", filled(image(true)), UNTOLD, UNTOLD],
    ["its last texel alone", filled(image(false)), 0, 0],
    ["a collapsed gradient", filled(gradient), UNTURNED, 0],
    ["a line", lined({}), 0, 0],
    ["one as wide however tall", lined({ noHScale: true }), UNTOLD, UNTOLD],
    ["one as wide however wide", lined({ noVScale: true }), UNTOLD, UNTOLD],
    ["triangles", triangles(0), 0, 0],
    ["triangles culled", triangles(1), UNTURNED, 0],
  ];
  for (const [name, draw, scripted, given] of cases) {
    const script = new ShapeObject(null);
    script.drawing = new Drawing();
    draw(script.drawing);
    script.drawing.endFill();
    assert.equal(insideOf(script, 0, false).holds, scripted, name);
    const own = new ShapeObject({ ...character(9), layers: script.drawing.layers });
    assert.equal(insideOf(own, 0, false).holds, given, `${name}, a SWF's`);
  }
});

test("a morph's bitmap that may come to the stage's corner on the way says so", () => {
  const solid = { type: "solid" as const, color: 0xff000000 };
  const bitmap = (a: number) => ({
    type: "bitmap" as const,
    bitmap: 1,
    matrix: { a, b: 0, c: 0, d: a, tx: 0, ty: 0 },
    repeat: true,
    smooth: false,
  });
  const morphed = (start: Fill, end: Fill) => {
    const o = new ShapeObject(character(1));
    const morph = {
      id: 1,
      startBounds: bounds,
      endBounds: bounds,
      startEdgeBounds: null,
      endEdgeBounds: null,
      fills: [{ start, end }],
      lines: [],
      start: [],
      end: [],
      truncated: false,
    };
    o.morph = { type: "morph", id: 1, morph, blends: new Map(), bitmap: () => null };
    return insideOf(o, 0, false).holds;
  };
  assert.equal(morphed(solid, solid), 0);
  assert.equal(morphed(bitmap(1), bitmap(2)), 0);
  assert.equal(morphed(bitmap(1), bitmap(0)), UNTOLD);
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
  assert.notEqual(Number(key([filterDefaults("displacementMap")])[2]) & UNTOLD, 0);
});
