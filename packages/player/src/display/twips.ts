// Places as Flash's own matrices give them, to the twip and the single
// float, for what scripts read of them: ported from Ruffle
// (https://github.com/ruffle-rs/ruffle), render/src/matrix.rs, MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import type { Matrix } from "@swf2es/format";
import { reportedBounds } from "./bounds.js";
import { type DisplayObject, sinCos } from "./display.js";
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

/** `m` then `n`, a child's matrix then its parent's, as Flash concatenates them. */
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
 * The scales a width or a height set gives `d`: the bounds of its own
 * content through its rotation and skew alone, with the sines its matrix
 * has, in whole twips, are the base; the side set scales to the value over
 * its base, the other to its size now over its own, both positive, and 0
 * where the base is.
 */
export function scalesForSize(
  d: DisplayObject,
  value: number,
  horizontal: boolean,
): [number, number] {
  const bounds = reportedBounds(d, true);
  if (bounds === null) {
    return [0, 0];
  }

  const rotation = d.rotation || 0;
  const skew = d.skew;
  let turn: TwipsMatrix | null = null;
  if (rotation !== 0 || skew !== 0) {
    const [sinR, cosR] = sinCos(rotation);
    const [sinQ, cosQ] = skew === 0 ? [sinR, cosR] : sinCos(rotation + skew);
    turn = { a: cosR, b: sinR, c: -sinQ, d: cosQ, tx: 0, ty: 0 };
  }

  const r = rectTwips(bounds, turn);
  const baseWidth = (r.xMax - r.xMin) / 20;
  const baseHeight = (r.yMax - r.yMin) / 20;
  const now = rectTwips(bounds, twipsMatrix(d.placed));
  const width = horizontal ? value : (now.xMax - now.xMin) / 20;
  const height = horizontal ? (now.yMax - now.yMin) / 20 : value;

  return [baseWidth === 0 ? 0 : width / baseWidth, baseHeight === 0 ? 0 : height / baseHeight];
}

/** `box` made to hold rectTwips(r, m) too. */
export function joinTwips(box: Rect, r: Rect, m: TwipsMatrix): void {
  const xMin = Math.round(r.xMin * 20);
  const yMin = Math.round(r.yMin * 20);
  const xMax = Math.round(r.xMax * 20);
  const yMax = Math.round(r.yMax * 20);

  // transformTwips of the four corners, without its arrays: every hitTest and _width asks.
  const ax0 = f32(m.a * xMin);
  const ax1 = f32(m.a * xMax);
  const cy0 = f32(m.c * yMin);
  const cy1 = f32(m.c * yMax);
  const bx0 = f32(m.b * xMin);
  const bx1 = f32(m.b * xMax);
  const dy0 = f32(m.d * yMin);
  const dy1 = f32(m.d * yMax);
  // Neither turned nor skewed, as most are: the corners share their edges.
  if (cy0 === 0 && cy1 === 0 && bx0 === 0 && bx1 === 0) {
    const x0 = roundInt(ax0) + m.tx;
    const x1 = roundInt(ax1) + m.tx;
    const y0 = roundInt(dy0) + m.ty;
    const y1 = roundInt(dy1) + m.ty;
    box.xMin = Math.min(box.xMin, x0, x1);
    box.yMin = Math.min(box.yMin, y0, y1);
    box.xMax = Math.max(box.xMax, x0, x1);
    box.yMax = Math.max(box.yMax, y0, y1);
    return;
  }

  const x0 = roundInt(f32(ax0 + cy0)) + m.tx;
  const x1 = roundInt(f32(ax0 + cy1)) + m.tx;
  const x2 = roundInt(f32(ax1 + cy0)) + m.tx;
  const x3 = roundInt(f32(ax1 + cy1)) + m.tx;
  const y0 = roundInt(f32(bx0 + dy0)) + m.ty;
  const y1 = roundInt(f32(bx0 + dy1)) + m.ty;
  const y2 = roundInt(f32(bx1 + dy0)) + m.ty;
  const y3 = roundInt(f32(bx1 + dy1)) + m.ty;
  box.xMin = Math.min(box.xMin, x0, x1, x2, x3);
  box.yMin = Math.min(box.yMin, y0, y1, y2, y3);
  box.xMax = Math.max(box.xMax, x0, x1, x2, x3);
  box.yMax = Math.max(box.yMax, y0, y1, y2, y3);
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
