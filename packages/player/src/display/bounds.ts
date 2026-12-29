// A display object's bounds and hit tests (docs/architecture/rendering.md, "Bounds
// and hit tests"): a SWF shape's recorded rectangles, a drawing's true
// extent, a container's children's through their matrices.
import type { Line, Matrix } from "@swf2es/format";
import { glyphTurns, hitsGlyph } from "../text/static.js";
import {
  BitmapObject,
  Clips,
  Container,
  type DisplayObject,
  pickWork,
  ShapeObject,
  StaticTextObject,
  sinCos,
  TextObject,
  VideoObject,
} from "./display.js";
import {
  apply,
  behindEye,
  boxThrough,
  concat,
  contains,
  halfEven,
  invert,
  isProjective,
  overlaps,
  type Rect,
  transformRect,
  union,
} from "./geometry.js";
import { containerBounds, ownBounds, shapeBounds } from "./own-bounds.js";
import {
  childSincePicture,
  drawnMatrix,
  drawnPlace,
  drawnToStage,
  frameAround,
  HIDDEN,
  MOVED,
  NEW,
  pictureMade,
  pictures,
  sincePicture,
  stands,
  stoodStill,
  undrawn,
} from "./picture.js";
import { sliceFor, sliceLayers } from "./scale9.js";
import {
  facing,
  flatten,
  type Path,
  pointsOf,
  type ShapeLayer,
  type Stroke,
  windingAt,
} from "./shapes.js";
import { TagShape } from "./tag-shapes.js";
import { misses, testChecks } from "./test-bounds.js";
import { TextLineObject } from "./textline.js";
import type { ShapeCharacter } from "./timeline.js";
import {
  concatTwips,
  concatTwipsInto,
  invertTwips,
  isIdentity,
  joinCorners,
  joinPlaced,
  joinTwips,
  rectTwips,
  type TwipsMatrix,
  throughBoth,
  toStageTwipsInto,
  toUnitsInto,
  twipsInto,
  twipsMatrix,
} from "./twips.js";

const TWIPS = 20;
const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** The matrix from `d`'s space to the stage's (`stage` itself excluded), through every parent, scroll shifts and all. */
export function toStage(d: DisplayObject, stage: DisplayObject | null): Matrix {
  let m = d.placed;
  for (let p = d.parent; p && p !== stage; p = p.parent) {
    m = concat(m, p.placed);
  }

  return m;
}

/**
 * `d`'s bounds in its own space, its children's included: null for an
 * object with nothing in it. A scrolled object's are its scroll's size at
 * (0, 0), whatever it draws, as Flash reports them; masks clip none.
 * `drawn` takes a 3D object in another as drawn, not as reported
 * (placedRect), for the bitmap the other is drawn into. These are the
 * bounds of what is drawn; reportedBounds gives scripts theirs.
 */
export function bounds(d: DisplayObject, lines: boolean, drawn = false): Rect | null {
  return measure(d, lines, drawn, false);
}

/** The size of a scroll's rectangle at the origin: what a scrolled object is measured as, whatever it draws. */
export const sizeOf = (scroll: Rect): Rect => ({
  xMin: 0,
  yMin: 0,
  xMax: scroll.xMax - scroll.xMin,
  yMax: scroll.yMax - scroll.yMin,
});

/** A box with nothing in it, until joinTwips puts something there. */
export const newBox = (): Rect => ({
  xMin: Number.POSITIVE_INFINITY,
  yMin: Number.POSITIVE_INFINITY,
  xMax: Number.NEGATIVE_INFINITY,
  yMax: Number.NEGATIVE_INFINITY,
});

const newMatrix = (): TwipsMatrix => ({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });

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

const OWN_SPACE = newMatrix();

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
 * What Flash has for the bounds of an object with nothing in it, in twips: a
 * point far off, which goes through matrices as any does, 6710886.4 pixels
 * each way in the space of another object.
 */
export const NOTHING_TWIPS: Rect = {
  xMin: 0x7ffffff,
  yMin: 0x7ffffff,
  xMax: 0x7ffffff,
  yMax: 0x7ffffff,
};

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

const units = newMatrix();

/**
 * pixelBounds of `d`, in units of the renderer (toUnitsInto), `perPixel` of
 * them a pixel, `alone` with its own matrix only: its own box, where it would
 * lie without its own scroll (a scroll above shifts it, and one in it counts
 * as ever: the `scroll-hits` case), its place cut to a whole pixel toward 0,
 * its sides each out to whole ones; a point for `d` with nothing in it, or
 * where `point`.
 */
export function pixelBox(
  d: DisplayObject,
  stage: DisplayObject | null,
  perPixel: number,
  alone: boolean,
  point: boolean,
): { x: number; y: number; width: number; height: number } {
  if (alone) {
    twipsInto(units, d.matrix);
  } else {
    toUnitsInto(units, d.matrix, d.parent, stage, perPixel);
  }

  const own = point ? null : ownTwips(d, true, false);
  const box = newBox();
  if (own === null) {
    joinCorners(box, 0, 0, 0, 0, units);
  } else {
    joinCorners(box, own.xMin, own.yMin, own.xMax, own.yMax, units);
  }

  return {
    x: Math.trunc(box.xMin / perPixel) + 0,
    y: Math.trunc(box.yMin / perPixel) + 0,
    width: Math.ceil((box.xMax - box.xMin) / perPixel),
    height: Math.ceil((box.yMax - box.yMin) / perPixel),
  };
}

/** Extents for an offscreen render, including glyphs painted below a short embedded field. */
export function paintBounds(d: DisplayObject, lines: boolean, drawn = false): Rect | null {
  return measure(d, lines, drawn, true);
}

function measure(d: DisplayObject, lines: boolean, drawn: boolean, paint: boolean): Rect | null {
  if (d.scroll) {
    return sizeOf(d.scroll);
  }

  let r = ownBounds(d, lines);
  if (paint && r && d instanceof TextObject && d.embedFonts && d.model.text) {
    r.yMax = Math.max(r.yMax, d.top + d.textClipBottom(d.scrollV - 1));
  }

  if (d instanceof Container) {
    for (const child of d.children) {
      const b = measure(child, lines, drawn, paint);
      // A 3D child with a corner behind the eye is not drawn, and counts for nothing.
      if (b && !(child.space && behindEye(b, child.placed))) {
        // A scrolled child's rectangle lies where the child does, not where its scroll shifts
        // what it draws to (`placed`): Flash's bounds of the parent hold it there, and it is
        // drawn there.
        const flat = child.scroll && !child.space;
        r = union(r, flat ? transformRect(b, child.matrix) : placedRect(child, b, drawn));
      }
    }
  }

  return r;
}

/**
 * `r`, in the space of `d`, through `d`'s matrix into its parent's space.
 * A 3D object's is the box around what its plane draws in its projector's
 * space, out to whole pixels, taken back to its parent's as a box, as Flash
 * measures it: so under a rotated 2D parent its box there is the box of a
 * box, larger than what is drawn (the `three-d-bounds` case). In a 3D
 * parent, it is its box through its matrix3D's x and y rows, without
 * perspective, as its width is in adl; or, `drawn`, its plane's there,
 * which the parent's bitmap must hold.
 */
export function placedRect(d: DisplayObject, r: Rect, drawn = false): Rect {
  if (!d.space) {
    return transformRect(r, d.placed);
  }

  if (d.parent?.space) {
    return transformRect(r, drawn ? d.placed : d.flatPlaced);
  }

  const { own, back } = d.planes();
  const box = transformRect(r, own);
  return back ? boxThrough(box, back) : box;
}

