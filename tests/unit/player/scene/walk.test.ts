// The walk's short way through a container that draws nothing itself (walk.ts, `bare`): the frame's
// list and rows are, entry for entry, those of walking it as any other object, whatever the one in
// the middle of a chain of such containers is given and has taken away again, its parents moving or
// standing still; every flag is cleared behind it; and the spans it leaves are found the frame after.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  BitmapObject,
  ButtonObject,
  Container,
  type DisplayObject,
  ShapeObject,
} from "../../../../packages/player/dist/display/display.js";
import { CONTENT, TRANSFORM } from "../../../../packages/player/dist/display/displayobject.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { filterDefaults } from "../../../../packages/player/dist/display/filters.js";
import { RenderView } from "../../../../packages/player/dist/scene/view.js";
import { CpuBackend } from "../../../../packages/render/dist/cpu/index.js";
import type { Rows, SceneList } from "../../../../packages/render/dist/index.js";

const WIDTH = 48;
const HEIGHT = 32;
const IDENTITY = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const at = (tx: number, ty = 0) => ({ ...IDENTITY, tx, ty });
const TINT = {
  rMul: 0.5,
  gMul: 1,
  bMul: 1,
  aMul: 0.75,
  rAdd: 20,
  gAdd: 0,
  bAdd: 40,
  aAdd: 0,
};

/** What the walk writes and reads of a view, its own to name (view.ts, `@internal`). */
interface Walked {
  scene: SceneList;
  rows: Rows;
  spans: { drop(): void };
  checking: number;
  walk(o: DisplayObject, tint: unknown, hidden: boolean): void;
  copySpan(o: DisplayObject, s: unknown, tint: unknown): void;
}

function drawing(color: number, x: number, size: number): Drawing {
  const d = new Drawing();
  d.beginFill({ type: "solid", color });
  d.drawRect(x, 2, size, size);
  d.endFill();
  return d;
}

function shape(color: number, x: number, size = 6): ShapeObject {
  const s = new ShapeObject(null);
  s.drawing = drawing(color, x, size);
  return s;
}

/** Two parents that stand alike, the first holding a chain of four containers, a leaf at its end. */
function scene() {
  const root = new Container();
  const parents = [new Container(), new Container()];
  const chain = [0, 1, 2, 3].map(() => new Container());
  const other = shape(0xff208040, 30);
  const leaf = shape(0xffc04020, 4);
  const beside = shape(0x80204080, 8);
  parents.forEach((p, i) => {
    root.addChildAt(p, i);
  });
  parents[0].addChildAt(chain[0], 0);
  parents[1].addChildAt(other, 0);
  for (let i = 1; i < chain.length; i++) {
    chain[i - 1].addChildAt(chain[i], 0);
  }

  root.name = "root";
  parents.forEach((p, i) => {
    p.name = `parent ${i}`;
  });
  chain.forEach((c, i) => {
    c.name = `chain ${i}`;
  });
  leaf.name = "leaf";
  chain[3].addChildAt(leaf, 0);
  chain[1].addChildAt(beside, 1);
  return { root, parents, chain, leaf, beside, other };
}

type Scene = ReturnType<typeof scene>;

function open(t: { after(f: () => void): void }) {
  const backend = new CpuBackend();
  const view = new RenderView({ width: WIDTH, height: HEIGHT, backend, checked: true });
  t.after(() => view.destroy());
  return { backend, view, internals: view as unknown as Walked };
}

/**
 * A view that walks every container by the long way: to it all is in a sliced owner, one of no
 * children, where neither the short way nor spans are taken and which slices nothing.
 */
function openWhole(t: { after(f: () => void): void }) {
  const opened = open(t);
  const nobody = new Container();
  let owner: DisplayObject | null = null;
  Object.defineProperty(opened.view, "sliceOwner", {
    get: () => owner ?? nobody,
    set: (o: DisplayObject | null) => {
      owner = o;
    },
  });
  return opened;
}

/** The list and the rows of the frame last drawn. */
function listed({ scene, rows }: Walked) {
  const columns = Object.entries(scene).flatMap(([name, value]) =>
    ArrayBuffer.isView(value) ? [[name, Array.from(value as unknown as number[])]] : [],
  );
  return {
    length: scene.length,
    layers: scene.layerCount,
    covers: [...scene.covers].map(([k, v]) => [k, Array.from(v)]),
    columns: Object.fromEntries(columns),
    rows: rows.count,
    data: Array.from(rows.data),
  };
}

