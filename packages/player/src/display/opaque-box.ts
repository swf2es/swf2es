// The box an opaque background fills (DisplayObject.opaqueBackground), as
// Flash Player 32 measures it (docs/architecture/compositing.md, "Opaque
// backgrounds"): what an object and all in it draw, hidden or not, in the
// units Flash's renderer places what it draws in, a part of a pixel.

import type { Line } from "@swf2es/format";
import { filterRect, GLOWS, isInner } from "../bitmap/filters.js";
import { bounds, placedRect, toStage } from "./bounds.js";
import { Container } from "./container.js";
import type { DisplayObject } from "./displayobject.js";
import type { Filter } from "./filters.js";
import { concat, invert, type Rect } from "./geometry.js";
import { outlinePath, Writer } from "./graphicsdata.js";
import { ownBounds } from "./own-bounds.js";
import { cached, ShapeObject } from "./shapeobject.js";
import { CURVE, extent, MOVE, type Path, pointsOf, type ShapeLayer, wholeWidth } from "./shapes.js";
import { TextObject } from "./textobjects.js";
import { concatTwips, joinTwips, type TwipsMatrix, twipsMatrix } from "./twips.js";

const TWIPS = 20;

/** How much further a Shape's box reaches right and down, and an upright one's of lines, in units: half a pixel, or a unit. */
const past = (perPixel: number): number => Math.max(1, perPixel / 2);

/** What part of a pixel may be the last bits of a float alone. */
const SLIGHT = 1e-4;

/** Line's `join` for a miter. */
const MITER = 2;

/** Pixels to twips. */
const OWN_TWIPS: TwipsMatrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** How far past its box a 3D object's opaque background fills its bitmap, in pixels. */
export const PLANE_MARGIN = 2;

/** What a box is measured in: the units a pixel, and whether they are the screen's, the object upright on it. */
interface Units {
  perPixel: number;
  upright: boolean;
  /** The object whose box it is, and the matrix from its space to the units. */
  of: DisplayObject;
  matrix: TwipsMatrix;
  /** Whether what it met is placed by more than what is in the object, whose flags then miss a change of it. */
  outside: boolean;
  /** The masks whose boxes are being measured, one in the other: two may each hold what the other masks. */
  masks: DisplayObject[];
}

function nothing(): Rect {
  return {
    xMin: Number.POSITIVE_INFINITY,
    yMin: Number.POSITIVE_INFINITY,
    xMax: Number.NEGATIVE_INFINITY,
    yMax: Number.NEGATIVE_INFINITY,
  };
}

const empty = (r: Rect): boolean => !(r.xMax >= r.xMin && r.yMax >= r.yMin);

function join(box: Rect, r: Rect): void {
  box.xMin = Math.min(box.xMin, r.xMin);
  box.yMin = Math.min(box.yMin, r.yMin);
  box.xMax = Math.max(box.xMax, r.xMax);
  box.yMax = Math.max(box.yMax, r.yMax);
}

/**
 * The box of `o` in units `m` takes the twips of its own space to,
 * `perPixel` of them a pixel; null for an object with nothing in it. `m`
 * turns nothing but by quarters where `upright`: Flash fills a turned
 * object's box in the object's own space, whose units are its twips, and
 * there cuts no child to its mask. `outside` where it hangs on a mask or a
 * plane, which may change with no flag of `o`.
 */
export function opaqueBox(
  o: DisplayObject,
  m: TwipsMatrix,
  perPixel: number,
  upright: boolean,
): { box: Rect | null; outside: boolean } {
  const box = nothing();
  const units = { perPixel, upright, of: o, matrix: m, outside: false, masks: [] };
  gather(o, m, units, box);
  return { box: empty(box) ? null : box, outside: units.outside };
}

/** `box`, `perPixel` units a pixel, out to whole pixels, and `margin` more on every side. */
export function wholeBox(box: Rect, perPixel: number, margin: number): Rect {
  return {
    xMin: Math.floor(box.xMin / perPixel + SLIGHT) - margin,
    yMin: Math.floor(box.yMin / perPixel + SLIGHT) - margin,
    xMax: Math.ceil(box.xMax / perPixel - SLIGHT) + margin,
    yMax: Math.ceil(box.yMax / perPixel - SLIGHT) + margin,
  };
}

/** From twips to the units of the best quality, in an object's own space. */
const OWN_UNITS: TwipsMatrix = { a: 4 / TWIPS, b: 0, c: 0, d: 4 / TWIPS, tx: 0, ty: 0 };

/** The box of `o` in its own space, in whole pixels, `margin` more on every side; null for nothing. */
export function ownBox(o: DisplayObject, margin: number): Rect | null {
  const { box } = opaqueBox(o, OWN_UNITS, 4, true);
  return box && wholeBox(box, 4, margin);
}

