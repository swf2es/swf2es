// A script's hit tests by bounds, AS3's hitTestPoint and hitTestObject and
// AVM1's hitTest: by the upright box on the stage around all an object
// holds (docs/architecture/rendering.md, "Bounds and hit tests").
import type { Matrix } from "@swf2es/format";
import {
  cutToTwips,
  hitsPoint,
  placedRect,
  reportedBounds,
  shownBounds,
  toStage,
} from "./bounds.js";
import { BitmapObject, Container, type DisplayObject, parentage, pickWork } from "./display.js";
import { behindEye, contains, overlaps, type Rect, transformRect, union } from "./geometry.js";
import { ownBounds } from "./own-bounds.js";
import { pictures } from "./picture.js";
import { testChecks } from "./test-bounds.js";
import {
  concatTwipsInto,
  isIdentity,
  joinTwips,
  rectTwips,
  type TwipsMatrix,
  toStageQuartersInto,
  toStageTwipsInto,
  transformTwips,
  twipsInto,
} from "./twips.js";

const TWIPS = 20;

/**
 * How Flash takes an object's edges, by the version of its SWF: from 11 on
 * to whole pixels, before that as they are (StageBox).
 */
export interface Edges {
  /** Whether to whole pixels; null where only the code running tells. */
  whole(d: DisplayObject): boolean | null;
  /** What the code running tells, which reads the stack and is dear: asked once, and only where it matters. */
  running(): boolean;
}

/**
 * Whether the point (x, y) is in the box around `d` on the stage. The
 * point is in the main root's space, as hitsPoint's, and cut to twips.
 */
export function hitsBox(
  d: DisplayObject,
  x: number,
  y: number,
  root: DisplayObject | null,
  stage: DisplayObject | null,
  edges: Edges,
): boolean {
  const whole = edges.whole(d);
  const kept = keptBox(d, stage, whole ?? true);
  // One that keeps a box is in no 3D object.
  if ((kept === null && inSpace(d, stage)) || (root !== null && inSpace(root, stage))) {
    return hitsPoint(d, cutToTwips(x), cutToTwips(y), false, root);
  }

  let px = Math.trunc(x * TWIPS);
  let py = Math.trunc(y * TWIPS);
  // Past an int's twips, or NaN, a point is nowhere.
  if (!(Math.abs(px) < 0x80000000 && Math.abs(py) < 0x80000000)) {
    return false;
  }

  // Most roots are never moved, and a single float holds any whole number up to 2^24.
  if (
    root !== null &&
    !(
      isIdentity(root.placed) &&
      root.parent === stage &&
      Math.abs(px) < FLOAT &&
      Math.abs(py) < FLOAT
    )
  ) {
    toStageTwipsInto(rootPlace, root.placed, root.parent, stage);
    [px, py] = transformTwips(rootPlace, px, py);
  }

  const hit = (kept ?? madeBox(d, stage, whole ?? true)).holds(d, px, py);
  if (whole !== null || hit === boxOf(d, stage, false).holds(d, px, py)) {
    return hit;
  }

  return hit === edges.running();
}

/** Whether the boxes around the two objects on the stage overlap. */
export function hitsObject(
  a: DisplayObject,
  b: DisplayObject,
  stage: DisplayObject | null,
  edges: Edges,
): boolean {
  const wholeA = edges.whole(a);
  const wholeB = edges.whole(b);
  const hit = meet(a, boxOf(a, stage, wholeA ?? true), b, boxOf(b, stage, wholeB ?? true));
  if (wholeA !== null && wholeB !== null) {
    return hit;
  }

  const exact = meet(a, boxOf(a, stage, wholeA ?? false), b, boxOf(b, stage, wholeB ?? false));
  return hit === exact ? hit : hit === edges.running();
}

/** Whether `boxA`, around `a`, and `boxB`, around `b`, overlap. */
function meet(a: DisplayObject, boxA: StageBox, b: DisplayObject, boxB: StageBox): boolean {
  if (!overlaps(boxA, boxB)) {
    return false;
  }

  if (!boxA.exact) {
    boxA.settle(a);
    if (!overlaps(boxA, boxB)) {
      return false;
    }
  }

  if (!boxB.exact) {
    boxB.settle(b);
    return overlaps(boxA, boxB);
  }

  return true;
}

