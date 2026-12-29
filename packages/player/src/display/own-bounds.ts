// What a display object draws itself, in its own space, apart from its
// children: what bounds.ts and reported-bounds.ts add its children's to,
// and what scale9.ts's grids divide.
import {
  BitmapObject,
  type Container,
  type DisplayObject,
  ShapeObject,
  StaticTextObject,
  TextObject,
  VideoObject,
} from "./display.js";
import type { Rect } from "./geometry.js";
import { TextLineObject } from "./textline.js";
import type { ShapeCharacter } from "./timeline.js";

const TWIPS = 20;

/**
 * What `d` itself draws, in its own space: null for nothing. `lines` counts
 * the lines' widths. `reported`, what scripts are told: a MorphShape's start,
 * whatever its ratio, the extent of unpainted paths, and a Bitmap with no data as
 * a point, which widens its parent's bounds to its place. Flash includes these in
 * getBounds, width and hitTestObject (the `morph-bounds`, `unpainted-bounds` and
 * `empty-child-bounds` cases).
 */
export function ownBounds(d: DisplayObject, lines: boolean, reported = false): Rect | null {
  if (d.drawing) {
    return d.drawing.bounds(lines, reported);
  }

  if (d instanceof BitmapObject) {
    const store = d.store;
    if (!store && reported) {
      return { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
    }

    return store && (reported || !store.disposed)
      ? { xMin: 0, yMin: 0, xMax: store.width, yMax: store.height }
      : null;
  }

  if (d instanceof TextObject) {
    d.settle();
    const right = d.left + d.width;
    const bottom = d.top + d.height;
    return {
      xMin: Math.min(d.left, right),
      yMin: Math.min(d.top, bottom),
      xMax: Math.max(d.left, right),
      yMax: Math.max(d.top, bottom),
    };
  }

  if (d instanceof TextLineObject) {
    return d.line.bounds;
  }

  if (d instanceof VideoObject) {
    return { xMin: 0, yMin: 0, xMax: d.boxWidth, yMax: d.boxHeight };
  }

  if (d instanceof StaticTextObject) {
    const r = d.definition.definition.bounds;
    return {
      xMin: r.xMin / TWIPS,
      yMin: r.yMin / TWIPS,
      xMax: r.xMax / TWIPS,
      yMax: r.yMax / TWIPS,
    };
  }

  const morph = reported && d instanceof ShapeObject ? d.morph?.morph : null;
  if (morph) {
    const r = (lines ? null : morph.startEdgeBounds) ?? morph.startBounds;
    return {
      xMin: r.xMin / TWIPS,
      yMin: r.yMin / TWIPS,
      xMax: r.xMax / TWIPS,
      yMax: r.yMax / TWIPS,
    };
  }

  return d instanceof ShapeObject ? shapeBounds(d.shape, lines) : null;
}

/** ownBounds of a container as scripts are told it, without asking what else it might be. */
export function containerBounds(d: Container, lines: boolean): Rect | null {
  if (d.drawing) {
    return d.drawing.bounds(lines, true);
  }

  return d instanceof TextLineObject ? d.line.bounds : null;
}

/** A shape's recorded bounds, or without `lines` its edges' where it has them. */
export function shapeBounds(shape: ShapeCharacter | null, lines: boolean): Rect | null {
  if (shape === null) {
    return null;
  }

  const r = (lines ? null : shape.shape.edgeBounds) ?? shape.shape.bounds;
  return {
    xMin: r.xMin / TWIPS,
    yMin: r.yMin / TWIPS,
    xMax: r.xMax / TWIPS,
    yMax: r.yMax / TWIPS,
  };
}