/**
 * How far adl's bitmap of a filtered object reaches past each rectangle its
 * layer may be cut to (filteredRect in @swf2es/render), right and bottom,
 * in stage pixels: `solid`, a solid layer's, from the pixel the left edge
 * lies on as wide as the object rounded up; `edge`, another's, out to the
 * target's pixel the right edge lies on, a part of a stage pixel where the
 * target has several; `whole`, a ShaderFilter's, a pixel past the one the
 * right edge lies on (wholeBitmap).
 */
export interface BitmapEdges {
  solid: readonly number[];
  edge: readonly number[];
  whole: readonly number[];
}

export const NO_EDGES: BitmapEdges = { solid: [0, 0], edge: [0, 0], whole: [0, 0] };

/** Whether `a` and `b` reach as far past every rectangle. */
export function sameEdges(a: BitmapEdges, b: BitmapEdges): boolean {
  return (
    a === b ||
    (a.solid[0] === b.solid[0] &&
      a.solid[1] === b.solid[1] &&
      a.edge[0] === b.edge[0] &&
      a.edge[1] === b.edge[1] &&
      a.whole[0] === b.whole[0] &&
      a.whole[1] === b.whole[1])
  );
}

/** What bitmapEdges gathers: where all of the object reaches, and where its Shapes do. */
const edges = {
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
  shapeRight: 0,
  shapeBottom: 0,
  any: false,
};

const SNAP = 1e-6;

/**
 * Each object's bitmapEdges, as of the change it was measured at
 * (pickWork.changes) and for the transform and target it was measured for.
 */
const keptEdges = new WeakMap<
  DisplayObject,
  { at: number; key: readonly number[]; edges: BitmapEdges }
>();

/**
 * How far adl's bitmap of `o`, for its filters, reaches past the
 * rectangles its layer may be cut to (BitmapEdges), with `o` drawn through
 * a, b, c and d, its transform to the target in stage pixels, at a whole
 * pixel, into a target of `resolution` pixels a stage pixel. adl's bitmap
 * runs from the pixel its left edge lands on to the one its right edge
 * does, and a Shape's a pixel further right and down (a part of a pixel
 * past 5/8 counts: 0.6 drops, 0.7 holds), which a container holds where
 * its Shape reaches its edge (the `filter-chain-edges` case); where an
 * edge lands is where it is drawn, so a turned or scaled object's edges
 * are measured turned or scaled (`filter-edges-turned`).
 */
export function bitmapEdges(
  o: DisplayObject,
  a = 1,
  b = 0,
  c = 0,
  d = 1,
  resolution = 1,
): BitmapEdges {
  const kept = keptEdges.get(o);
  const key = kept?.key;
  if (
    kept !== undefined &&
    kept.at === pickWork.changes &&
    key?.[0] === a &&
    key[1] === b &&
    key[2] === c &&
    key[3] === d &&
    key[4] === resolution
  ) {
    return kept.edges;
  }

  const measured = measureEdges(o, a, b, c, d, resolution);
  keptEdges.set(o, { at: pickWork.changes, key: [a, b, c, d, resolution], edges: measured });
  return measured;
}

function measureEdges(
  o: DisplayObject,
  a: number,
  b: number,
  c: number,
  d: number,
  resolution: number,
): BitmapEdges {
  edges.any = false;
  edges.left = Number.POSITIVE_INFINITY;
  edges.top = Number.POSITIVE_INFINITY;
  edges.right = Number.NEGATIVE_INFINITY;
  edges.bottom = Number.NEGATIVE_INFINITY;
  edges.shapeRight = Number.NEGATIVE_INFINITY;
  edges.shapeBottom = Number.NEGATIVE_INFINITY;
  gatherEdges(o, a, b, c, d, 0, 0);
  if (!edges.any) {
    return NO_EDGES;
  }

  const r = pastBases(edges.left, edges.right, edges.shapeRight, resolution);
  const v = pastBases(edges.top, edges.bottom, edges.shapeBottom, resolution);
  return { solid: [r[0], v[0]], edge: [r[1], v[1]], whole: [r[2], v[2]] };
}

/** One axis of bitmapEdges, from `low` to `high` and a Shape's to `shape`: past the solid, the other and the whole rectangle. */
function pastBases(low: number, high: number, shape: number, resolution: number): number[] {
  const bitmap = Math.max(Math.ceil(high - SNAP), Math.floor(shape + 0.375 + SNAP) + 1);
  const r = Number.isFinite(resolution) && resolution > 0 ? resolution : 1;
  return [
    pastBy(bitmap - Math.floor(low + SNAP) - Math.ceil(high - low - SNAP)),
    pastBy(bitmap - Math.ceil(high * r - SNAP) / r),
    pastBy(bitmap - Math.floor(high + SNAP) - 1),
  ];
}

function pastBy(pixels: number): number {
  return Math.min(3, Math.max(0, pixels)) || 0;
}

/** `r`, in the space a to ty takes to the target, into `edges`; a Shape's too where `shape`. */
function addEdges(
  r: Rect,
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
  shape: boolean,
): void {
  const x0 = a * r.xMin + c * r.yMin;
  const x1 = a * r.xMax + c * r.yMin;
  const x2 = a * r.xMin + c * r.yMax;
  const x3 = a * r.xMax + c * r.yMax;
  const y0 = b * r.xMin + d * r.yMin;
  const y1 = b * r.xMax + d * r.yMin;
  const y2 = b * r.xMin + d * r.yMax;
  const y3 = b * r.xMax + d * r.yMax;
  const right = Math.max(x0, x1, x2, x3) + tx;
  const bottom = Math.max(y0, y1, y2, y3) + ty;
  edges.any = true;
  edges.left = Math.min(edges.left, Math.min(x0, x1, x2, x3) + tx);
  edges.top = Math.min(edges.top, Math.min(y0, y1, y2, y3) + ty);
  edges.right = Math.max(edges.right, right);
  edges.bottom = Math.max(edges.bottom, bottom);
  if (shape) {
    edges.shapeRight = Math.max(edges.shapeRight, right);
    edges.shapeBottom = Math.max(edges.shapeBottom, bottom);
  }
}

/**
 * `o`'s and its visible children's bounds through a to ty into `edges`,
 * passed as numbers so that the walk makes no matrix for each object.
 */
function gatherEdges(
  o: DisplayObject,
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
): void {
  const scroll = o.scroll;
  if (scroll) {
    // Its scroll's size at its origin, as measure has it, of no Shape.
    const r = {
      xMin: 0,
      yMin: 0,
      xMax: scroll.xMax - scroll.xMin,
      yMax: scroll.yMax - scroll.yMin,
    };
    addEdges(r, a, b, c, d, tx, ty, false);
    return;
  }

  const own = ownBounds(o, true);
  if (own) {
    addEdges(own, a, b, c, d, tx, ty, o instanceof ShapeObject);
  }

  if (!(o instanceof Container)) {
    return;
  }

  const children = o.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child.visible) {
      continue;
    }

    // A 3D child is measured as a box of its own, and holds no Shape's pixel.
    if (child.space) {
      const r = bounds(child, true, true);
      if (r) {
        addEdges(placedRect(child, r, true), a, b, c, d, tx, ty, false);
      }

      continue;
    }

    // A scrolled child's rectangle lies where the child does, as measure has it.
    const m = child.scroll ? child.matrix : child.placed;
    gatherEdges(
      child,
      m.a * a + m.b * c,
      m.a * b + m.b * d,
      m.c * a + m.d * c,
      m.c * b + m.d * d,
      m.tx * a + m.ty * c + tx,
      m.tx * b + m.ty * d + ty,
    );
  }
}

