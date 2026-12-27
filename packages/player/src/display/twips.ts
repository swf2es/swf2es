// Places as Flash's own matrices give them, to the twip and the single
// float, for what scripts read of them: ported from Ruffle
// (https://github.com/ruffle-rs/ruffle), render/src/matrix.rs, MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import type { Matrix } from "@swf2es/format";
import type { DisplayObject } from "./display.js";
import { halfEven, type Rect } from "./geometry.js";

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

/** A single float rounded to an int, a half to the even one, out of range -2^31, NaN 0. */
function roundInt(n: number): number {
  if (n < 2147483648 && n > -Infinity) {
    return halfEven(n) | 0;
  }

  return n < Infinity && n > -Infinity ? -2147483648 : 0;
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
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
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

/** The inverse of `m`, null for a singular one. */
export function invertTwips(m: TwipsMatrix): TwipsMatrix | null {
  const det = f32(f32(m.a * m.d) - f32(m.b * m.c));
  if (!(Math.abs(det) > 1.1920929e-7)) {
    return null;
  }

  return {
    a: f32(m.d / det),
    b: f32(m.b / -det),
    c: f32(m.c / -det),
    d: f32(m.a / det),
    tx: roundInt(f32(f32(f32(m.d * m.tx) - f32(m.c * m.ty)) / -det)),
    ty: roundInt(f32(f32(f32(m.b * m.tx) - f32(m.a * m.ty)) / det)),
  };
}

/** A point in twips through `m`, rounded to twips as Flash's matrices do. */
export function transformTwips(m: TwipsMatrix, x: number, y: number): [number, number] {
  return [
    roundInt(f32(f32(m.a * x) + f32(m.c * y))) + m.tx,
    roundInt(f32(f32(m.b * x) + f32(m.d * y))) + m.ty,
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
