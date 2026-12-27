// Where on a gradient a pixel reads it, as measured in adl and Flash Player
// 32: at the pixel's top left corner, a pixel of what is drawn on whatever
// the shape's scale, turn or skew, and with the shape placed on a grid of
// its own: on whole pixels at low quality, on halves at medium and on
// quarters at high and best, the nearest, an even one of two as near; and in
// a draw into a bitmap on the samples' own grid, the one before.
//
// The texels a mesh keeps are of its shape alone, half a pixel of the
// shape's back (shapes.ts, Sampling), which is that corner for a shape at
// its own size on whole pixels, as most are. For any other, its draw's row
// says how much further its texels are read (Rows.lineFrom, radialFrom), so
// that a shape that moves, turns or grows keeps its mesh.
import type { GradientFill } from "../display/shapes.js";
import type { RenderView } from "./view.js";

/** Entries of a ramp, and the least part of one a gradient is worth moving by. */
const RAMP = 256;
const LEAST = 1 / 4096;

/** What a place on the samples' grid may fall short of it by, as sums of twips do. */
const SHORT = 1 / 1024;

/**
 * How far from its mesh's texels the gradient `paint` is read by an object
 * placed by `view.places[at]`, a b c d tx ty, into view.corner: along its
 * ramp in entries for a linear one, across its square in its radius for a
 * radial one. Whether it is anywhere else, by enough to draw.
 */
export function readsElsewhere(view: RenderView, paint: GradientFill, at: number): boolean {
  const places = view.places;
  const a = places[at];
  const b = places[at + 1];
  const c = places[at + 2];
  const d = places[at + 3];
  const m = paint.matrix;
  const det = a * d - b * c;
  const area = m.a * m.d - m.b * m.c;
  // Collapsed, the whole of it is one colour, or none of it is drawn.
  if (det === 0 || area === 0) {
    return false;
  }

  const { scale, pixel } = view.target;
  const half = pixel / scale / 2;
  const tx = places[at + 4];
  const ty = places[at + 5];
  let x = -half;
  let y = -half;
  if (view.drawRoot !== null) {
    x += tx - Math.floor(tx * scale + SHORT) / scale;
    y += ty - Math.floor(ty * scale + SHORT) / scale;
  } else {
    const steps = (scale / pixel) * placesOf(view.stageQuality);
    x += tx - toEven(tx * steps) / steps;
    y += ty - toEven(ty * steps) / steps;
  }

  // Back through the object's transform, from the half pixel of the shape's its texels are
  // back already, then through the gradient's.
  const dx = (d * x - c * y) / det + 0.5;
  const dy = (a * y - b * x) / det + 0.5;
  const u = (m.d * dx - m.c * dy) / area;
  const v = paint.radial ? (m.a * dy - m.b * dx) / area : 0;
  const square = paint.radial ? 819.2 : 1638.4;
  const far = ((Math.abs(u) + Math.abs(v)) * RAMP) / square;
  view.corner[0] = paint.radial ? u / square : (u * RAMP) / square;
  view.corner[1] = v / square;

  return far >= LEAST && far < 1e30;
}

/** The places a side of a pixel an object's gradients are placed on. */
function placesOf(quality: string): number {
  switch (quality) {
    case "MEDIUM":
      return 2;
    case "HIGH":
    case "BEST":
      return 4;
    default:
      return 1;
  }
}

/** The whole number nearest `n`, the even one of two as near. */
function toEven(n: number): number {
  const down = Math.floor(n);
  const over = n - down;

  return over < 0.5 || (over === 0.5 && down % 2 === 0) ? down : down + 1;
}
