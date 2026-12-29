import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  BitmapObject,
  ButtonObject,
  Container,
} from "../../../../packages/player/dist/display/display.js";
import {
  pickChecks,
  pointerTarget,
  setHitArea,
} from "../../../../packages/player/dist/input/hit-test.js";
import { equal } from "../../same.ts";

// What adl picks for each layout here, with the pointer moved over its
// window, is in the comments: a hitArea or a hit test state that holds
// its own sprite or button is followed as any other, and no further than
// what it draws. The pick went round without end on them.

/** A white square of `size` at (x, y). */
function square(x: number, y: number, size: number): BitmapObject {
  const b = new BitmapObject(new BitmapStore(size, size, true, 0xffffffff));
  b.object = { $display: b } as never;
  b.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: x, ty: y });
  return b;
}

/** A sprite at (x, y) drawing a square of `size`. */
function sprite(x: number, y: number, size: number): Container {
  const s = new Container();
  s.object = { $display: s } as never;
  s.addChildAt(square(0, 0, size), 0);
  s.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: x, ty: y });
  return s;
}

/**
 * A stage with a SWF's root, holding "outer", a square of 200 at (0, 0),
 * with "inner", one of 50, at (50, 50) in it.
 */
function nested(): { stage: Container; root: Container; outer: Container; inner: Container } {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  const root = new Container();
  root.object = { $display: root } as never;
  root.loaderInfo = {} as never;
  stage.addChildAt(root, 0);
  const outer = sprite(0, 0, 200);
  const inner = sprite(50, 50, 50);
  outer.addChildAt(inner, 1);
  root.addChildAt(outer, 0);
  return { stage, root, outer, inner };
}

/** The pick at (x, y) on a stage of 400 by 300, made again in full to agree (pickChecks). */
function at(stage: Container, x: number, y: number) {
  const checks = pickChecks.on;
  pickChecks.on = true;
  try {
    return pointerTarget(stage, x, y, 400, 300);
  } finally {
    pickChecks.on = checks;
  }
}

test("a sprite whose hitArea is its parent, or the root, is hit wherever that draws", () => {
  const { stage, root, outer, inner } = nested();
  setHitArea(inner, outer);
  // adl: inner, over its own square and over outer's alone.
  equal(at(stage, 60, 60), inner);
  equal(at(stage, 150, 150), inner);
  equal(at(stage, 300, 250), stage);
  // adl: outer, which takes its children's hits.
  (outer.object as { $mouseChildren?: boolean }).$mouseChildren = false;
  equal(at(stage, 150, 150), outer);
  (outer.object as { $mouseChildren?: boolean }).$mouseChildren = true;

  setHitArea(inner, root);
  equal(at(stage, 150, 150), inner);
  // adl: one that is the sprite itself is as none.
  setHitArea(inner, inner);
  equal(at(stage, 60, 60), inner);
  equal(at(stage, 150, 150), outer);
});

// As Flash Player 32 picks them, in buttonMode and wherever a script puts them too.
test("a loaded SWF's root leaves what it would take to its Loader, or to what else holds it", () => {
  const { stage, root, outer, inner } = nested();
  const wrapper = sprite(0, 0, 0);
  const loader = sprite(210, 0, 0);
  const content = sprite(0, 0, 50);
  const off = sprite(60, 0, 50);
  const on = sprite(120, 0, 50);
  content.loaderInfo = {} as never;
  content.addChildAt(off, 1);
  content.addChildAt(on, 2);
  loader.addChildAt(content, 0);
  wrapper.addChildAt(loader, 0);
  root.addChildAt(wrapper, 1);
  const enable = (d: Container, key: "$mouseEnabled" | "$mouseChildren", value: boolean) => {
    (d.object as unknown as Record<string, boolean>)[key] = value;
  };
  enable(off, "$mouseEnabled", false);
  // Its own artwork, a hit passed up to it, and an object in it that takes the pointer.
  const picks = () => [220, 280, 340].map((x) => at(stage, x, 10));

  equal(
    picks().every((found, i) => found === [loader, loader, on][i]),
    true,
  );
  enable(content, "$mouseChildren", false);
  equal(
    picks().every((found) => found === loader),
    true,
  );
  enable(content, "$mouseChildren", true);
  enable(loader, "$mouseEnabled", false);
  equal(
    picks().every((found, i) => found === [wrapper, wrapper, on][i]),
    true,
  );
  // On the stage itself, as the main root's.
  content.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 210, ty: 0 });
  stage.addChildAt(content, 1);
  equal(
    picks().every((found, i) => found === [stage, stage, on][i]),
    true,
  );
  equal(at(stage, 10, 10), outer);
  equal(at(stage, 60, 60), inner);
});

