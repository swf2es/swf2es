// Places as Flash's own matrices give them, to the twip and the single
// float, for what scripts read of them: ported from Ruffle
// (https://github.com/ruffle-rs/ruffle), render/src/matrix.rs, MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import type { Matrix } from "@swf2es/format";
import type { DisplayObject } from "./display.js";
import { halfEven, invert, type Rect } from "./geometry.js";

/**
 * A matrix as Flash keeps one: a, b, c and d single floats, the
 * translation in whole twips.
 */
export interface TwipsMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

const f32 = Math.fround;

export const newMatrix = (): TwipsMatrix => ({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });

/** `m`, in pixels, as Flash keeps it. */
export const twipsMatrix = (m: Matrix): TwipsMatrix => ({
  a: f32(m.a),
  b: f32(m.b),
  c: f32(m.c),
  d: f32(m.d),
  tx: Math.round(m.tx * 20),
  ty: Math.round(m.ty * 20),
});

/** twipsMatrix into `out`. */
export function twipsInto(out: TwipsMatrix, m: Matrix): void {
  out.a = f32(m.a);
  out.b = f32(m.b);
  out.c = f32(m.c);
  out.d = f32(m.d);
  out.tx = Math.round(m.tx * 20);
  out.ty = Math.round(m.ty * 20);
}

/** Added to a double of an int's range and taken off, it leaves the nearest whole, a half to even. */
const ROUNDER = 1.5 * 2 ** 52;

/** A single float rounded to an int, a half to the even one, out of range -2^31, NaN 0. */
function roundInt(n: number): number {
  if (n < 2147483648 && n >= -2147483648) {
    return (n + ROUNDER - ROUNDER) | 0;
  }

  return Number.isNaN(n) ? 0 : -2147483648;
}

/**
 * `m` then `n`, a child's matrix then its parent's, as Flash concatenates
 * them, each product and each sum rounded to a single float, here as
 * everywhere below. That is the 64-bit Flash's arithmetic, AIR's and the
 * corpus's traces'; Flash Player 32's 32-bit projector rounds a sum of two
 * products once, a twip's difference in one of some 700 boxes of random deep
 * trees.
 */
export function concatTwips(n: TwipsMatrix, m: TwipsMatrix): TwipsMatrix {
  const out = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  concatTwipsInto(out, n, m);
  return out;
}

/** concatTwips into `out`, which may be either. */
export function concatTwipsInto(out: TwipsMatrix, n: TwipsMatrix, m: TwipsMatrix): void {
  const tx = roundInt(f32(f32(n.a * m.tx) + f32(n.c * m.ty))) + n.tx;
  const ty = roundInt(f32(f32(n.b * m.tx) + f32(n.d * m.ty))) + n.ty;
  const a = f32(f32(n.a * m.a) + f32(n.c * m.b));
  const b = f32(f32(n.b * m.a) + f32(n.d * m.b));
  const c = f32(f32(n.a * m.c) + f32(n.c * m.d));
  const d = f32(f32(n.b * m.c) + f32(n.d * m.d));
  out.a = a;
  out.b = b;
  out.c = c;
  out.d = d;
  out.tx = tx;
  out.ty = ty;
}

/** A parent's matrix on the way to the stage. */
const above: TwipsMatrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** `d`'s matrix to the stage's space, as Flash's local_to_global_matrix. */
export function toStageTwips(d: DisplayObject, stage: DisplayObject | null): TwipsMatrix {
  // Filled below. V8 gives a fraction's field a double at once, where a whole number's changes to
  // one with the first fraction, which took localToGlobal twice as long.
  const m = { a: 0.5, b: 0.5, c: 0.5, d: 0.5, tx: 0.5, ty: 0.5 };
  toStageTwipsInto(m, d.placed, d.parent, stage);
  return m;
}

