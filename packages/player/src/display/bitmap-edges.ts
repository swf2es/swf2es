// How far adl's bitmap of a filtered object reaches past the rectangles its
// layer may be cut to, for the renderer's filters (scene/filter-layers.ts).
// In a draw into a BitmapData that bitmap is mostly known as it is (scene/bitmap-box.ts).
import { bounds, placedRect } from "./bounds.js";
import { Container, type DisplayObject, pickWork, ShapeObject } from "./display.js";
import { type Rect, sizeOf } from "./geometry.js";
import { ownBounds } from "./own-bounds.js";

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

/**
 * Whether a Shape shows in `o`, itself one or not, which Flash's bitmap of
 * it has a pixel more right and down for. Where in `o` it lies is not
 * asked, as bitmapEdges does, so that the first one found ends the walk.
 */
export function holdsShape(o: DisplayObject): boolean {
  // Scrolled, it is its scroll's rectangle, and a 3D child a box of its own, of no Shape.
  if (o.scroll) {
    return false;
  }

  if (!(o instanceof Container)) {
    return o instanceof ShapeObject;
  }

  const children = o.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.visible && !child.space && holdsShape(child)) {
      return true;
    }
  }

  return false;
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
  if (o.scroll) {
    // Its scroll's size at its origin, as measure has it, of no Shape.
    addEdges(sizeOf(o.scroll), a, b, c, d, tx, ty, false);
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