/** The names of the objects under `o`, and its own, whose flags say that they changed. */
function flagged(o: DisplayObject): string[] {
  const under = o instanceof Container ? o.children.flatMap((child) => flagged(child)) : [];
  const changed = o.dirty !== 0 || (o instanceof Container && o.descendantsDirty);
  return changed ? [o.name ?? "", ...under] : under;
}

/** What the container in the middle of the chain is given, and how it is taken away again. */
const GIVEN: Record<
  string,
  { give(o: Container, s: Scene): void; take(o: Container, s: Scene): void }
> = {
  nothing: { give: () => {}, take: () => {} },
  "a translation": { give: (o) => o.setMatrix(at(3, 2)), take: (o) => o.setMatrix(IDENTITY) },
  "a turn": {
    give: (o) => o.setMatrix({ a: 0.8, b: 0.6, c: -0.6, d: 0.8, tx: 9, ty: 1 }),
    take: (o) => o.setMatrix(IDENTITY),
  },
  "a colour": {
    give: (o) => {
      o.colorTransform = { ...TINT };
      o.invalidate(TRANSFORM);
    },
    take: (o) => {
      o.colorTransform = null;
      o.invalidate(TRANSFORM);
    },
  },
  "a colour under another": {
    give: (o, s) => {
      for (const c of [s.parents[0], s.chain[0], o]) {
        c.colorTransform = { ...TINT };
        c.invalidate(TRANSFORM);
      }
    },
    take: (o, s) => {
      for (const c of [s.parents[0], s.chain[0], o]) {
        c.colorTransform = null;
        c.invalidate(TRANSFORM);
      }
    },
  },
  "no visibility": { give: (o) => o.setVisible(false), take: (o) => o.setVisible(true) },
  "a mask": { give: (o, s) => o.setMask(s.other), take: (o) => o.setMask(null) },
  "a mask inside it": { give: (o, s) => o.setMask(s.leaf), take: (o) => o.setMask(null) },
  "a part as a mask": { give: (o, s) => s.other.setMask(o), take: (_, s) => s.other.setMask(null) },
  "a cached mask, cached": {
    give: (o, s) => {
      o.setMask(s.other);
      o.setCachedAsBitmap(true);
      s.other.setCachedAsBitmap(true);
    },
    take: (o, s) => {
      o.setMask(null);
      o.setCachedAsBitmap(false);
      s.other.setCachedAsBitmap(false);
    },
  },
  "a scroll rectangle": {
    give: (o) => {
      o.scrollRect = { xMin: 2, yMin: 1, xMax: 9, yMax: 6 };
      o.scroll = o.scrollRect;
      o.invalidate(TRANSFORM | CONTENT);
    },
    take: (o) => {
      o.scrollRect = null;
      o.scroll = null;
      o.invalidate(TRANSFORM | CONTENT);
    },
  },
  "a 9-slice grid": {
    give: (o) => {
      o.scale9Grid = { xMin: 5, yMin: 3, xMax: 9, yMax: 7 };
      o.setMatrix({ ...IDENTITY, a: 2 });
    },
    take: (o) => {
      o.scale9Grid = null;
      o.setMatrix(IDENTITY);
    },
  },
  "a blend": { give: (o) => o.setBlendMode("add"), take: (o) => o.setBlendMode("normal") },
  "a layer": { give: (o) => o.setBlendMode("layer"), take: (o) => o.setBlendMode("normal") },
  "a filter": {
    give: (o) => {
      o.filters = [{ ...filterDefaults("blur"), blurX: 4, blurY: 4, quality: 1 }];
      o.invalidate(CONTENT);
    },
    take: (o) => {
      o.filters = [];
      o.invalidate(CONTENT);
    },
  },
  "a bitmap cache": {
    give: (o) => o.setCachedAsBitmap(true),
    take: (o) => o.setCachedAsBitmap(false),
  },
  "a blend in a bitmap cache": {
    give: (o, s) => {
      s.leaf.setBlendMode("multiply");
      o.setCachedAsBitmap(true);
    },
    take: (o, s) => {
      s.leaf.setBlendMode("normal");
      o.setCachedAsBitmap(false);
    },
  },
  "an opaque background": {
    give: (o) => o.setOpaqueBackground(0x3060c0),
    take: (o) => o.setOpaqueBackground(null),
  },
  "a 3D place": {
    give: (o) => o.set3D("rotationY", 30),
    take: (o) => {
      o.setMatrix3D(null);
      o.setMatrix(IDENTITY);
    },
  },
  "a drawing": {
    give: (o) => {
      o.drawing = drawing(0xff808000, 12, 9);
      o.invalidate(CONTENT);
    },
    take: (o) => {
      o.drawing = null;
      o.invalidate(CONTENT);
    },
  },
  "a clip layer in it": {
    give: (o) => {
      const clip = shape(0xff000000, 5, 4);
      clip.clipDepth = 5;
      o.placeAtDepth(clip, 1);
      o.placeAtDepth(shape(0xff0000ff, 4), 3);
      o.placeAtDepth(shape(0xff00ffff, 6), 9);
      // The clip is placed by it, not by its parent.
      o.setMatrix(at(3, 1));
    },
    take: (o) => {
      for (const depth of [1, 3, 9]) {
        o.removeAtDepth(depth);
      }

      o.setMatrix(IDENTITY);
    },
  },
  "a button and a bitmap in it": {
    give: (o) => {
      const button = new ButtonObject();
      const state = new Container();
      state.addChildAt(shape(0xff900090, 14), 0);
      button.upState = state;
      button.overState = state;
      o.addChildAt(button, 0);
      o.addChildAt(new BitmapObject(new BitmapStore(5, 5, true, 0xff33aa55)), 1);
    },
    take: (o) => {
      o.removeChild(o.children[1]);
      o.removeChild(o.children[0]);
    },
  },
  "another parent, which stands alike": {
    give: (o, s) => s.parents[1].addChildAt(o, 0),
    take: (o, s) => s.chain[1].addChildAt(o, 0),
  },
  "another place": {
    give: (o, s) => s.chain[1].addChildAt(o, 1),
    take: (o, s) => s.chain[1].addChildAt(o, 0),
  },
  "no children": {
    give: (o, s) => o.removeChild(s.chain[3]),
    take: (o, s) => o.addChildAt(s.chain[3], 0),
  },
};