/** Whether `d` is a 3D object below the stage, or in one. */
function inSpace(d: DisplayObject, stage: DisplayObject | null): boolean {
  for (let o: DisplayObject | null = d; o !== null && o !== stage; o = o.parent) {
    if (o.space !== null) {
      return true;
    }
  }

  return false;
}

/** The largest whole number up to which a single float holds each. */
const FLOAT = 2 ** 24;

/**
 * The box `d` keeps, by the rule `whole` says; null where it keeps none, or
 * something it follows from changed since.
 */
function keptBox(d: DisplayObject, stage: DisplayObject | null, whole: boolean): StageBox | null {
  let box = d.stageBox;
  if (box !== null && box.whole !== inWhole(d, whole)) {
    box = box.other;
  }

  if (box === null || !box.stands(d, stage)) {
    return null;
  }

  if (testChecks.on) {
    box.check(d);
  }

  return box;
}

/** The box around `d`, measured, for it to keep. */
function madeBox(d: DisplayObject, stage: DisplayObject | null, whole: boolean): StageBox {
  const rule = inWhole(d, whole);
  d.stageBox ??= new StageBox(rule);
  let box = d.stageBox;
  if (box.whole !== rule) {
    box.other ??= new StageBox(rule);
    box = box.other;
  }

  return box.around(d, stage);
}

const boxOf = (d: DisplayObject, stage: DisplayObject | null, whole: boolean): StageBox =>
  keptBox(d, stage, whole) ?? madeBox(d, stage, whole);

/** Flash's Bitmap, of whatever SWF, goes by the renderer's whole pixels; what holds one by its own SWF. */
const inWhole = (d: DisplayObject, whole: boolean): boolean => whole || d instanceof BitmapObject;

const newMatrix = (): TwipsMatrix => ({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });

/** A box with nothing in it, until joinTwips puts something there. */
const newBox = (): Rect => ({
  xMin: Number.POSITIVE_INFINITY,
  yMin: Number.POSITIVE_INFINITY,
  xMax: Number.NEGATIVE_INFINITY,
  yMax: Number.NEGATIVE_INFINITY,
});

function emptied(box: Rect): void {
  box.xMin = Number.POSITIVE_INFINITY;
  box.yMin = Number.POSITIVE_INFINITY;
  box.xMax = Number.NEGATIVE_INFINITY;
  box.yMax = Number.NEGATIVE_INFINITY;
}

/**
 * The box around all an object holds on the stage, in twips: each thing's
 * own corners through its whole matrix, all joined, not each container's
 * box boxed again; with nothing in it, one that no point is in. `whole`
 * takes it as Flash Player 32 does what is of a SWF from 11 on: from the
 * renderer's matrix, in quarters of a pixel (toStageQuartersInto), each
 * edge then cut to a whole pixel toward 0.
 *
 * A script asks of the same few objects many times between two moves, so
 * each keeps its box while nothing it follows from changed (`stands`). And
 * most tests miss, where to join all that a container of many children
 * holds is to go through them all: `around` first gives a box around that
 * one, from what the container keeps (Held), and `settle` the box itself.
 */
export class StageBox implements Rect {
  xMin = Number.POSITIVE_INFINITY;
  yMin = Number.POSITIVE_INFINITY;
  xMax = Number.NEGATIVE_INFINITY;
  yMax = Number.NEGATIVE_INFINITY;
  /** Whether it is the box itself, not one around it. */
  exact = false;
  /** The object's box by the other rule, for one whose SWF only the code running tells. */
  other: StageBox | null = null;
  private stage: DisplayObject | null = null;
  private scroll: Rect | null = null;
  /** What pickWork and parentage counted as it was made: the first -1 for a box that may not be kept. */
  private madeAt = -1;
  private parents = 0;
  /** When what the object, a container, holds was worked out (Held.at); 0 for one of no children. */
  private heldAt = 0;

