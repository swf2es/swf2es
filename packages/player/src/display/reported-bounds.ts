// An object's bounds as scripts are told them, by `width`, getBounds and
// the hit tests by bounds: the box around all it holds, in twips, each
// thing's own corners taken through its whole matrix (joinHeld). A container
// keeps its boxes until something in it changes (HeldBox), as scripts ask
// for them again and again. bounds.ts has what is drawn.
import type { Matrix } from "@swf2es/format";
import { placedRect } from "./bounds.js";
import { Container, type DisplayObject, pickWork, sinCos } from "./display.js";
import {
  behindEye,
  IDENTITY,
  invert,
  newBox,
  type Rect,
  sizeOf,
  transformRect,
} from "./geometry.js";
import { containerBounds, ownBounds } from "./own-bounds.js";
import { pictures } from "./picture.js";
import { testChecks } from "./test-bounds.js";
import {
  concatTwips,
  concatTwipsInto,
  invertTwips,
  joinPlaced,
  joinTwips,
  newMatrix,
  rectTwips,
  type TwipsMatrix,
  twipsInto,
  twipsMatrix,
} from "./twips.js";

const TWIPS = 20;

/** The matrices on the way down in joinHeld, two at most for each container. */
const places: TwipsMatrix[] = [];

function placeAt(depth: number): TwipsMatrix {
  while (places.length <= depth) {
    places.push(newMatrix());
  }

  return places[depth];
}

/**
 * `box`, in twips, made to hold all that `d` does as scripts are told it
 * (ownBounds' `reported`), `d` itself placed by `m`: each Shape's, drawing's,
 * bitmap's or text's corners through its whole matrix, not each container's
 * box boxed again. `d`'s own scroll is left to the caller. `depth` is how
 * many of the matrices kept for the way down are taken.
 */
export function joinHeld(
  box: Rect,
  d: DisplayObject,
  m: TwipsMatrix,
  lines: boolean,
  depth = 0,
): void {
  if (d instanceof Container && d.children.length > 0) {
    const before = keptBox(d, m, lines, "all");
    joinMoved(box, heldBox(d, m, lines, depth, before, -1), m);
    return;
  }

  const own = ownBounds(d, lines, true);
  if (own !== null) {
    joinTwips(box, own, m);
  }
}

/**
 * The box of all a container holds through a matrix's scales and skews, that
 * matrix's place left out, kept until something in the container changes.
 * Scripts ask for a width again and again, and what moves in a large clip is
 * mostly one part of it: the boxes of its others then stand.
 */
export interface HeldBox extends Rect {
  a: number;
  b: number;
  c: number;
  d: number;
  lines: boolean;
  /** The changes pickWork had counted when it was made or noted: a part changed since may be turning (gather). */
  made: number;
  /**
   * When it last was right, on the clock of pictures (DisplayObject.pickChangedAt);
   * 0 for one that may not be kept, or has only its matrix noted.
   */
  at: number;
}

/**
 * How many a container keeps: through no matrix, its own, its turn alone for
 * a size set, and to the stage for a hit test.
 */
const KEPT_BOXES = 4;

/**
 * What is asked of a kept box: its sides across, which a matrix's `a` and `c`
 * alone tell, those down, by its `b` and `d`, or all.
 */
type Sides = "across" | "down" | "all";

/**
 * The box `d` keeps for what is asked: one right in `sides`, or else one
 * through the same matrix, to be made again; null where it was never asked.
 */
function keptBox(d: Container, m: TwipsMatrix, lines: boolean, sides: Sides): HeldBox | null {
  const kept = d.heldBoxes;
  if (kept === null) {
    return null;
  }

  let same: HeldBox | null = null;
  for (let i = 0; i < kept.length; i++) {
    const box = kept[i];
    if (box.lines !== lines) {
      continue;
    }

    const across = box.a === m.a && box.c === m.c;
    const down = box.b === m.b && box.d === m.d;
    if (d.pickChangedAt < box.at && (across || sides === "down") && (down || sides === "across")) {
      return box;
    }

    if (across && down) {
      same = box;
    }
  }

  return same;
}

/** How many of them may have only a matrix noted, so that a part that swings between two finds them again. */
const NOTED_BOXES = 2;