/** What `o`, its space taken to the units by `m`, and all in it take up, joined to `box`. */
function gather(o: DisplayObject, m: TwipsMatrix, units: Units, box: Rect): void {
  // The scroll's size at the object's place, whatever it draws there.
  const scroll = o.scroll;
  if (scroll) {
    const size = {
      xMin: 0,
      yMin: 0,
      xMax: scroll.xMax - scroll.xMin,
      yMax: scroll.yMax - scroll.yMin,
    };
    joinTwips(box, size, m);
    return;
  }

  own(o, m, units, box);
  if (!(o instanceof Container)) {
    return;
  }

  for (const child of o.children) {
    // A mask counts for nothing, the timeline's included.
    if (child.maskOf !== null || child.clipDepth > 0) {
      continue;
    }

    const r = nothing();
    if (child.space) {
      units.outside = true;
      const b = bounds(child, true);
      if (b) {
        joinTwips(r, placedRect(child, b), m);
        spread(r, PLANE_MARGIN * units.perPixel);
      }
    } else {
      gather(child, concatTwips(m, twipsMatrix(child.matrix)), units, r);
    }

    if (units.upright && child.mask) {
      cutTo(child, child.mask, units, r);
    }

    if (empty(r)) {
      continue;
    }

    for (const f of child.filters) {
      grow(r, f, units.perPixel);
    }

    join(box, r);
  }
}

/** What `o` draws itself, its space taken to the units by `m`, joined to `box`. */
function own(o: DisplayObject, m: TwipsMatrix, units: Units, box: Rect): void {
  const shape = o instanceof ShapeObject;
  // A MorphShape at the ratio it is about to be drawn at (ShapeObject.drawn).
  if (shape && !o.drawing) {
    o.drawn();
  }

  const r = o.drawing ? o.drawing.bounds(false, true) : ownBounds(o, true, !shape);
  if (!r) {
    return;
  }

  const drawn = nothing();
  joinTwips(drawn, r, m);
  if (o instanceof TextObject) {
    spread(drawn, units.perPixel);
  } else if (shape) {
    drawn.xMax += past(units.perPixel);
    drawn.yMax += past(units.perPixel);
  }

  if (o.drawing) {
    for (const layer of o.drawing.layers) {
      joinLines(drawn, layer, m, units, units.upright || shape);
    }
  }

  join(box, drawn);
}

function spread(r: Rect, by: number): void {
  r.xMin -= by;
  r.yMin -= by;
  r.xMax += by;
  r.yMax += by;
}

/**
 * The lines of `layer` joined to `box`, `together` in an upright object and
 * in a Shape: all as wide as the widest of them, Flash widening the box of
 * their paths by half its width, as far as their sharpest miter reaches. A
 * turned Sprite's are each widened by half their own width, but where a
 * join of one is mitered, all are as they are drawn, their caps and joins
 * with them. A hairline has no width.
 */
function joinLines(
  box: Rect,
  layer: ShapeLayer,
  m: TwipsMatrix,
  units: Units,
  together: boolean,
): void {
  const paths = nothing();
  const outlines = !together && layer.strokes.some(({ line }) => line.join === MITER);
  let reach = 0;
  for (const { line, paths: drawn } of layer.strokes) {
    const half = ((wholeWidth(line) * TWIPS) / 2) * lineScale(m, line);
    let miter = 1;
    for (const path of drawn) {
      const e = extent(outlines ? outlined(path, line, m, half) : path);
      if (!e) {
        continue;
      }

      const r = { xMin: e[0], yMin: e[1], xMax: e[2], yMax: e[3] };
      if (together) {
        joinTwips(paths, r, m);
        miter = line.join === MITER ? Math.max(miter, sharpest(path, line.miterLimit)) : miter;
      } else if (outlines) {
        joinTwips(box, r, OWN_TWIPS);
      } else {
        const thick = nothing();
        joinTwips(thick, r, m);
        spread(thick, half);
        join(box, thick);
      }
    }

    // Both in whole units.
    reach = Math.max(reach, miter > 1 ? Math.round(Math.round(half) * miter) : half);
  }

  if (reach > 0 && !empty(paths)) {
    spread(paths, reach);
    paths.xMax += past(units.perPixel);
    paths.yMax += past(units.perPixel);
    join(box, paths);
  }
}

/** The outline of `path` drawn with `line`, `half` a twip out on either side, `m` taking it to twips. */
function outlined(path: Path, line: Line, m: TwipsMatrix, half: number): Path {
  const w = new Writer();
  outlinePath(w, path, line, { ...m, tx: m.tx / TWIPS, ty: m.ty / TWIPS }, half);
  const out: number[] = [];
  let at = 0;
  for (let c = 0; c < w.commands.length; c++) {
    const command = w.commands[c];
    out.push(command);
    for (let points = pointsOf(command); points > 0; points--) {
      out.push(w.data[at++], w.data[at++]);
    }
  }

  return out as Path;
}