const upward = newMatrix();
const downward = newMatrix();

/**
 * `own`, a box in twips of `d`'s space, in `target`'s: as Flash takes it,
 * the box's corners to the stage, each to a twip, and from there each into
 * the target's space, to a twip again, even where the target is `d`'s
 * parent. So getBounds of a turned object is the box of a box, but of one
 * alone, however deep it is. The stage, or null, is a target like another, and
 * one scaled to nothing leaves the corners on the stage.
 */
export function boxIn(
  own: Rect,
  d: DisplayObject,
  target: DisplayObject | null,
  stage: DisplayObject | null,
): Rect {
  if (projects(d, stage) || projects(target, stage)) {
    const r = {
      xMin: own.xMin / TWIPS,
      yMin: own.yMin / TWIPS,
      xMax: own.xMax / TWIPS,
      yMax: own.yMax / TWIPS,
    };
    return rectTwips(boundsInThrough(d, target, stage, r), null);
  }

  toStageTwipsInto(upward, d.placed, d.parent, stage);
  if (target === null || target === stage) {
    return throughBoth(own, upward, OWN_SPACE);
  }

  toStageTwipsInto(downward, target.placed, target.parent, stage);
  return throughBoth(own, upward, invertTwips(downward) ?? OWN_SPACE);
}

/** Whether `d` or anything above it up to `stage` is seen in perspective. */
export function projects(d: DisplayObject | null, stage: DisplayObject | null): boolean {
  for (let o = d; o !== null && o !== stage; o = o.parent) {
    if (o.space !== null && isProjective(o.placed)) {
      return true;
    }
  }

  return false;
}

/** boxIn, in pixels, where a plane is on the way: up or down through a projective matrix. */
function boundsInThrough(
  d: DisplayObject,
  target: DisplayObject | null,
  stage: DisplayObject | null,
  own: Rect,
): Rect {
  const up = toStage(d, stage);
  const down =
    target === null || target === stage ? IDENTITY : (invert(toStage(target, stage)) ?? IDENTITY);
  if (!isProjective(up)) {
    return transformRect(own, concat(up, down));
  }

  // Through a plane: a 2D object's only up to where it and the target meet, so that a plane and
  // its inverse do not both go into it, out to whole pixels where they cancel.
  if (!d.space) {
    let common: DisplayObject | null = target;
    while (common && !common.encloses(d)) {
      common = common.parent;
    }

    if (target === null || !common || common === stage) {
      return transformRect(own, concat(up, down));
    }

    const toTarget = target === common ? IDENTITY : invert(toStage(target, common));
    return toTarget
      ? transformRect(own, concat(toStage(d, common), toTarget))
      : transformRect(own, concat(up, down));
  }

  // A 3D object's, as Flash measures it: the box on the stage, out to whole pixels, then that
  // box taken into the target's space, a box of a box (the `three-d-bounds` case).
  const box = transformRect(own, up);
  return down === IDENTITY ? box : boxThrough(box, down);
}

/**
 * Whether the point (x, y) is within `d`'s own bounds, or, for `shape`, on
 * what it or its children draw; a script's test by bounds is hitsBox. The
 * point is in the main root's space, as Flash
 * has it (the corpus's `displayobject_hittestpoint_root`): moving the root
 * moves nothing under the point, moving a loaded SWF's root does. The
 * shape test asks for a root above `d`, the bounds test does not, and
 * goes by the picture last drawn (Asked). `quality` is the stage's.
 * `pointer`, for the pointer's own pick (Probe), whose place is a pixel's
 * already, or finer on a stage shown larger, and which finds things where
 * they are: on what `d` shows, or, for a button's hit test state or a
 * hitArea ("area"), on all it holds, hidden or not. A hitArea is within
 * its own mask and the scrolls above it, but not the masks there: those
 * over its owner count, which the caller asks (Flash Player 32).
 */
export function hitsPoint(
  d: DisplayObject,
  x: number,
  y: number,
  shape: boolean,
  root: DisplayObject | null,
  quality = "HIGH",
  pointer: "shown" | "all" | "area" | null = null,
): boolean {
  const up = toStage(d, root);
  if (isProjective(up) && inHidden3D(d)) {
    return false;
  }

  // In 3D, the bounds are the box around what is drawn on the stage, as Flash tests them.
  if (!shape && isProjective(up)) {
    const r = reportedBounds(d, true);
    return r !== null && !behindEye(r, up) && contains(transformRect(r, up), x, y);
  }

  const toLocal = invert(up);
  if (!toLocal) {
    return false;
  }

  if (!shape) {
    const [lx, ly] = apply(toLocal, x, y);
    const r = shownBounds(d);
    return r !== null && contains(r, lx, ly);
  }

  // A mask is not drawn, and adl hits nothing of it, a script's or a timeline's, nor of what
  // is in it. Nor the stage's shape test, though the stage is a root for what a script puts
  // on it: the one root with no parent.
  // A text field that is one is a hitArea all the same (Flash Player 32).
  const field = pointer !== null && pointer !== "shown" && d instanceof TextObject;
  const stands = standing((field && d.parent) || d, root);
  if (stands === NOWHERE || (d.parent === null && d.loaderInfo !== null)) {
    return false;
  }

  if (pointer) {
    const probe = probeAt(x, y, root, quality);
    const [lx, ly] = apply(toLocal, probe.x, probe.y);
    const children = pointer === "shown" ? "shown" : "all";
    return drawnAt(d, lx, ly, probe, children) && !clippedAbove(d, probe, pointer !== "area");
  }

  ask(halfEven(x), halfEven(y), root, quality);
  const [nx, ny] = apply(toLocal, asked.now.x, asked.now.y);
  return answer(d, nx, ny, stands === STILL, true);
}

/**
 * Whether `d` itself draws at the pixel (x, y) of the stage, without asking
 * its children, for `container`'s getObjectsUnderPoint: by the picture last
 * drawn, as a script's shape test goes (Asked), and clipped by nothing above
 * `container`. Flash takes the point for one of the space `container` is in,
 * too: where that is not the stage's own, what the picture has at the point
 * is found only within its box there, and what it finds in no picture is
 * looked for there alone (the `hit-under` case). So is what is off the
 * stage, by Flash Player 32, where AIR finds none of it.
 */
export function drawsAt(
  d: DisplayObject,
  x: number,
  y: number,
  container: DisplayObject,
  stage: DisplayObject,
  quality: string,
): boolean {
  if (d.maskOf) {
    return false;
  }

  const toLocal = invert(toStage(d, stage));
  if (toLocal === null) {
    return false;
  }

  ask(x, y, stage, quality);
  asked.top = container;
  const { now } = asked;
  const space = container.parent;
  const shared = space === null || space === stage || isIdentity(toStage(space, stage));
  let hit: boolean;
  if (!underRoot(d) || (!shared && !pictured(d))) {
    hit = drawsIn(space, d);
  } else {
    const [nx, ny] = apply(toLocal, now.x, now.y);
    hit = (shared || inBox(d)) && answer(d, nx, ny, stoodStill(d, stage), false);
  }

  asked.top = null;
  now.root = null;
  asked.drawn.root = null;
  return hit;
}

/** Whether `d` itself draws at the point asked of, taken for one of `space`; what clips it does so on the stage. */
function drawsIn(space: DisplayObject | null, d: DisplayObject): boolean {
  const probe = { ...asked.now, root: space };
  const at = locally(d, probe);
  return (
    at !== null &&
    (d instanceof TextObject ? inBox(d) : ownAt(d, at[0], at[1], probe)) &&
    !clippedFrom(d, asked.now)
  );
}