/**
 * A box of `d`'s with `m` noted on it, not made yet: the first noted of as
 * many as may be, or else another while there are few, or else the one
 * longest not asked for.
 */
function notedBox(d: Container, m: TwipsMatrix, lines: boolean): HeldBox {
  d.heldBoxes ??= [];
  const kept = d.heldBoxes;
  let notes = 0;
  let noted: HeldBox | null = null;
  let oldest: HeldBox | null = null;
  for (let i = 0; i < kept.length; i++) {
    const one = kept[i];
    if (one.at === 0) {
      notes++;
      if (noted === null || one.made < noted.made) {
        noted = one;
      }
    } else if (oldest === null || one.at < oldest.at) {
      oldest = one;
    }
  }

  let box = notes < NOTED_BOXES && oldest !== null ? oldest : noted;
  if (box === null || (notes < NOTED_BOXES && kept.length < KEPT_BOXES)) {
    // Fractions first, as V8 then has a double in each field from the start.
    box = { ...newBox(), a: 0.5, b: 0.5, c: 0.5, d: 0.5, lines, made: 0, at: 0 };
    kept.push(box);
  }

  box.a = m.a;
  box.b = m.b;
  box.c = m.c;
  box.d = m.d;
  box.lines = lines;
  box.made = pickWork.changes;
  box.at = 0;
  return box;
}

/**
 * `d`'s box through `m`: `before`, keptBox's, right at least in the sides it
 * was asked for, if it stands, or one made. What is in `d` keeps boxes of its
 * own only where this one was asked for before: a clip that turns is at a
 * matrix it may never be at again, and all that is in it with it. `since` is
 * gather's where it was not: a count from a container above that was, or -1.
 */
function heldBox(
  d: Container,
  m: TwipsMatrix,
  lines: boolean,
  depth: number,
  before: HeldBox | null,
  since: number,
): HeldBox {
  // Apart from what makes one, so that V8 puts this into gather's loop: a list has thousands standing.
  return before !== null && d.pickChangedAt < before.at
    ? askedAgain(before, d)
    : madeBox(d, m, lines, depth, before, since);
}

/** `box`, right still, as good as new, so that what is asked for again outlives the matrices of a set after another. */
function askedAgain(box: HeldBox, d: Container): HeldBox {
  if (testChecks.on) {
    checkHeld(box, d);
  }

  box.at = pictures.clock;
  return box;
}

function madeBox(
  d: Container,
  m: TwipsMatrix,
  lines: boolean,
  depth: number,
  before: HeldBox | null,
  since: number,
): HeldBox {
  const inside = before === null ? since : before.made;
  const held = before ?? notedBox(d, m, lines);
  held.made = pickWork.changes;
  held.at = 0;
  held.xMin = Number.POSITIVE_INFINITY;
  held.yMin = Number.POSITIVE_INFINITY;
  held.xMax = Number.NEGATIVE_INFINITY;
  held.yMax = Number.NEGATIVE_INFINITY;
  const unmoved = placeAt(depth);
  unmoved.a = m.a;
  unmoved.b = m.b;
  unmoved.c = m.c;
  unmoved.d = m.d;
  unmoved.tx = 0;
  unmoved.ty = 0;
  const flat = gather(held, d, unmoved, lines, depth + 1, inside);

  // What changes from here on is marked as of now, and what changed already is to be before it.
  if (d.pickChangedAt >= pictures.clock) {
    pictures.clock++;
  }

  held.at = flat ? pictures.clock : 0;
  return held;
}

/**
 * `box` made to hold all that a container placed by `m` does. The containers
 * in it keep boxes of their own where `since` is a count of pickWork's, and
 * none where it is -1. One that changed in more than its place after that
 * count may be turning, and has its matrix noted alone until it is found at
 * the same again. False where something in `d` is in 3D, whose plane moves
 * with what is above, which marks nothing here changed.
 */