/** toStageTwips of what is at `m` in `parent`, into `out`. */
export function toStageTwipsInto(
  out: TwipsMatrix,
  m: Matrix,
  parent: DisplayObject | null,
  stage: DisplayObject | null,
): void {
  twipsInto(out, m);
  for (let p = parent; p !== null && p !== stage; p = p.parent) {
    const n = p.placed;
    if (n.a === 1 && n.b === 0 && n.c === 0 && n.d === 1) {
      // Only moved, as most are: concatTwips' sums without their products.
      out.tx = roundInt(f32(out.tx)) + Math.round(n.tx * 20);
      out.ty = roundInt(f32(out.ty)) + Math.round(n.ty * 20);
    } else {
      twipsInto(above, n);
      concatTwipsInto(out, above, out);
    }
  }
}

/** Whether `m`, in pixels or in twips, leaves everything where it is. */
export const isIdentity = (m: Matrix): boolean =>
  m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.tx === 0 && m.ty === 0;

/**
 * The matrix Flash's renderer draws by what is at `m` in `parent`, into
 * `out`: from its twips to the units the stage's quality draws in, `perPixel`
 * of them a pixel. It is made from the stage down, and each place on the way
 * rounded to a whole unit (Flash Player 32, AS3 and AVM1: concatenatedMatrix
 * and pixelBounds of the random trees).
 */
export function toUnitsInto(
  out: TwipsMatrix,
  m: Matrix,
  parent: DisplayObject | null,
  stage: DisplayObject | null,
  perPixel: number,
): void {
  if (parent === null || parent === stage) {
    out.a = f32(perPixel / 20);
    out.b = 0;
    out.c = 0;
    out.d = out.a;
    out.tx = 0;
    out.ty = 0;
  } else {
    toUnitsInto(out, parent.placed, parent.parent, stage, perPixel);
  }

  twipsInto(above, m);
  concatTwipsInto(out, out, above);
}

/**
 * `d`'s concatenatedMatrix as scripts read it: toUnitsInto's back in pixels,
 * its scales brought back by a single float's product, its place a whole unit
 * still. Its own scroll's shift is left out, as Flash's, its parents' in it.
 */
export function unitsMatrix(
  d: DisplayObject,
  stage: DisplayObject | null,
  perPixel: number,
): Matrix {
  const m = { a: 0.5, b: 0.5, c: 0.5, d: 0.5, tx: 0.5, ty: 0.5 };
  toUnitsInto(m, d.matrix, d.parent, stage, perPixel);
  const twips = 20 / perPixel;
  m.a = f32(m.a * twips);
  m.b = f32(m.b * twips);
  m.c = f32(m.c * twips);
  m.d = f32(m.d * twips);
  m.tx /= perPixel;
  m.ty /= perPixel;
  return m;
}

/** The units Flash's renderer has to a pixel's side at a stage quality. */
export function unitsAt(quality: string): number {
  switch (quality) {
    case "LOW":
      return 1;
    case "MEDIUM":
      return 2;
    case "8X8":
    case "8X8LINEAR":
      return 8;
    case "16X16":
    case "16X16LINEAR":
      return 16;
    default:
      return 4;
  }
}

const QUARTERS: TwipsMatrix = { a: f32(0.2), b: 0, c: 0, d: f32(0.2), tx: 0, ty: 0 };

/**
 * From twips of the space at `m` in `parent` to quarters of a pixel of the
 * stage, in which Flash's renderer places what it draws, into `out`. Whole
 * quarters are rounded to twice, for the parent's place and then for `m`'s
 * in it.
 */
export function toStageQuartersInto(
  out: TwipsMatrix,
  m: Matrix,
  parent: DisplayObject | null,
  stage: DisplayObject | null,
): void {
  let up = QUARTERS;
  if (parent !== null && parent !== stage) {
    toStageTwipsInto(out, parent.placed, parent.parent, stage);
    // On a root that was never moved, as most are, the quarters are the stage's own.
    if (!isIdentity(out)) {
      concatTwipsInto(out, QUARTERS, out);
      up = out;
    }
  }

  twipsInto(above, m);
  concatTwipsInto(out, up, above);
}

/** The least scale a matrix that only scales is inverted at, a single float's least normal number. */
const MIN_SCALE = 2 ** -126;