for (const [name, { give, take }] of Object.entries(GIVEN)) {
  for (const moving of [false, true]) {
    test(`a container of a chain given ${name}, its parents ${moving ? "moving" : "still"}, is walked to the same list`, (t) => {
      // One view takes the spans it kept; the others none, the last with no short way either.
      const kept = open(t);
      const short = open(t);
      const whole = openWhole(t);
      const scenes = [scene(), scene(), scene()];
      const every = (f: (s: Scene) => void) => scenes.forEach(f);
      const steps: [string, (s: Scene) => void][] = [
        ["first", () => {}],
        ["still", () => {}],
        ["given it", (s) => give(s.chain[2], s)],
        ["with it", () => {}],
        [
          "a change inside",
          (s) => {
            s.leaf.drawing = drawing(0xff4020c0, 5, 7);
            s.leaf.invalidate(CONTENT);
          },
        ],
        ["with it, still", () => {}],
        ["without it", (s) => take(s.chain[2], s)],
        ["still again", () => {}],
        ["the end moved", (s) => s.leaf.setMatrix(at(2))],
        ["still at last", () => {}],
      ];
      for (const [i, [step, change]] of steps.entries()) {
        every(change);
        if (moving) {
          every((s) => s.parents[0].setMatrix(at(1 + (i % 3))));
        }

        kept.view.render(scenes[0].root);
        const pixels = kept.backend.takeFrame();
        assert.ok(pixels, `${step}: drawn`);
        assert.deepEqual(flagged(scenes[0].root), [], `${step}: no flag is left`);

        short.internals.spans.drop();
        short.view.render(scenes[1].root);
        assert.deepEqual(pixels, short.backend.takeFrame(), `${step}: drawn as with no spans`);
        whole.view.render(scenes[2].root);
        const list = listed(short.internals);
        assert.deepEqual(list, listed(whole.internals), `${step}: the same list`);
        assert.ok(list.length > 0 || name === "no visibility", `${step}: something drawn`);
      }
    });
  }
}