/**
 * Whether Flash finds `d` by a picture, for getObjectsUnderPoint, the last
 * drawn or one a test made of it since: not a field nor a line of text, nor
 * a Bitmap it copies to the stage pixel by pixel.
 */
function pictured(d: DisplayObject): boolean {
  if (d instanceof TextObject || (d instanceof TextLineObject && d.drawing === null)) {
    return false;
  }

  const since = sincePicture(d);
  if (
    since === NEW ||
    since === HIDDEN ||
    (d.drawing !== null && d.drawing.changedAt > pictures.drawnAt)
  ) {
    const shape = d.drawing === null && d instanceof ShapeObject ? d.tested(true) : null;
    return d.firstTest !== null && stands(d.firstTest, d, shape);
  }

  return !(d instanceof BitmapObject && copied(d));
}

/** Whether nothing above a Bitmap, nor itself, has Flash draw it as a fill: a scale or a turn, an effect, a mask, a scroll. */
function copied(d: DisplayObject): boolean {
  for (let o: DisplayObject | null = d; o; o = o.parent) {
    const { colorTransform } = o;
    if (
      o.mask !== null ||
      o.scroll !== null ||
      o.filters.length > 0 ||
      o.blendMode !== "normal" ||
      (colorTransform !== null && (colorTransform.aMul !== 1 || colorTransform.aAdd !== 0))
    ) {
      return false;
    }
  }

  const { a, b, c, d: down } = toStage(d, null);
  return a === 1 && b === 0 && c === 0 && down === 1;
}

/**
 * What this object itself draws under the pointer, without asking its
 * children. The timeline's masks above it clip it too, as Flash picks (the
 * corpus's `mouse_pick_masking`): a list scrolled under a mask layer takes
 * no click where it is hidden.
 */
export function hitsOwnPoint(
  d: DisplayObject,
  x: number,
  y: number,
  root: DisplayObject,
  quality: string,
): boolean {
  if (!underRoot(d) || d.maskOf) {
    return false;
  }

  const toLocal = invert(toStage(d, root));
  if (!toLocal) {
    return false;
  }

  const probe = probeAt(x, y, root, quality);
  const [lx, ly] = apply(toLocal, probe.x, probe.y);
  return hitsOwnLocal(d, lx, ly, probe);
}

/**
 * hitsOwnPoint with the probe already in `d`'s own space, at (`lx`, `ly`):
 * the pointer's pick carries it down the list, making no matrix per object.
 */
export function hitsOwnLocal(d: DisplayObject, lx: number, ly: number, probe: Probe): boolean {
  if (!underRoot(d) || d.maskOf) {
    return false;
  }

  const hit =
    d instanceof TextObject
      ? inField(d, probe) && (!d.mask || inMask(d.mask, probe))
      : drawnAt(d, lx, ly, probe, null);

  // What clips it is asked only of a hit: a pick tests every object under its
  // containers, and finding the mask layers over one walks its siblings.
  return hit && !clippedAbove(d, probe) && !clippedByLayers(d, probe);
}

/**
 * Whether `probe`'s point is in the field's box, text there or not, and in
 * its scroll. Flash asks it of the point's pixel itself, not of a sample
 * in the pixel as it asks a shape, with the box's edges rounded to the
 * samples, a half to the even one, and in it (the `text-hits` and
 * `avm1-text-hits` cases). A turned field's edges are not rounded: how
 * Flash has them is not measured.
 */
function inField(d: TextObject, probe: Probe): boolean {
  const box = ownBounds(d, true);
  if (box === null) {
    return false;
  }

  const m = toStage(d, probe.root);
  const { px, py, samples } = probe;
  const { scroll } = d;
  if (!isProjective(m) && ((m.b === 0 && m.c === 0) || (m.a === 0 && m.d === 0))) {
    const covers = (r: Rect): boolean => {
      const on = transformRect(r, m);
      return (
        px >= halfEven(on.xMin * samples) / samples &&
        px <= halfEven(on.xMax * samples) / samples &&
        py >= halfEven(on.yMin * samples) / samples &&
        py <= halfEven(on.yMax * samples) / samples
      );
    };

    return covers(box) && (!scroll || covers(scroll));
  }

  const toLocal = invert(m);
  if (toLocal === null) {
    return false;
  }

  const [x, y] = apply(toLocal, px, py);
  return contains(box, x, y) && (!scroll || contains(scroll, x, y));
}

/**
 * Whether a mask or a scroll on `d` or above it, or for the pointer's own
 * pick (`clips`) a timeline's mask layer over it, leaves the probe out:
 * what clips a button clips its hit test state, tested as its child, which
 * a state that holds the button does not meet on its own way up.
 */
export function clippedAt(d: DisplayObject, probe: Probe, clips = false): boolean {
  return clippedFrom(d, probe) || (clips && clippedByLayers(d, probe));
}

/** Whether a mask, with `masks`, or a scroll above `d` leaves the probe out. */
function clippedAbove(d: DisplayObject, probe: Probe, masks = true): boolean {
  return clippedFrom(d.parent, probe, masks);
}

/** Whether a mask, with `masks`, or a scroll on `first` or above it leaves the probe out. */
function clippedFrom(first: DisplayObject | null, probe: Probe, masks = true): boolean {
  for (let p = first; p; p = p.parent) {
    if (masks && p.mask && !p.mask.encloses(p) && !inMask(p.mask, probe)) {
      return true;
    }

    const scroll = p.scroll;
    const at = scroll && locally(p, probe);
    if (scroll && at) {
      const [x, y] = at;
      if (!(x >= scroll.xMin && x < scroll.xMax && y >= scroll.yMin && y < scroll.yMax)) {
        return true;
      }
    }

    if (p === probe.asked?.top) {
      break;
    }
  }

  return false;
}

/** Whether any of the first `n` clip layers open leaves the probe out. */
function outsideLayers(clips: Clips, n: number, probe: Probe): boolean {
  for (let i = 0; i < n; i++) {
    if (!inMask(clips.masks[i], probe)) {
      return true;
    }
  }

  return false;
}

/** Whether a timeline's mask over `d` or over a container above it leaves the probe out. */
function clippedByLayers(d: DisplayObject, probe: Probe): boolean {
  for (let o = d; o.parent; o = o.parent) {
    const clips = new Clips();
    for (const child of o.parent.children) {
      const n = clips.enter(child);
      if (child !== o) {
        continue;
      }

      if (outsideLayers(clips, n, probe)) {
        return true;
      }

      break;
    }
  }

  return false;
}

/** The point a shape test asks of, in the root's space: masks are found from it. */
export interface Probe {
  x: number;
  y: number;
  /** The point whose pixel's sample it is, and the samples a side: a text field's box is asked of them. */
  px: number;
  py: number;
  samples: number;
  root: DisplayObject | null;
  /**
   * The script's test it is of; null for the pointer's own pick, which
   * finds things where they are, and of a blending MorphShape the last
   * blend, as Flash's pointer does.
   */
  asked: Asked | null;
}

/**
 * A script's shape test. Flash asks it of the picture it last drew, not of
 * where things have been put since, and finds of each object only what is
 * in the box around where it is by now, on the stage's axes: one moved by
 * 5 is hit where it was but for its first 5, one moved by its width
 * nowhere, until the next frame is drawn (the `hit-drawn` and
 * `avm1-hit-drawn` cases). What is in no picture is tested where it is.
 */
interface Asked {
  /** The probe into the picture, in the root's space as it was drawn. */
  drawn: Probe;
  /** The same into what is there now, for what is in no picture. */
  now: Probe;
  /** The point's pixel, for the boxes, and how many samples a side it is drawn with. */
  x: number;
  y: number;
  samples: number;
  /** The container a getObjectsUnderPoint is of, above which nothing clips; null for another test. */
  top: DisplayObject | null;
}