/**
 * The inverse of `m`, null for a singular one: of one that only scales,
 * each axis by its own reciprocal, however small their product (the
 * corpus's `displayobject_globaltolocal`, Flash Player's traces).
 */
export function invertTwips(m: TwipsMatrix): TwipsMatrix | null {
  if (m.b === 0 && m.c === 0) {
    if (Math.abs(m.a) < MIN_SCALE || Math.abs(m.d) < MIN_SCALE) {
      return null;
    }

    const a = f32(1 / m.a);
    const d = f32(1 / m.d);
    return { a, b: 0, c: 0, d, tx: -roundInt(f32(a * m.tx)), ty: -roundInt(f32(d * m.ty)) };
  }

  const det = f32(f32(m.a * m.d) - f32(m.b * m.c));
  if (det === 0) {
    return null;
  }

  const a = f32(m.d / det);
  const b = f32(-m.b / det);
  const c = f32(-m.c / det);
  const d = f32(m.a / det);
  return {
    a,
    b,
    c,
    d,
    tx: -roundInt(f32(f32(a * m.tx) + f32(c * m.ty))),
    ty: -roundInt(f32(f32(b * m.tx) + f32(d * m.ty))),
  };
}

/** A point in twips through `m`, rounded to twips as Flash's matrices do, its sums wrapping as ints. */
export function transformTwips(m: TwipsMatrix, x: number, y: number): [number, number] {
  return [
    (roundInt(f32(f32(m.a * x) + f32(m.c * y))) + m.tx) | 0,
    (roundInt(f32(f32(m.b * x) + f32(m.d * y))) + m.ty) | 0,
  ];
}

/**
 * `r`, in pixels, in twips: its own (`m` null), or the box around its
 * corners through `m`, each rounded to twips, or to `m`'s quarters.
 */
export function rectTwips(r: Rect, m: TwipsMatrix | null): Rect {
  if (m === null) {
    return {
      xMin: Math.round(r.xMin * 20),
      yMin: Math.round(r.yMin * 20),
      xMax: Math.round(r.xMax * 20),
      yMax: Math.round(r.yMax * 20),
    };
  }

  const box = {
    xMin: Number.POSITIVE_INFINITY,
    yMin: Number.POSITIVE_INFINITY,
    xMax: Number.NEGATIVE_INFINITY,
    yMax: Number.NEGATIVE_INFINITY,
  };
  joinTwips(box, r, m);
  return box;
}

/**
 * The box around the corners of `r`, in twips, through `up` and each then
 * through `down`, rounded to twips both times, as getBounds goes to another
 * object's space by way of the stage.
 */
export function throughBoth(r: Rect, up: TwipsMatrix, down: TwipsMatrix): Rect {
  if (up.b === 0 && up.c === 0 && down.b === 0 && down.c === 0) {
    // Neither turned nor skewed, as most are: the corners share their edges.
    const x0 = edgeThroughBoth(r.xMin, up.a, up.tx, down.a, down.tx);
    const x1 = edgeThroughBoth(r.xMax, up.a, up.tx, down.a, down.tx);
    const y0 = edgeThroughBoth(r.yMin, up.d, up.ty, down.d, down.ty);
    const y1 = edgeThroughBoth(r.yMax, up.d, up.ty, down.d, down.ty);
    return {
      xMin: Math.min(x0, x1),
      yMin: Math.min(y0, y1),
      xMax: Math.max(x0, x1),
      yMax: Math.max(y0, y1),
    };
  }

  let xMin = Number.POSITIVE_INFINITY;
  let yMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < 4; i++) {
    // Singles, which shows only past 2^24: at the far point Flash has for nothing (NOTHING_TWIPS).
    const x = f32((i & 1) === 0 ? r.xMin : r.xMax);
    const y = f32((i & 2) === 0 ? r.yMin : r.yMax);
    const sx = f32(roundInt(f32(f32(up.a * x) + f32(up.c * y))) + up.tx);
    const sy = f32(roundInt(f32(f32(up.b * x) + f32(up.d * y))) + up.ty);
    const tx = roundInt(f32(f32(down.a * sx) + f32(down.c * sy))) + down.tx;
    const ty = roundInt(f32(f32(down.b * sx) + f32(down.d * sy))) + down.ty;
    xMin = Math.min(xMin, tx);
    yMin = Math.min(yMin, ty);
    xMax = Math.max(xMax, tx);
    yMax = Math.max(yMax, ty);
  }

  return { xMin, yMin, xMax, yMax };
}