test("two sprites that are each other's hitArea are each hit where the other draws", () => {
  const { stage, root } = nested();
  const a = sprite(250, 0, 50);
  const b = sprite(330, 0, 50);
  root.addChildAt(a, 1);
  root.addChildAt(b, 2);
  setHitArea(a, b);
  setHitArea(b, a);
  // adl: b over a's square, a over b's: an area's own hitArea is not followed.
  equal(at(stage, 275, 25), b);
  equal(at(stage, 355, 25), a);
  equal(at(stage, 390, 290), stage);
});

test("a hitArea given to a sprite that stood still is hit from then on, and taken away no longer", () => {
  const { stage, root, inner } = nested();
  const far = sprite(300, 200, 40);
  far.setVisible(false);
  root.addChildAt(far, 1);
  // Bounds are kept once nothing changed over two picks.
  for (let picks = 0; picks < 4; picks++) {
    equal(at(stage, 310, 210), stage);
  }

  setHitArea(inner, far);
  equal(at(stage, 310, 210), inner);
  for (let picks = 0; picks < 4; picks++) {
    equal(at(stage, 60, 60) === inner, false);
  }

  setHitArea(inner, null);
  equal(at(stage, 310, 210), stage);
  equal(at(stage, 60, 60), inner);
});

test("what clips a sprite clips its hitArea for it, and what holds the area by its scrolls alone", () => {
  // Each as Flash Player 32's projector picks it, by the mouse over its window: whether the
  // sprite is hit within a mask or a scroll of the area's left half, and right of it.
  const half = { xMin: 0, yMin: 0, xMax: 20, yMax: 35 };
  type Laid = Record<"root" | "owner" | "held" | "area" | "holder" | "mask", Container>;
  const cases: [string, [boolean, boolean], (laid: Laid) => void][] = [
    ["nothing", [true, true], () => {}],
    ["a mask on the sprite", [true, false], (o) => o.owner.setMask(o.mask)],
    ["a mask on what holds the sprite", [true, false], (o) => o.held.setMask(o.mask)],
    ["a mask that draws nothing", [false, false], (o) => o.owner.setMask(new Container())],
    ["a mask on the area", [true, false], (o) => o.area.setMask(o.mask)],
    ["a mask on what holds the area", [true, true], (o) => o.holder.setMask(o.mask)],
    [
      "masks on both",
      [true, false],
      (o) => {
        o.owner.setMask(o.mask);
        o.holder.setMask(new Container());
      },
    ],
    [
      "a mask on the sprite, its mouseChildren false",
      [true, false],
      (o) => {
        o.owner.setMask(o.mask);
        (o.owner.object as { $mouseChildren?: boolean }).$mouseChildren = false;
      },
    ],
    [
      "a mask on the sprite, the area hidden",
      [true, false],
      (o) => {
        o.owner.setMask(o.mask);
        o.area.visible = false;
      },
    ],
    ...(["owner", "held", "area", "holder"] as const).map((name): (typeof cases)[number] => [
      `a scroll on ${name}`,
      [true, false],
      (o) => {
        o[name].scroll = half;
      },
    ]),
    [
      "a mask layer over the sprite",
      [true, false],
      (o) => {
        o.mask.clipDepth = 2;
        o.mask.depth = 1;
        o.held.depth = 2;
        o.root.addChildAt(o.mask, 0);
      },
    ],
    [
      "a mask layer over the area",
      [true, true],
      (o) => {
        o.mask.clipDepth = 2;
        o.mask.depth = 1;
        o.holder.depth = 2;
        o.held.depth = 3;
        o.root.removeChild(o.holder);
        o.root.addChildAt(o.mask, 0);
        o.root.addChildAt(o.holder, 1);
      },
    ],
  ];
  for (const [name, [within, right], clip] of cases) {
    const { stage, root, outer } = nested();
    root.removeChild(outer);
    // The sprite draws below its area, which does not take the pointer itself.
    const held = new Container();
    const owner = new Container();
    owner.object = { $display: owner } as never;
    owner.addChildAt(square(0, 25, 5), 0);
    held.addChildAt(owner, 0);
    const holder = new Container();
    const area = sprite(0, 0, 40);
    (area.object as { $mouseEnabled?: boolean }).$mouseEnabled = false;
    holder.addChildAt(area, 0);
    const mask = new Container();
    mask.addChildAt(square(-20, 0, 40), 0);
    root.addChildAt(holder, 0);
    root.addChildAt(held, 1);
    setHitArea(owner, area);
    clip({ root, owner, held, area, holder, mask });

    // Asked twice, as what stood still over the last picks may be passed over.
    for (let i = 0; i < 2; i++) {
      equal(at(stage, 10, 10) === owner, within, `${name}: within`);
      equal(at(stage, 30, 10) === owner, right, `${name}: right of it`);
    }
  }
});