/** How `m` scales a line's width: the mean of its scales, one that keeps its width one way the larger, both the lesser. */
function lineScale(m: TwipsMatrix, line: Line): number {
  const across = Math.hypot(m.a, m.b);
  const down = Math.hypot(m.c, m.d);
  if (line.noHScale && line.noVScale) {
    return Math.min(across, down);
  }

  return line.noHScale || line.noVScale
    ? Math.max(across, down)
    : Math.sqrt((across * across + down * down) / 2);
}

/**
 * How far along an axis the mitered corners of `path` reach, in half
 * widths: 1 for a rectangle's. Past `limit` half widths a corner is cut
 * off, across.
 */
function sharpest(path: Path, limit: number): number {
  let most = 1;
  let x = 0;
  let y = 0;
  // The way into the point the pen is at, of length 1, none where it was moved there.
  let inX = 0;
  let inY = 0;
  for (let i = 0; i < path.length; ) {
    const command = path[i];
    const end = i + 2 * pointsOf(command);
    const toX = path[end - 1];
    const toY = path[end];
    if (command === MOVE) {
      inX = 0;
      inY = 0;
    } else {
      const outX = path[i + 1] - x;
      const outY = path[i + 2] - y;
      const out = Math.hypot(outX, outY) || 1;
      most = Math.max(most, miterReach(inX, inY, outX / out, outY / out, limit));
      const curved = command >= CURVE;
      const dx = toX - (curved ? path[end - 3] : x);
      const dy = toY - (curved ? path[end - 2] : y);
      const length = Math.hypot(dx, dy) || 1;
      inX = dx / length;
      inY = dy / length;
    }

    x = toX;
    y = toY;
    i = end + 1;
  }

  return most;
}

/** sharpest for one corner, between the ways in and out of it, both of length 1. */
function miterReach(inX: number, inY: number, outX: number, outY: number, limit: number): number {
  // From the corner to the miter's tip, and across it.
  const tipX = inX - outX;
  const tipY = inY - outY;
  const across = Math.hypot(tipX, tipY) / 2;
  const cross = Math.abs(inX * outY - inY * outX);
  if (across < 1e-6 || (inX === 0 && inY === 0)) {
    return 1;
  }

  // 1 / sin of half the angle between the two lines, and that half's tangent.
  const length = cross > 1e-9 ? (2 * across) / cross : Infinity;
  if (length <= limit) {
    return Math.max(Math.abs(tipX), Math.abs(tipY)) / cross;
  }

  const cut = length === Infinity ? 1 : (length - limit) * Math.sqrt(1 / (length * length - 1));
  const unitX = Math.abs(tipX) / (2 * across);
  const unitY = Math.abs(tipY) / (2 * across);
  return Math.max(unitX * limit + unitY * cut, unitY * limit + unitX * cut);
}

/** `r`, a child's box, cut to its mask's, where Flash clips it by the mask's shape. */
function cutTo(child: DisplayObject, mask: DisplayObject, units: Units, r: Rect): void {
  const byAlpha = mask.parent !== null && cached(child) && cached(mask);
  if (byAlpha || mask.scroll || mask.space || mask.encloses(child) || units.masks.includes(mask)) {
    return;
  }

  units.outside = true;
  const back = invert(toStage(units.of, null));
  const box = nothing();
  if (back) {
    const m = concat(toStage(mask, null), back);
    units.masks.push(mask);
    gather(mask, concatTwips(units.matrix, twipsMatrix(m)), units, box);
    units.masks.pop();
  }

  r.xMin = Math.max(r.xMin, box.xMin);
  r.yMin = Math.max(r.yMin, box.yMin);
  r.xMax = Math.min(r.xMax, box.xMax);
  r.yMax = Math.min(r.yMax, box.yMax);
}

/**
 * `r` grown as far as filter `f` of a child reaches, in pixels of the
 * screen whatever scales the child: an inner one nowhere.
 */
function grow(r: Rect, f: Filter, perPixel: number): void {
  if (f.kind === "shader" || (GLOWS.has(f.kind) && isInner(f))) {
    return;
  }

  const { x, y, width, height } = filterRect({ x: 0, y: 0, width: 0, height: 0 }, f, true);
  r.xMin += x * perPixel;
  r.yMin += y * perPixel;
  r.xMax += (x + width) * perPixel;
  r.yMax += (y + height) * perPixel;
}

/** Whether `o` or anything shown in it has an opaque background. */
export function holdsBackground(o: DisplayObject): boolean {
  if (o.opaqueBackground !== null) {
    return true;
  }

  if (o instanceof Container) {
    for (const child of o.children) {
      if (child.visible && child.maskOf === null && holdsBackground(child)) {
        return true;
      }
    }
  }

  return false;
}