const edgeThroughBoth = (
  v: number,
  upScale: number,
  upPlace: number,
  downScale: number,
  downPlace: number,
): number => roundInt(f32(downScale * f32(roundInt(f32(upScale * f32(v))) + upPlace))) + downPlace;

/** `box` made to hold rectTwips(r, m) too. */
export function joinTwips(box: Rect, r: Rect, m: TwipsMatrix): void {
  const xMin = Math.round(r.xMin * 20);
  const yMin = Math.round(r.yMin * 20);
  const xMax = Math.round(r.xMax * 20);
  const yMax = Math.round(r.yMax * 20);
  joinCorners(box, xMin, yMin, xMax, yMax, m);
}

/** What a coordinate is to be under for Flash to round it to an int (roundInt). */
const INTS = 2 ** 31;

/** The nearest whole of an int's range, a half to even: roundInt's, without the test. */
const nearest = (n: number): number => n + ROUNDER - ROUNDER;

/**
 * `box` made to hold the corners of a rectangle of whole twips through `m`,
 * each rounded as transformTwips rounds it. Rounding keeps the order of
 * numbers, so the least of the corners is the one of the least products and
 * the four need not be gone through: every width and hitTest asks.
 */
export function joinCorners(
  box: Rect,
  xMin: number,
  yMin: number,
  xMax: number,
  yMax: number,
  m: TwipsMatrix,
): void {
  const ax0 = m.a * xMin;
  const ax1 = m.a * xMax;
  const cy0 = m.c * yMin;
  const cy1 = m.c * yMax;
  const bx0 = m.b * xMin;
  const bx1 = m.b * xMax;
  const dy0 = m.d * yMin;
  const dy1 = m.d * yMax;
  const left = f32(f32(ax0 < ax1 ? ax0 : ax1) + f32(cy0 < cy1 ? cy0 : cy1));
  const right = f32(f32(ax0 < ax1 ? ax1 : ax0) + f32(cy0 < cy1 ? cy1 : cy0));
  const top = f32(f32(bx0 < bx1 ? bx0 : bx1) + f32(dy0 < dy1 ? dy0 : dy1));
  const bottom = f32(f32(bx0 < bx1 ? bx1 : bx0) + f32(dy0 < dy1 ? dy1 : dy0));
  if (left >= -INTS && right < INTS && top >= -INTS && bottom < INTS) {
    joinSides(
      box,
      nearest(left) + m.tx,
      nearest(top) + m.ty,
      nearest(right) + m.tx,
      nearest(bottom) + m.ty,
    );
    return;
  }

  // Past an int, or of a NaN or an infinity, each corner is whatever Flash makes of it.
  for (let i = 0; i < 4; i++) {
    const ax = f32((i & 1) === 0 ? ax0 : ax1);
    const bx = f32((i & 1) === 0 ? bx0 : bx1);
    const x = roundInt(f32(ax + f32((i & 2) === 0 ? cy0 : cy1))) + m.tx;
    const y = roundInt(f32(bx + f32((i & 2) === 0 ? dy0 : dy1))) + m.ty;
    joinSides(box, x, y, x, y);
  }
}

function joinSides(box: Rect, left: number, top: number, right: number, bottom: number): void {
  if (left < box.xMin) {
    box.xMin = left;
  }

  if (top < box.yMin) {
    box.yMin = top;
  }

  if (right > box.xMax) {
    box.xMax = right;
  }

  if (bottom > box.yMax) {
    box.yMax = bottom;
  }
}