test("a button whose hit test state holds it is hit where the state draws as its child", () => {
  const { stage, outer, inner } = nested();
  const button = new ButtonObject();
  button.object = { $display: button } as never;
  button.upState = square(0, 0, 30);
  inner.addChildAt(button, 1);
  button.show();

  // adl: the button wherever outer draws placed through the button, which is
  // at (50, 50) on the stage, from 50 to 250, and outer where it alone is.
  button.hitTestState = outer;
  equal(at(stage, 60, 60), button);
  equal(at(stage, 150, 150), button);
  equal(at(stage, 220, 220), button);
  equal(at(stage, 240, 240), button);
  equal(at(stage, 20, 20), outer);
  equal(at(stage, 300, 250), stage);
  equal(outer.parent?.parent, stage);

  // adl: inner over the button's up state, and the button where inner,
  // the state, is placed through it: from 100 to 150.
  button.hitTestState = inner;
  equal(at(stage, 60, 60), inner);
  equal(at(stage, 120, 120), button);
  equal(at(stage, 140, 140), button);
  equal(at(stage, 160, 160), outer);
  equal(at(stage, 20, 20), outer);
  equal(inner.parent, outer);

  // adl froze on this one before any pointer came; the button is its own child here.
  button.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 10, ty: 10 });
  button.hitTestState = button;
  equal(at(stage, 75, 75), button);
  equal(at(stage, 62, 62), inner);
  equal(button.parent, inner);
});

test("a hit test state that holds its button is clipped by what clips the button, as one elsewhere", () => {
  // A state elsewhere, made the button's child for the test, meets the
  // button's scroll and masks, and those above it, on its way up; one that
  // holds the button is asked them of the button. Neither is measured in adl.
  const points: [number, number][] = [
    [60, 60],
    [85, 85],
    [150, 150],
    [220, 220],
    [20, 20],
  ];
  const picks = (holding: boolean, clip: (inner: Container, button: ButtonObject) => void) => {
    const { stage, outer, inner } = nested();
    const button = new ButtonObject();
    button.object = { $display: button } as never;
    button.upState = square(0, 0, 30);
    inner.addChildAt(button, 1);
    button.show();
    button.hitTestState = holding ? outer : sprite(0, 0, 200);
    clip(inner, button);
    const names = new Map<unknown, string>([
      [button, "button"],
      [inner, "inner"],
      [outer, "outer"],
      [stage, "stage"],
    ]);
    return points.map(([x, y]) => {
      const found = at(stage, x, y);
      // Again, from the bounds the first pick kept.
      equal(at(stage, x, y), found);
      return names.get(found);
    });
  };
  const scrolledInner = (inner: Container) => {
    inner.scroll = { xMin: 0, yMin: 0, xMax: 40, yMax: 40 };
  };
  const scrolledButton = (_: Container, button: ButtonObject) => {
    button.scroll = { xMin: 0, yMin: 0, xMax: 40, yMax: 40 };
  };
  const maskedInner = (inner: Container) => {
    const mask = sprite(0, 0, 40);
    inner.addChildAt(mask, 2);
    inner.setMask(mask);
  };
  const maskedButton = (inner: Container, button: ButtonObject) => {
    const mask = sprite(0, 0, 40);
    inner.addChildAt(mask, 2);
    button.setMask(mask);
  };

  for (const clip of [scrolledInner, scrolledButton, maskedInner, maskedButton]) {
    const holding = picks(true, clip);
    assert.deepEqual(holding, picks(false, clip), clip.name);
    equal(holding[2], "outer");
  }
});