/** The one test asked at a time: scripts ask thousands a frame, and none runs within one. */
const asked: Asked = {
  drawn: { x: 0, y: 0, px: 0, py: 0, samples: 4, root: null, asked: null },
  now: { x: 0, y: 0, px: 0, py: 0, samples: 4, root: null, asked: null },
  x: 0,
  y: 0,
  samples: 4,
  top: null,
};
asked.drawn.asked = asked;
asked.now.asked = asked;

/** A script is to test by its shape what is at the pixel (x, y) of `root`'s space, which answer does. */
function ask(x: number, y: number, root: DisplayObject | null, quality: string): void {
  const { now, drawn } = asked;
  const inset = insetOf(quality);
  now.x = x - inset - NUDGE;
  now.y = y + inset;
  now.px = x;
  now.py = y;
  now.samples = samplesOf(quality);
  now.root = root;
  drawn.x = now.x;
  drawn.y = now.y;
  drawn.px = x;
  drawn.py = y;
  drawn.samples = now.samples;
  drawn.root = root;
  asked.x = x;
  asked.y = y;
  asked.samples = now.samples;
  asked.top = null;
}

/**
 * The test asked of `d`, and with `children` of what is in it, the probe at
 * (nx, ny) in its space where it is by now. `still` is stoodStill's. With
 * `children` it is a hit test, which masks above `d` do not clip, though
 * scrolls do; they do clip getObjectsUnderPoint's, without (Flash Player
 * 32).
 */
function answer(
  d: DisplayObject,
  nx: number,
  ny: number,
  still: boolean,
  children: boolean,
): boolean {
  const { now } = asked;
  const alone = !children || !(d instanceof Container) || d.children.length === 0;
  let hit: boolean;
  if (still && alone && d.mask === null && d.scroll === null && ownUnchanged(d)) {
    // The most asked of all, one thing where it was drawn, comes to the one question.
    hit = ownAt(d, nx, ny, now);
    if (hit) {
      pictureUnshown(d, sincePicture(d));
      hit = !clippedAbove(d, now, !children);
    }
  } else {
    // A drawing moved is hit in its box alone, which is asked before where it was.
    hit = (still || !alone || d.drawing === null || inBox(d)) && meets(d, nx, ny, still, children);
  }

  // Nothing of a player is held on to once it is answered.
  asked.now.root = null;
  asked.drawn.root = null;
  return hit;
}

function meets(
  d: DisplayObject,
  nx: number,
  ny: number,
  still: boolean,
  children: boolean,
): boolean {
  const { now, drawn } = asked;
  const { root } = now;
  // The point is the root's where it is by now, and meets there what was there.
  if (!still && root !== null && sincePicture(root) === MOVED) {
    const back = invert(drawnToStage(root, null));
    if (back !== null) {
      [drawn.x, drawn.y] = apply(concat(toStage(root, null), back), now.x, now.y);
    }
  }

  let since = sincePicture(d);
  let x = nx;
  let y = ny;
  if (since === MOVED) {
    const place = locally(d, drawn);
    if (place === null) {
      // Drawn as nothing, at a scale of 0.
      since = NEW;
    } else {
      [x, y] = place;
    }
  }

  return (
    askedAt(d, x, y, nx, ny, since, children) &&
    !clippedAbove(d, since === NEW ? now : drawn, !children)
  );
}

/** The probe a script asks `d` with, where it asks of `d`'s place alone: into the picture, or into what is there now. */
function probeFor(d: DisplayObject, probe: Probe): Probe {
  return probe.asked === null ? probe : sincePicture(d) === NEW ? asked.now : asked.drawn;
}

/** Whether `probe` is a script's into the picture last drawn. */
function intoPicture(probe: Probe): boolean {
  return probe === asked.drawn;
}

/** `probe` in `d`'s own space, as `d` was drawn for one into the picture; null where there is no way there. */
function locally(d: DisplayObject, probe: Probe): [number, number] | null {
  const toLocal = invert(toProbed(d, probe));
  return toLocal && apply(toLocal, probe.x, probe.y);
}

/** Where `d` is in the space `probe` is in, as it was drawn for one into the picture. */
function toProbed(d: DisplayObject, probe: Probe): Matrix {
  return intoPicture(probe) ? drawnToStage(d, probe.root) : toStage(d, probe.root);
}

/**
 * Whether a script's test meets `d` or, with `children`, what is in it,
 * within the scrolls and the masks that clip them. The probe is at (x, y)
 * in `d`'s space as it was drawn, at (nx, ny) as it is by now, and `since`
 * is what became of `d` in between (picture.ts), (x, y) being (nx, ny) but
 * for one MOVED. What its test bounds have the point miss is passed over
 * (test-bounds.ts).
 */
function askedAt(
  d: DisplayObject,
  x: number,
  y: number,
  nx: number,
  ny: number,
  since: number,
  children: boolean,
): boolean {
  const probe = since === NEW ? asked.now : asked.drawn;
  // Flash finds a text field where it is, as it does a Bitmap.
  if (d instanceof TextObject) {
    return inField(d, asked.now) && (!d.mask || inMask(d.mask, probe));
  }

  const scroll = d.scroll;
  if (scroll && !(x >= scroll.xMin && x < scroll.xMax && y >= scroll.yMin && y < scroll.yMax)) {
    return false;
  }

  if (children && d instanceof Container && !inFull && misses(d, since, x, y, nx, ny)) {
    if (testChecks.on) {
      checkMissed(d, x, y, nx, ny, since);
    }

    return false;
  }

  if (d.mask && !d.mask.encloses(d) && !inMask(d.mask, probe)) {
    return false;
  }

  if (ownAskedAt(d, x, y, nx, ny, since)) {
    return true;
  }

  if (!children || !(d instanceof Container)) {
    return false;
  }

  // Masks and clip layers as drawnAt has them.
  let clips: Clips | null = null;
  for (const child of d.children) {
    if (child.clipDepth > 0) {
      clips ??= new Clips();
    }

    const n = clips ? clips.enter(child) : 0;
    if (child.clipDepth !== 0 || child.maskOf !== null) {
      continue;
    }

    const toChild = invert(child.placed);
    if (!toChild || (child.space && hidden3D(child))) {
      continue;
    }

    let from = childSincePicture(child, since);
    const now = apply(toChild, nx, ny);
    let drawn = now;
    if (from === MOVED) {
      const back = child.movedAt > pictures.drawnAt ? invert(drawnPlace(child)) : toChild;
      if (back === null) {
        from = NEW;
      } else {
        drawn = apply(back, x, y);
      }
    }

    if (
      !(clips && outsideLayers(clips, n, probe)) &&
      askedAt(child, drawn[0], drawn[1], now[0], now[1], from, true)
    ) {
      return true;
    }
  }

  return false;
}

/** Whether askedAt goes through all, passing over nothing. */
let inFull = false;

/** Throws where a test in full finds something in `d`, passed over, or makes a picture of it (testChecks). */
function checkMissed(
  d: DisplayObject,
  x: number,
  y: number,
  nx: number,
  ny: number,
  since: number,
): void {
  const { clock } = pictures;
  inFull = true;
  try {
    if (askedAt(d, x, y, nx, ny, since, true) || pictures.clock !== clock) {
      throw new Error(`a shape test at (${x}, ${y}) passed over what is there in ${d.name}`);
    }
  } finally {
    inFull = false;
  }
}