/**
 * joinTwips of `r` through `matrix`, in pixels, a thing's own, and then
 * through `n`, that of the space it lies in: concatTwips and joinCorners in
 * one, with nothing written on the way, as a width goes through thousands.
 */
export function joinPlaced(box: Rect, r: Rect, n: TwipsMatrix, matrix: Matrix): void {
  const ma = f32(matrix.a);
  const mb = f32(matrix.b);
  const mc = f32(matrix.c);
  const md = f32(matrix.d);
  const mx = Math.round(matrix.tx * 20);
  const my = Math.round(matrix.ty * 20);
  let { a, b, c, d } = n;
  const x = f32(f32(a * mx) + f32(c * my));
  const y = f32(f32(b * mx) + f32(d * my));
  if (ma !== 1 || mb !== 0 || mc !== 0 || md !== 1) {
    a = f32(f32(n.a * ma) + f32(n.c * mb));
    b = f32(f32(n.b * ma) + f32(n.d * mb));
    c = f32(f32(n.a * mc) + f32(n.c * md));
    d = f32(f32(n.b * mc) + f32(n.d * md));
  }

  const xMin = Math.round(r.xMin * 20);
  const yMin = Math.round(r.yMin * 20);
  const xMax = Math.round(r.xMax * 20);
  const yMax = Math.round(r.yMax * 20);
  const ax0 = a * xMin;
  const ax1 = a * xMax;
  const cy0 = c * yMin;
  const cy1 = c * yMax;
  const bx0 = b * xMin;
  const bx1 = b * xMax;
  const dy0 = d * yMin;
  const dy1 = d * yMax;
  const left = f32(f32(ax0 < ax1 ? ax0 : ax1) + f32(cy0 < cy1 ? cy0 : cy1));
  const right = f32(f32(ax0 < ax1 ? ax1 : ax0) + f32(cy0 < cy1 ? cy1 : cy0));
  const top = f32(f32(bx0 < bx1 ? bx0 : bx1) + f32(dy0 < dy1 ? dy0 : dy1));
  const bottom = f32(f32(bx0 < bx1 ? bx1 : bx0) + f32(dy0 < dy1 ? dy1 : dy0));
  if (
    left >= -INTS &&
    right < INTS &&
    top >= -INTS &&
    bottom < INTS &&
    Math.abs(x) < INTS &&
    Math.abs(y) < INTS
  ) {
    const tx = nearest(x) + n.tx;
    const ty = nearest(y) + n.ty;
    joinSides(
      box,
      nearest(left) + tx,
      nearest(top) + ty,
      nearest(right) + tx,
      nearest(bottom) + ty,
    );
    return;
  }

  joinCorners(box, xMin, yMin, xMax, yMax, concatTwips(n, twipsMatrix(matrix)));
}

/**
 * The pointer, at (x, y) of the stage, in the space of an object `m` takes
 * there, as Flash gives it (Ruffle's local_mouse_position): through the
 * matrix from the object's twips to the screen's pixels (`ratio` of them a stage pixel), whose translation a
 * matrix keeps whole, so a whole pixel, and back to whole twips, each
 * rounded half to even; where that matrix cannot be inverted, as for an
 * object scaled to nothing, the pointer's pixels are taken as twips (the
 * corpus's `mouse_pos`; AS3's mouseX alike in Flash Player 32).
 */
export function pointerIn(m: Matrix, x: number, y: number, ratio: number): [number, number] {
  const px = x * ratio;
  const py = y * ratio;
  const back = invert({
    a: (m.a * ratio) / 20,
    b: (m.b * ratio) / 20,
    c: (m.c * ratio) / 20,
    d: (m.d * ratio) / 20,
    tx: halfEven(m.tx * ratio),
    ty: halfEven(m.ty * ratio),
  });
  if (back === null) {
    return [halfEven(px) / 20, halfEven(py) / 20];
  }

  const tx = back.a * px + back.c * py + halfEven(back.tx);
  const ty = back.b * px + back.d * py + halfEven(back.ty);
  return [halfEven(tx) / 20, halfEven(ty) / 20];
}