test("a clip layer clips where its container is, up to its depth and no further", (t) => {
  const { view, backend } = open(t);
  const root = new Container();
  const holder = new Container();
  root.addChildAt(holder, 0);
  const clip = shape(0xff000000, 5, 4);
  clip.clipDepth = 5;
  holder.placeAtDepth(clip, 1);
  holder.placeAtDepth(shape(0xff0000ff, 0, 20), 3);
  holder.placeAtDepth(shape(0xff00ff00, 30, 5), 9);
  root.addChildAt(shape(0xffff0000, 42, 3), 1);
  for (const tx of [3, 6]) {
    holder.setMatrix(at(tx, 1));
    view.render(root);
    // A row through all of them: each colour's first pixel and how many there are.
    const row = Array.from(backend.takeFrame() ?? []).slice(4 * WIDTH, 5 * WIDTH);
    const run = (color: number) => [row.indexOf(color), row.filter((p) => p === color).length];
    assert.deepEqual(run(0xff0000ff), [5 + tx, 4], "what it clips");
    assert.deepEqual(run(0xff00ff00), [30 + tx, 5], "what is past its depth");
    assert.deepEqual(run(0xffff0000), [42, 3], "what is after its container");
  }

  // Still open at its last child, it ends with its container.
  holder.removeAtDepth(9);
  view.render(root);
  const row = Array.from(backend.takeFrame() ?? []).slice(4 * WIDTH, 5 * WIDTH);
  assert.equal(row.filter((p) => p === 0xffff0000).length, 3);
});

test("BitmapData.draw's walk of a chain is the same list, and leaves the stage its flags", (t) => {
  const { view } = open(t);
  const whole = openWhole(t).view;
  const s = scene();
  s.chain[1].setMatrix(at(2, 3));
  s.chain[2].colorTransform = { ...TINT };
  // The second is drawn without its own colour, as Flash draws what a script asks for.
  for (const from of [s.chain[0], s.chain[2]]) {
    const pixels = view.snapshot(from, at(1, 1), WIDTH, HEIGHT, 1);
    assert.ok(pixels.some((p) => p !== 0));
    assert.deepEqual(pixels, whole.snapshot(from, at(1, 1), WIDTH, HEIGHT, 1), from.name ?? "");
  }

  view.render(s.root);
  s.chain[2].setMatrix(at(5));
  view.snapshot(s.chain[0], at(1, 1), WIDTH, HEIGHT, 1);
  assert.deepEqual(flagged(s.root), ["root", "parent 0", "chain 0", "chain 1", "chain 2"]);
});

test("the spans of a chain are written and found as its parents stop, frame for frame", (t) => {
  const { view, internals } = open(t);
  const s = scene();
  let visited = 0;
  let copied = 0;
  const { walk, copySpan } = internals;
  internals.walk = function (this: Walked, o, tint, hidden) {
    // Not the checked mode's own walks of the spans taken.
    visited += this.checking === 0 ? 1 : 0;
    walk.call(this, o, tint, hidden);
  };
  internals.copySpan = function (this: Walked, o, span, tint) {
    copied++;
    copySpan.call(this, o, span, tint);
  };
  const frame = () => {
    visited = 0;
    copied = 0;
    view.render(s.root);
    return [visited - copied, copied];
  };

  // The root, its two parents, the chain's four and the three shapes: walked the first time, and
  // again as each is found to stand where it did, its span written.
  assert.deepEqual(
    [frame(), frame()],
    [
      [10, 0],
      [10, 0],
    ],
    "all of it walked",
  );
  assert.deepEqual(frame(), [0, 1], "nothing walked while nothing changes");
  for (const tx of [1, 2, 3]) {
    s.parents[0].setMatrix(at(tx));
    assert.deepEqual(frame(), [8, 1], "all of what is under a parent that moves");
  }

  s.leaf.setMatrix(at(1));
  assert.deepEqual(frame(), [8, 1], "and once more as it stops");
  s.leaf.setMatrix(at(2));
  assert.deepEqual(frame(), [7, 2], "then the way to what changes alone");
  assert.deepEqual(frame(), [0, 1], "and nothing once nothing does");
});