function gather(
  box: HeldBox,
  d: Container,
  m: TwipsMatrix,
  lines: boolean,
  depth: number,
  since: number,
): boolean {
  let flat = true;
  const place = placeAt(depth);
  const own = containerBounds(d, lines);
  if (own !== null) {
    joinTwips(box, own, m);
  }

  const { children } = d;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.space !== null) {
      // Measured in `d`'s space, as its plane shows it; one with a corner behind the eye is nowhere.
      flat = false;
      const r = reportedBounds(child, lines, depth);
      if (r !== null && !behindEye(r, child.placed)) {
        joinTwips(box, planeBox(child, r), m);
      }

      continue;
    }

    // A scrolled child counts as its scroll's size, where the child is, not where the scroll
    // shifts what it draws to (`placed`).
    if (child.scroll === null && child instanceof Container && child.children.length > 0) {
      twipsInto(place, child.matrix);
      concatTwipsInto(place, m, place);
      if (since >= 0) {
        const before = keptBox(child, place, lines, "all");
        if (before !== null || child.changedInPlaceAt <= since) {
          const inner = heldBox(child, place, lines, depth + 1, before, since);
          flat &&= inner.at !== 0;
          joinMoved(box, inner, place);
          continue;
        }

        notedBox(child, place, lines);
      }

      flat = gather(box, child, place, lines, depth + 1, -1) && flat;
      continue;
    }

    // Asked for first, as a text field's size left pending may move it.
    const r = child.scroll === null ? ownBounds(child, lines, true) : sizeOf(child.scroll);
    if (r !== null) {
      joinPlaced(box, r, m, child.matrix);
    }
  }

  return flat;
}

/** `box` made to hold `r` moved by `m`'s place, whole twips, which moves a box as it does each corner. */
function joinMoved(box: Rect, r: Rect, m: TwipsMatrix): void {
  if (r.xMin !== Number.POSITIVE_INFINITY) {
    box.xMin = Math.min(box.xMin, r.xMin + m.tx);
    box.yMin = Math.min(box.yMin, r.yMin + m.ty);
    box.xMax = Math.max(box.xMax, r.xMax + m.tx);
    box.yMax = Math.max(box.yMax, r.yMax + m.ty);
  }
}

/** Throws where `held`, kept, is not the box of `d` made anew, with none kept (testChecks). */
function checkHeld(held: HeldBox, d: Container): void {
  const anew = newBox();
  const { a, b, c, d: down, lines } = held;
  joinAnew(anew, d, { a, b, c, d: down, tx: 0, ty: 0 }, lines);
  if (
    anew.xMin !== held.xMin ||
    anew.yMin !== held.yMin ||
    anew.xMax !== held.xMax ||
    anew.yMax !== held.yMax
  ) {
    const shown = (r: Rect) => `${r.xMin},${r.yMin} to ${r.xMax},${r.yMax}`;
    throw new Error(`${d.name} is ${shown(anew)}, not ${shown(held)} as kept`);
  }
}

/** joinHeld leaf by leaf, of what holds nothing in 3D. */
function joinAnew(box: Rect, d: DisplayObject, m: TwipsMatrix, lines: boolean): void {
  const own = ownBounds(d, lines, true);
  if (own !== null) {
    joinTwips(box, own, m);
  }

  for (const child of d instanceof Container ? d.children : []) {
    const place = concatTwips(m, twipsMatrix(child.matrix));
    if (child.scroll === null) {
      joinAnew(box, child, place, lines);
    } else {
      joinTwips(box, sizeOf(child.scroll), place);
    }
  }
}

/**
 * placedRect of a 3D object, whose box in its projector's space goes back into
 * its parent's corner by corner in twips, as getBounds goes into a target's
 * (the `three-d-bounds` case).
 */
function planeBox(d: DisplayObject, r: Rect): Rect {
  if (d.space === null || d.parent === null || d.parent.space !== null) {
    return placedRect(d, r);
  }

  const { own, back } = d.planes();
  const up = back && invert(back);
  const down = up && invertTwips(twipsMatrix(up));
  if (!down) {
    return placedRect(d, r);
  }

  const box = rectTwips(transformRect(r, own), down);
  return {
    xMin: box.xMin / TWIPS,
    yMin: box.yMin / TWIPS,
    xMax: box.xMax / TWIPS,
    yMax: box.yMax / TWIPS,
  };
}

export const OWN_SPACE = newMatrix();