/** askedAt of what `d` itself draws. */
function ownAskedAt(
  d: DisplayObject,
  x: number,
  y: number,
  nx: number,
  ny: number,
  since: number,
): boolean {
  const { drawing } = d;
  const { drawn, now } = asked;
  // Flash finds a Bitmap, a Video and a TextLine where they are.
  if (
    d instanceof BitmapObject ||
    d instanceof VideoObject ||
    (drawing === null && d instanceof TextLineObject)
  ) {
    return ownAt(d, nx, ny, now);
  }

  const shape = drawing === null && d instanceof ShapeObject ? d : null;
  if (drawing === null && shape === null && !(d instanceof StaticTextObject)) {
    return false;
  }

  // A drawing changed since is in no picture; a shape given another, or another ratio, is, as it was.
  const { drawnAt, flushedAt } = pictures;
  let state = since;
  if (drawing !== null && drawing.changedAt > drawnAt) {
    state = NEW;
  } else if (shape !== null && shape.reshapedAt > drawnAt) {
    state = since === HIDDEN || shape.reshapedAt < flushedAt ? NEW : Math.max(since, MOVED);
  }

  if (state !== MOVED && state !== NEW) {
    const hit = ownAt(d, x, y, drawn);
    if (hit) {
      pictureUnshown(d, state);
    }

    return hit;
  }

  const r = drawnBounds(d, false);
  const boxed = r !== null && contains(r, nx, ny);
  const first = d.firstTest;
  if (state === MOVED) {
    if (ownAt(d, x, y, drawn)) {
      return inBox(d);
    }

    // Drawn off the stage, or scrolled out, it was in no picture: asked last, of few.
    if (!(boxed || first !== null) || wasShown(d)) {
      return false;
    }
  }

  if (first !== null && stands(first, d, shape ? shape.tested(true) : null)) {
    const back = invert(first.toStage);
    if (back === null) {
      return false;
    }

    const { x: px, y: py, root } = now;
    const [sx, sy] = root === null ? [px, py] : apply(toStage(root, null), px, py);
    return ownAt(d, ...apply(back, sx, sy), now, first.shape) && inBox(d);
  }

  if (!boxed) {
    return false;
  }

  if (!undrawn(d) && inBox(d)) {
    const made = shape ? shape.tested(false) : null;
    d.firstTest = {
      at: pictureMade(),
      toStage: toStage(d, null),
      shape: made,
      lasting: false,
    };
  }

  return ownAt(d, nx, ny, now);
}

/** Whether what `d` itself draws is what was last drawn; never of a text field, which is met by its box. */
function ownUnchanged(d: DisplayObject): boolean {
  if (d.drawing !== null) {
    return d.drawing.changedAt <= pictures.drawnAt;
  }

  return d instanceof ShapeObject ? d.reshapedAt <= pictures.drawnAt : !(d instanceof TextObject);
}

/** `d` is hit where it was last drawn, but in no picture there, hidden or out of sight: Flash makes one of it. */
function pictureUnshown(d: DisplayObject, since: number): void {
  if (since === HIDDEN || (offStage(d) && !wasShown(d))) {
    const shape = d.drawing === null && d instanceof ShapeObject ? d.tested(false) : null;
    d.firstTest = {
      at: pictureMade(),
      toStage: toStage(d, null),
      shape,
      lasting: true,
    };
  }
}

/** The bounds of what `d` itself draws, its lines included: as last drawn where `drawn`, else as it is by now. */
function drawnBounds(d: DisplayObject, drawn: boolean): Rect | null {
  return d.drawing === null && d instanceof ShapeObject
    ? shapeBounds(d.tested(drawn), true)
    : ownBounds(d, true);
}

/**
 * Whether the pixel asked of is in the box around what `d` itself draws,
 * where it is by now, to the sample: in the root's space, or, for
 * getObjectsUnderPoint, in the one its container is in.
 */
function inBox(d: DisplayObject): boolean {
  const r = drawnBounds(d, false);
  if (r === null) {
    return false;
  }

  const { samples, top, now } = asked;
  const box = transformRect(r, toStage(d, top === null ? now.root : top.parent));
  const x = asked.x * samples;
  const y = asked.y * samples;
  return (
    x >= halfEven(box.xMin * samples) &&
    x <= halfEven(box.xMax * samples) &&
    y >= halfEven(box.yMin * samples) &&
    y <= halfEven(box.yMax * samples)
  );
}

/** Whether the pixel asked of is outside the frame of `d`'s stage. */
function offStage(d: DisplayObject): boolean {
  const frame = frameAround(d);
  return frame !== undefined && !contains(frame, asked.x, asked.y);
}

/**
 * Whether any of what `d` itself draws was shown as the stage was last
 * drawn: its box, to the sample, within the scrolls above it and the
 * stage's frame, their edges included. A mask counts for nothing here, and
 * a stage a host shows more of than its frame is not told.
 */
function wasShown(d: DisplayObject): boolean {
  const { samples } = asked;
  let r = drawnBounds(d, true);
  if (r === null) {
    return false;
  }

  let p = d;
  for (let m = IDENTITY; ; p = p.parent) {
    if (p.scroll && !overlaps(transformRect(r, m), p.scroll)) {
      return false;
    }

    m = concat(m, drawnPlace(p));
    if (p.parent === null) {
      r = transformRect(r, m);
      break;
    }
  }

  const frame = frameAround(p);
  return (
    frame === undefined ||
    (halfEven(r.xMax * samples) >= frame.xMin * samples &&
      halfEven(r.xMin * samples) <= frame.xMax * samples &&
      halfEven(r.yMax * samples) >= frame.yMin * samples &&
      halfEven(r.yMin * samples) <= frame.yMax * samples)
  );
}

/**
 * How far left of its sample a probe is put, in pixels: a diagonal at 45
 * degrees between whole points passes through the sample itself, and Flash
 * finds the sample left of it (displayobject_hittestpoint_boundary).
 */
const NUDGE = 1 / 1024;

/**
 * The probe of a shape test at (x, y). Flash tests one of the samples it
 * draws a pixel's edges with, 4 a side at high quality and best, 2 at medium
 * and 1 at low: of the pixel left of the point and below it, the sample
 * nearest the point. So a point on a shape's top or right edge hits, one on
 * its left or bottom edge does not (the hit-edges cases, and Flash Player
 * 32's pointer).
 */
export function probeAt(x: number, y: number, root: DisplayObject | null, quality: string): Probe {
  const inset = insetOf(quality);
  return {
    x: x - inset - NUDGE,
    y: y + inset,
    px: x,
    py: y,
    samples: samplesOf(quality),
    root,
    asked: null,
  };
}

/** Half a sample's side at `quality`. */
function insetOf(quality: string): number {
  return 0.5 / samplesOf(quality);
}

/** How many samples a side a pixel has at `quality`. */
function samplesOf(quality: string): number {
  return quality === "LOW" ? 1 : quality === "MEDIUM" ? 2 : 4;
}

/**
 * `v`, of a point a script tests, cut to whole twips toward 0 as Flash cuts
 * it before anything else: 100.54 is 100.5, and so a pixel's half (the
 * `hit-halves` cases).
 */
export function cutToTwips(v: number): number {
  return Math.trunc(v * 20) / 20;
}

/**
 * The shape a test meets of `d`: for a script's, the picture's or, of what
 * is in none, its own; for the pointer's, where a MorphShape was placed at
 * another ratio since the last frame passed, its last blend, and otherwise
 * its ratio's, made now where no frame drawn made it.
 */
function testedShape(d: DisplayObject, probe: Probe): ShapeCharacter | null {
  if (d.drawing !== null || !(d instanceof ShapeObject)) {
    return null;
  }

  if (probe.asked !== null) {
    return d.tested(intoPicture(probe));
  }

  return d.blending ? d.shape : d.drawn();
}