  constructor(readonly whole: boolean) {}

  /**
   * Whether it is still `d`'s box, on `stage`: neither `d` nor one above it
   * was moved or changed since (DisplayObject.invalidate), nor anything put
   * elsewhere, nor what is in `d` changed.
   */
  stands(d: DisplayObject, stage: DisplayObject | null): boolean {
    const { madeAt } = this;
    if (
      madeAt < 0 ||
      this.stage !== stage ||
      this.parents !== parentage.changes ||
      this.scroll !== d.scroll ||
      (this.heldAt !== 0 && d.pickChangedAt >= this.heldAt)
    ) {
      return false;
    }

    for (let o: DisplayObject | null = d; o !== null && o !== stage; o = o.parent) {
      if (o.changedForDrawAt > madeAt) {
        return false;
      }
    }

    return true;
  }

  /** Made anew for `d`. */
  around(d: DisplayObject, stage: DisplayObject | null): this {
    emptied(this);
    this.exact = true;
    this.madeAt = -1;
    if (inSpace(d, stage)) {
      // Through a plane, a box is of whole pixels as it is.
      const r = shownBounds(d);
      if (r !== null) {
        Object.assign(this, rectTwips(transformRect(r, toStage(d, stage)), null));
      }

      return this;
    }

    this.stage = stage;
    this.scroll = d.scroll;
    this.heldAt = 0;
    this.locate(d);
    if (d.scroll === null && d instanceof Container && d.children.length > 0) {
      const held = heldIn(d);
      this.heldAt = held.at;
      if (!nothingIn(held)) {
        this.exact = !roughly(this, held, place);
        if (this.exact) {
          gather(this, d, place, 0);
        }

        this.cut(this);
      }

      // One of a 3D child, which follows what marks nothing here, is made each time.
      if (held.far < Number.POSITIVE_INFINITY) {
        this.madeAt = pickWork.changes;
      }

      if (testChecks.on) {
        this.check(d);
      }
    } else {
      const own = d.scroll === null ? ownBounds(d, true, true) : sizeOf(d.scroll);
      if (own !== null) {
        joinTwips(this, own, place);
        this.cut(this);
      }

      this.madeAt = pickWork.changes;
    }

    this.parents = parentage.changes;
    return this;
  }

  /** Whether (x, y) is in the box itself around `d`, whose this is. */
  holds(d: DisplayObject, x: number, y: number): boolean {
    if (!contains(this, x, y)) {
      return false;
    }

    if (!this.exact) {
      this.settle(d);
      return contains(this, x, y);
    }

    return true;
  }

  /** Made the box itself around `d`, whose this is. */
  settle(d: DisplayObject): void {
    this.locate(d);
    emptied(this);
    gather(this, d, place, 0);
    this.cut(this);
    this.exact = true;
  }

  /**
   * `d`'s matrix to the stage into `place`. A scrolled object is its
   * scroll's size where it is, not where the scroll shifts what it draws
   * to (`placed`), as in gather.
   */
  private locate(d: DisplayObject): void {
    if (this.whole) {
      toStageQuartersInto(place, d.matrix, d.parent, this.stage);
    } else {
      toStageTwipsInto(place, d.matrix, d.parent, this.stage);
    }
  }

  private cut(box: Rect): void {
    if (this.whole) {
      box.xMin = Math.trunc(box.xMin / 4) * TWIPS;
      box.yMin = Math.trunc(box.yMin / 4) * TWIPS;
      box.xMax = Math.trunc(box.xMax / 4) * TWIPS;
      box.yMax = Math.trunc(box.yMax / 4) * TWIPS;
    }
  }

  /** Throws where this is not the box made anew, or not around it (testChecks). */
  check(d: DisplayObject): void {
    const itself = newBox();
    this.locate(d);
    if (d.scroll === null) {
      gather(itself, d, place, 0);
    } else {
      joinTwips(itself, sizeOf(d.scroll), place);
    }

    this.cut(itself);
    if (this.exact ? !sameBox(this, itself) : !sameBox(this, union(this, itself) as Rect)) {
      const shown = (r: Rect) => `${r.xMin},${r.yMin} to ${r.xMax},${r.yMax}`;
      throw new Error(`${d.name} is at ${shown(itself)}, not at ${shown(this)} as kept`);
    }
  }
}