/**
 * `d`'s bounds in its own space as scripts are told them, in twips, for
 * getBounds and getRect: null for an object with nothing in it, its scroll's
 * size for a scrolled one, unless `scrolled` is false.
 */
export function ownTwips(
  d: DisplayObject,
  lines: boolean,
  scrolled = true,
  depth = 0,
): Rect | null {
  if (d.scroll !== null && scrolled) {
    return rectTwips(sizeOf(d.scroll), null);
  }

  if (!(d instanceof Container)) {
    const own = ownBounds(d, lines, true);
    return own && rectTwips(own, null);
  }

  const box = newBox();
  joinHeld(box, d, OWN_SPACE, lines, depth);
  return box.xMin === Number.POSITIVE_INFINITY ? null : box;
}

/** ownTwips in pixels. */
export function reportedBounds(d: DisplayObject, lines: boolean, depth = 0): Rect | null {
  const r = ownTwips(d, lines, true, depth);
  return (
    r && {
      xMin: r.xMin / TWIPS,
      yMin: r.yMin / TWIPS,
      xMax: r.xMax / TWIPS,
      yMax: r.yMax / TWIPS,
    }
  );
}

/**
 * `d`'s bounds as a hit test by them takes them, in its own space: a
 * scrolled object's the rectangle it shows, which lies there as its points
 * do, not that rectangle's size at the origin as getBounds has it (the
 * `scroll-hits` case).
 */
export function shownBounds(d: DisplayObject): Rect | null {
  return d.scroll ?? reportedBounds(d, true);
}

const placing = newMatrix();

/**
 * The box, in twips, around all that a 2D `d` holds, taken through `m`,
 * whose sides at `d`'s own matrix `width` and `height` are: a square turned
 * in a Sprite turned back is as wide as itself.
 */
export function heldThrough(d: DisplayObject, m: Matrix): Rect | null {
  twipsInto(placing, m);
  const box = newBox();
  if (d.scroll !== null) {
    joinTwips(box, sizeOf(d.scroll), placing);
  } else {
    joinHeld(box, d, placing, true);
  }

  return box.xMin === Number.POSITIVE_INFINITY ? null : box;
}

/** heldThrough's width, or its height, in twips: 0 for nothing. */
export function extentThrough(d: DisplayObject, m: Matrix, horizontal: boolean): number {
  let box: Rect | null;
  if (d.scroll === null && d instanceof Container && d.children.length > 0) {
    twipsInto(placing, m);
    const sides = horizontal ? "across" : "down";
    box = heldBox(d, placing, true, 0, keptBox(d, placing, true, sides), -1);
  } else {
    box = heldThrough(d, m);
  }

  if (box === null || box.xMin === Number.POSITIVE_INFINITY) {
    return 0;
  }

  return horizontal ? box.xMax - box.xMin : box.yMax - box.yMin;
}

/**
 * The scales a width or a height set gives `d`: all it holds taken through
 * its rotation and skew alone (heldThrough), with the sines its matrix has,
 * is the base; the side set scales to the value over its base, the other to
 * its size now over its own, both positive, and 0 where the base is.
 */
export function scalesForSize(
  d: DisplayObject,
  value: number,
  horizontal: boolean,
): [number, number] {
  const rotation = d.rotation || 0;
  const skew = d.skew;
  let turn: Matrix = IDENTITY;
  if (rotation !== 0 || skew !== 0) {
    const [sinR, cosR] = sinCos(rotation);
    const [sinQ, cosQ] = skew === 0 ? [sinR, cosR] : sinCos(rotation + skew);
    turn = { a: cosR, b: sinR, c: -sinQ, d: cosQ, tx: 0, ty: 0 };
  }

  const base = heldThrough(d, turn);
  if (base === null) {
    return [0, 0];
  }

  const baseWidth = (base.xMax - base.xMin) / TWIPS;
  const baseHeight = (base.yMax - base.yMin) / TWIPS;
  const other = extentThrough(d, d.matrix, !horizontal) / TWIPS;
  const width = horizontal ? value : other;
  const height = horizontal ? other : value;

  return [baseWidth === 0 ? 0 : width / baseWidth, baseHeight === 0 ? 0 : height / baseHeight];
}