/**
 * Whether the probe is in what `mask` covers, where it is, as Flash finds
 * it: by how often the edges of all in the mask run around it, summed. A 3D
 * mask covers all.
 */
function inMask(mask: DisplayObject, probe: Probe): boolean {
  // A 3D mask clips nothing, as Flash draws it.
  if (mask.space) {
    return true;
  }

  // A script's, the mask as it was drawn too, whatever is in its box by now.
  const from = probeFor(mask, probe);
  const m = toProbed(mask, from);
  const toLocal = invert(m);
  if (toLocal === null) {
    return false;
  }

  const [x, y] = apply(toLocal, from.x, from.y);
  return turnsIn(mask, x, y, from, flips(m) ? -1 : 1) !== 0;
}

/** Whether `m` turns what it is applied to over. */
function flips(m: Matrix): boolean {
  return m.a * m.d - m.b * m.c < 0;
}

/**
 * How often the edges of all in a mask, `d` and what is in it, run around
 * (x, y) in `d`'s space, one way on the screen against one the other
 * (display/mask-shapes.ts); `way` is -1 where `d` is turned over there.
 * What of it is hidden, masks or is scrolled out counts as the rest does.
 */
function turnsIn(d: DisplayObject, x: number, y: number, probe: Probe, way: number): number {
  let turns = ownTurns(d, x, y, probe, way);
  if (d instanceof Container) {
    const pictured = intoPicture(probe);
    for (const child of d.children) {
      const place = pictured ? drawnPlace(child) : child.placed;
      const toChild = invert(place);
      if (toChild && !(child.space && hidden3D(child))) {
        const [cx, cy] = apply(toChild, x, y);
        turns += turnsIn(child, cx, cy, probe, flips(place) ? -way : way);
      }
    }
  }

  return turns;
}

/** turnsIn's, of what `d` itself draws. */
function ownTurns(d: DisplayObject, x: number, y: number, probe: Probe, way: number): number {
  if (d instanceof BitmapObject || d instanceof VideoObject) {
    return ownAt(d, x, y, probe) ? way : 0;
  }

  if (d instanceof StaticTextObject) {
    return way * glyphTurns(d.definition, d.glyphs.glyphs, x, y);
  }

  const { drawing } = d;
  if (!drawing) {
    const shape = testedShape(d, probe);
    // Paths let go of are read again only for a point near them (ownAt).
    if (!shape || (shape instanceof TagShape && shape.mask.bounded && shape.outside(x, y))) {
      return 0;
    }

    const contours = shape.mask.hits(() => toProbed(d, probe));
    return way * turnsOf(contours, x, y);
  }

  const culled = drawing.culled && turnedOver(d, intoPicture(probe));
  let turns = 0;
  let lines = 0;
  for (const layer of facing(drawing.layers, culled, drawing.version)) {
    for (const { contours } of layer.fills) {
      turns += turnsOf(contours, x, y);
    }

    for (const mesh of layer.meshes ?? []) {
      turns += meshTurns(mesh.positions, x, y);
    }

    // drawPath's and drawTriangles' alone cover, wound one way on the screen however they are drawn.
    for (const stroke of layer.strokes) {
      if ((stroke.path || stroke.triangles) && onStroke(stroke, x, y)) {
        lines++;
      }
    }
  }

  return way * turns - lines;
}

/** How often `contours` run around (x, y), summed. */
function turnsOf(contours: readonly Path[], x: number, y: number): number {
  let turns = 0;
  for (const contour of contours) {
    const box = boxOf(contour);
    if (near(box, x, y, 0)) {
      turns += windingAt(flatOf(contour, box).points, x, y);
    }
  }

  return turns;
}

/** Whether (x, y) is on the line as `stroke` draws it. */
function onStroke({ line, paths }: Stroke, x: number, y: number): boolean {
  const half = Math.max(line.width / TWIPS, 1) / 2;
  for (const path of paths) {
    const box = boxOf(path);
    if (near(box, x, y, half) && nearPolyline(flatOf(path, box).points, x, y, half, line)) {
      return true;
    }
  }

  return false;
}

/** Under no SWF's root, or a mask or in one: no shape test meets it. */
const NOWHERE = 0;
/** As stoodStill has it. */
const STILL = 1;
const STIRRED = 2;

/** underRoot, withinMask and stoodStill of `d` in one walk, for the scripts that test thousands a frame. */
function standing(d: DisplayObject, root: DisplayObject | null): number {
  const { drawnAt, lostAt } = pictures;
  let still = lostAt <= drawnAt;
  let within = root === null;
  let under = false;
  for (let p: DisplayObject | null = d; p; p = p.parent) {
    if (p.maskOf !== null || p.clipDepth > 0) {
      return NOWHERE;
    }

    if (p.movedAt > drawnAt) {
      still = false;
    }

    if (!under && (p.loaderInfo || p.avm1Root)) {
      under = true;
    }

    if (p === root) {
      within = true;
    }
  }

  return under ? (still && within ? STILL : STIRRED) : NOWHERE;
}

/** Whether a SWF's root, the main one's or a loaded one's, is `d` or above it. */
function underRoot(d: DisplayObject): boolean {
  for (let o: DisplayObject | null = d; o; o = o.parent) {
    if (o.loaderInfo || o.avm1Root) {
      return true;
    }
  }

  return false;
}

/**
 * Whether (x, y), in `d`'s space, is on a fill or a line of `d` or of a
 * child, or in the box of a text field, within the scroll and the masks
 * that clip it: of the children shown, of all of them, or of none.
 */