/** Whether they are the same, a NaN as itself. */
const sameBox = (a: Rect, b: Rect): boolean =>
  Object.is(a.xMin + 0, b.xMin + 0) &&
  Object.is(a.yMin + 0, b.yMin + 0) &&
  Object.is(a.xMax + 0, b.xMax + 0) &&
  Object.is(a.yMax + 0, b.yMax + 0);

const place = newMatrix();
const rootPlace = newMatrix();

/** The matrices on the way down in gather, one for each level. */
const places: TwipsMatrix[] = [];

/** `box` made to hold all that `d` does, `d` itself placed by `m`. */
function gather(box: Rect, d: DisplayObject, m: TwipsMatrix, depth: number): void {
  const own = ownBounds(d, true, true);
  if (own !== null) {
    joinTwips(box, own, m);
  }

  if (!(d instanceof Container)) {
    return;
  }

  const { children } = d;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.space !== null) {
      // Measured in `d`'s space, as its bounds are; one with a corner behind the eye is nowhere.
      const r = reportedBounds(child, true);
      if (r !== null && !behindEye(r, child.placed)) {
        joinTwips(box, placedRect(child, r), m);
      }

      continue;
    }

    if (depth === places.length) {
      places.push(newMatrix());
    }

    // A scrolled child counts as its scroll's size, where the child is, not where the scroll
    // shifts what it draws to (`placed`).
    const place = places[depth];
    twipsInto(place, child.matrix);
    concatTwipsInto(place, m, place);
    if (child.scroll !== null) {
      joinTwips(box, sizeOf(child.scroll), place);
    } else {
      gather(box, child, place, depth + 1);
    }
  }
}

const sizeOf = (r: Rect): Rect => ({
  xMin: 0,
  yMin: 0,
  xMax: r.xMax - r.xMin,
  yMax: r.yMax - r.yMin,
});

/**
 * What a container keeps of all it holds, in twips of its own space, until
 * something in it changes: a box around it, of its children's boxes and so
 * a loose one, through their matrices as Flash keeps them (twipsMatrix),
 * its own drawing's in it. In it lies everything gather joins, but for what
 * gather's arithmetic adds on the way (roughly).
 */
export interface Held extends Rect {
  /** No less than any coordinate met on the way to anything in it, each product of one taken as it adds the most. */
  far: number;
  /** The most matrices between it and anything in it. */
  levels: number;
  /** When it was worked out, on the clock of pictures (DisplayObject.pickChangedAt). */
  at: number;
}

function heldIn(d: Container): Held {
  let held = d.hitHeld;
  if (held !== null && d.pickChangedAt < held.at) {
    return held;
  }

  if (held === null) {
    held = { ...newBox(), far: 0, levels: 0, at: 0 };
    d.hitHeld = held;
  } else {
    emptied(held);
    held.far = 0;
    held.levels = 0;
  }

  const own = ownBounds(d, true, true);
  if (own !== null) {
    const { xMin, yMin, xMax, yMax } = rectTwips(own, null);
    held.xMin = xMin;
    held.yMin = yMin;
    held.xMax = xMax;
    held.yMax = yMax;
    held.far = farthest(held);
  }

  const { children } = d;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.space !== null) {
      // Its plane moves with what is above it, which marks nothing here changed.
      held.far = Number.POSITIVE_INFINITY;
    } else if (child.scroll !== null) {
      const size = rectTwips(sizeOf(child.scroll), null);
      hold(held, child.matrix, size, farthest(size), 0);
    } else if (child instanceof Container && child.children.length > 0) {
      const inner = heldIn(child);
      if (!nothingIn(inner)) {
        hold(held, child.matrix, inner, inner.far, inner.levels);
      }
    } else {
      const r = ownBounds(child, true, true);
      if (r !== null) {
        const leaf = rectTwips(r, null);
        hold(held, child.matrix, leaf, farthest(leaf), 0);
      }
    }
  }

  // What changes from here on is marked as of now, and what changed already is to be before it.
  if (d.pickChangedAt >= pictures.clock) {
    pictures.clock++;
  }

  held.at = pictures.clock;
  return held;
}