function drawnAt(
  d: DisplayObject,
  x: number,
  y: number,
  probe: Probe,
  children: "shown" | "all" | null,
): boolean {
  const scroll = d.scroll;
  if (scroll && !(x >= scroll.xMin && x < scroll.xMax && y >= scroll.yMin && y < scroll.yMax)) {
    return false;
  }

  if (d.mask && !d.mask.encloses(d) && !inMask(d.mask, probe)) {
    return false;
  }

  if (d instanceof TextObject ? inField(d, probe) : ownAt(d, x, y, probe)) {
    return true;
  }

  if (children !== null && d instanceof Container) {
    // Masks are not drawn; a timeline's clip no hit test, as Flash's do not. What a clip
    // layer clips is hit only where the layer covers the probe: a clip that plays its mask
    // to an empty frame hides a part from a shape test too (adl, avm1-hit-test-under-mask).
    let clips: Clips | null = null;
    const pictured = intoPicture(probe);
    for (const child of d.children) {
      if (child.clipDepth > 0) {
        clips ??= new Clips();
      }

      const n = clips ? clips.enter(child) : 0;
      if (
        child.clipDepth !== 0 ||
        child.maskOf !== null ||
        (children === "shown" && !child.visible)
      ) {
        continue;
      }

      const toChild = invert(pictured ? drawnPlace(child) : child.placed);
      if (
        toChild &&
        !(child.space && hidden3D(child)) &&
        !(clips && outsideLayers(clips, n, probe)) &&
        drawnAt(child, ...apply(toChild, x, y), probe, children)
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Whether (x, y), in `d`'s space, is on what `d` itself draws, as drawnAt
 * asks it.
 */
function ownAt(
  d: DisplayObject,
  x: number,
  y: number,
  probe: Probe,
  shape = testedShape(d, probe),
): boolean {
  // A Bitmap is hit, and masks, over its whole rectangle, transparent pixels and all.
  if (d instanceof BitmapObject) {
    const store = d.store;
    return !!store && !store.disposed && x >= 0 && x < store.width && y >= 0 && y < store.height;
  }

  // So is a Video that shows a picture; one that shows none is not hit.
  if (d instanceof VideoObject) {
    return x >= 0 && x < d.boxWidth && y >= 0 && y < d.boxHeight && d.picture !== null;
  }

  if (d instanceof StaticTextObject) {
    return hitsGlyph(d.definition, d.glyphs.glyphs, x, y);
  }

  if (d instanceof TextLineObject && contains(d.line.bounds, x, y)) {
    return true;
  }

  // By how the picture has it, for a script's test of what is in it.
  const pictured = intoPicture(probe);
  const drawing = d.drawing;
  let layers: ShapeLayer[] = drawing
    ? facing(drawing.layers, drawing.culled && turnedOver(d, pictured), drawing.version)
    : (shape?.layers ?? []);
  // A 9-slice is hit where it is drawn, its layers as the renderer moves them, and only within
  // its own bounds as drawn unsliced: adl misses an owner's fill that a wider child stretched
  // past them.
  const own =
    layers.length > 0 && (d.scale9Grid || d.parent?.scale9Grid) ? sliceFor(d, pictured) : null;
  if (own) {
    const r = ownBounds(d, true);
    layers =
      r && contains(r, x, y) ? sliceLayers(layers, own.slice, own.m, d.drawing?.version) : [];
  }

  // A library shape's paths, which it may have let go of (tag-shapes.ts), read only for a point
  // near them: a script's or AVM1's shape test of a container asks every shape in it.
  if (!own && shape instanceof TagShape && shape.outside(x, y)) {
    layers = [];
  }

  for (const layer of layers) {
    for (const { contours, winding } of layer.fills) {
      // Inside by the fill's rule: its contours' turns around the point sum to
      // an odd number for even-odd, to other than 0 for non-zero.
      const turns = turnsOf(contours, x, y);
      if (winding === "nonZero" ? turns !== 0 : turns % 2 !== 0) {
        return true;
      }
    }

    if (layer.meshes?.some((mesh) => meshTurns(mesh.positions, x, y, true) !== 0)) {
      return true;
    }

    for (const stroke of layer.strokes) {
      if (onStroke(stroke, x, y)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Whether `d` is turned over on the stage, which decides the triangles a
 * culled drawTriangles keeps there: as the renderer draws it, within a 3D
 * object's own space, or with `drawn` as it last did.
 */
function turnedOver(d: DisplayObject, drawn: boolean): boolean {
  let turned = false;
  for (let o: DisplayObject | null = d; o && !o.space; o = o.parent) {
    const m = drawn ? drawnMatrix(o) : o.matrix;
    if (m.a * m.d - m.b * m.c < 0) {
      turned = !turned;
    }
  }

  return turned;
}

/**
 * How often the triangles, three points of `positions` each, run around
 * (x, y), summed; with `any` those of the first that does.
 */
function meshTurns(positions: Float32Array, x: number, y: number, any = false): number {
  let turns = 0;
  const triangle = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < positions.length; i += 6) {
    for (let k = 0; k < 6; k++) {
      triangle[k] = positions[i + k];
    }

    turns += windingAt(triangle, x, y);
    if (any && turns !== 0) {
      break;
    }
  }

  return turns;
}

/** Whether `d` or a 3D object above it has a corner behind the eye, so that none of `d` is drawn. */
function inHidden3D(d: DisplayObject): boolean {
  for (let p: DisplayObject | null = d; p; p = p.parent) {
    if (p.space && hidden3D(p)) {
      return true;
    }
  }

  return false;
}

/** Whether a 3D object has a corner behind the eye, which Flash draws none of, and hits none of. */
export function hidden3D(d: DisplayObject): boolean {
  const r = bounds(d, true);
  return r !== null && behindEye(r, d.placed);
}

/** The box around a path, as of its length: a drawing's paths grow as lineTo adds to them. */
interface Box {
  length: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

/** A path as hit tests read it: its polygon, and the box around it. */
interface Flat extends Box {
  points: number[];
}

/**
 * Each path's box, kept as every hit test asks it of every shape under the
 * point's ancestors: its points' and control points', which hold its curves,
 * until a point is near it, then its flattening. A drawing redrawn on every
 * frame has new paths each time, most of them far from the pointer, which
 * were flattened for their box alone. One map for both: the look-up is a good
 * part of what a test of one thing standing still costs.
 */
const boxes = new WeakMap<Path, Box>();

/** The path's box: its flattening's where that was made, else its points' and control points'. */
function boxOf(path: Path): Box {
  const kept = boxes.get(path);
  if (kept && kept.length === path.length) {
    return kept;
  }

  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (let i = 0; i < path.length; ) {
    const end = i + 1 + pointsOf(path[i]) * 2;
    for (let k = i + 1; k < end; k += 2) {
      xMin = Math.min(xMin, path[k]);
      xMax = Math.max(xMax, path[k]);
      yMin = Math.min(yMin, path[k + 1]);
      yMax = Math.max(yMax, path[k + 1]);
    }

    i = end;
  }

  const box = { length: path.length, xMin, yMin, xMax, yMax };
  boxes.set(path, box);

  return box;
}

/** The path flattened: `box` itself where boxOf gave its flattening. */
function flatOf(path: Path, box: Box): Flat {
  return "points" in box ? (box as Flat) : flattened(path);
}

/** Whether (x, y) is within `half` of the box, as it must be to be in or on its path. */
function near(box: Box, x: number, y: number, half: number): boolean {
  // Negated, so a box made NaN by a drawing's NaN point rules nothing out:
  // the full test then skips only the NaN edges, as it did.
  return !(
    x < box.xMin - half ||
    x > box.xMax + half ||
    y < box.yMin - half ||
    y > box.yMax + half
  );
}

/** The path flattened, which its box is from then on. */
function flattened(path: Path): Flat {
  const points = flatten(path);
  let [xMin, yMin, xMax, yMax] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 2) {
    xMin = Math.min(xMin, points[i]);
    xMax = Math.max(xMax, points[i]);
    yMin = Math.min(yMin, points[i + 1]);
    yMax = Math.max(yMax, points[i + 1]);
  }

  const flat = {
    length: path.length,
    points,
    xMin,
    yMin,
    xMax,
    yMax,
  };
  boxes.set(path, flat);
  return flat;
}

/**
 * Whether (px, py) is within `half` of any segment of the polyline, as `line`
 * strokes it: its joints taken as round, and, where the polyline does not
 * close, a cap of its own past an end, none or square, in place of a round one.
 */
function nearPolyline(points: number[], px: number, py: number, half: number, line: Line): boolean {
  const last = points.length - 2;
  // Where a cap is other than round, the only one the plain distance gives.
  const capped =
    (line.startCap !== 0 || line.endCap !== 0) &&
    (points[0] !== points[last] || points[1] !== points[last + 1]);
  for (let i = 2; i <= last; i += 2) {
    const ax = points[i - 2];
    const ay = points[i - 1];
    const dx = points[i] - ax;
    const dy = points[i + 1] - ay;
    const length2 = dx * dx + dy * dy;
    const along = length2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / length2;
    let t = Math.max(0, Math.min(1, along));
    if (capped && t !== along) {
      const cap = along < 0 ? (i === 2 ? line.startCap : 0) : i === last ? line.endCap : 0;
      if (cap === 1) {
        continue;
      }

      // Square: the segment itself, on by half the width.
      if (cap === 2) {
        const past = half / Math.sqrt(length2);
        t = Math.max(-past, Math.min(1 + past, along));
      }
    }

    if (Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= half) {
      return true;
    }
  }

  return false;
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