/** Whether there is nothing in what keeps `held`. */
const nothingIn = (held: Held): boolean => held.far === 0 && held.xMin > held.xMax;

const farthest = (r: Rect): number =>
  Math.max(Math.abs(r.xMin), Math.abs(r.yMin), Math.abs(r.xMax), Math.abs(r.yMax));

const childPlace = newMatrix();

/** `held` made to hold a child's box `r` as well, placed by `matrix`, its `far` and `levels` with it. */
function hold(held: Held, matrix: Matrix, r: Rect, far: number, levels: number): void {
  twipsInto(childPlace, matrix);
  const { a, b, c, d, tx, ty } = childPlace;
  held.xMin = Math.min(
    held.xMin,
    tx + Math.min(a * r.xMin, a * r.xMax) + Math.min(c * r.yMin, c * r.yMax),
  );
  held.xMax = Math.max(
    held.xMax,
    tx + Math.max(a * r.xMin, a * r.xMax) + Math.max(c * r.yMin, c * r.yMax),
  );
  held.yMin = Math.min(
    held.yMin,
    ty + Math.min(b * r.xMin, b * r.xMax) + Math.min(d * r.yMin, d * r.yMax),
  );
  held.yMax = Math.max(
    held.yMax,
    ty + Math.max(b * r.xMin, b * r.xMax) + Math.max(d * r.yMin, d * r.yMax),
  );
  held.far = Math.max(
    held.far,
    (Math.abs(a) + Math.abs(c)) * far + Math.abs(tx),
    (Math.abs(b) + Math.abs(d)) * far + Math.abs(ty),
  );
  held.levels = Math.max(held.levels, levels + 1);
}

/** Past it a coordinate may not fit the int Flash rounds it to, which then is another. */
const FAR = 2 ** 30;

/**
 * `box` made to hold all that gather would put in it of what is in `held`,
 * placed by `m`; false where that cannot be told.
 *
 * gather parts from the products of `held` and `m` in two ways. It rounds
 * once to a whole number for each matrix below, the place it composes, and
 * once for the corners: by a half at the most, each added to the result as
 * it is, as `m` is applied before. And it rounds each product and each sum
 * of two to a single float, two in a row by 2^-23 of the terms at the most.
 * For each row of the matrices apart, that is as if a matrix below had its
 * numbers off by as much, which moves nothing in `held`'s space by more
 * than 2^-23 of `far`, for each of them and for the corners. Twice that is
 * taken, and one unit more, for what doubles round here.
 */
function roughly(box: Rect, held: Held, m: TwipsMatrix): boolean {
  const farX = (Math.abs(m.a) + Math.abs(m.c)) * held.far;
  const farY = (Math.abs(m.b) + Math.abs(m.d)) * held.far;
  // Negated, so that a NaN tells nothing.
  if (!(farX + Math.abs(m.tx) < FAR && farY + Math.abs(m.ty) < FAR)) {
    return false;
  }

  const times = held.levels + 1;
  const x = 1 + times * (0.5 + farX * 2 ** -22);
  const y = 1 + times * (0.5 + farY * 2 ** -22);
  const { a, b, c, d, tx, ty } = m;
  box.xMin =
    tx - x + Math.min(a * held.xMin, a * held.xMax) + Math.min(c * held.yMin, c * held.yMax);
  box.xMax =
    tx + x + Math.max(a * held.xMin, a * held.xMax) + Math.max(c * held.yMin, c * held.yMax);
  box.yMin =
    ty - y + Math.min(b * held.xMin, b * held.xMax) + Math.min(d * held.yMin, d * held.yMax);
  box.yMax =
    ty + y + Math.max(b * held.xMin, b * held.xMax) + Math.max(d * held.yMin, d * held.yMax);
  return true;
}
