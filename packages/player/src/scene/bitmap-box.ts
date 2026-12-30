// The bitmap Flash keeps of a cached or filtered object as BitmapData.draw
// draws it: the whole pixels it covers, which cut what the object draws and
// which its filters run on (scene/walk.ts).
import type { Matrix } from "@swf2es/format";
import { filterGrowth, isInner } from "../bitmap/filters.js";
import { Container } from "../display/container.js";
import {
  BitmapObject,
  type DisplayObject,
  ShapeObject,
  TextObject,
  VideoObject,
} from "../display/display.js";
import { pickWork } from "../display/displayobject.js";
import type { Filter } from "../display/filters.js";
import type { Rect } from "../display/geometry.js";
import { ownBounds } from "../display/own-bounds.js";

/**
 * An object's bitmap, left, top, right and bottom, in the draw's pixels
 * from the pixel its own place lies on; then where what it draws reaches,
 * in pixels from its place.
 */
export type BitmapBox = readonly number[];

/**
 * How Flash rounds as it draws: to parts of a pixel, `grid` a side (4 at
 * high quality, 2 at medium, 1 at low); and whether for a SWF of version 8
 * or below, as that of the code that draws, whose bitmaps are a pixel wider
 * and taller. No grid, as on the stage, for no such bitmaps.
 */
export interface BitmapRule {
  grid: number;
  old: boolean;
}

/** The rule for the draw under way: `old` as its caller has it (drawDisplayObject). */
export const drawnBy = { old: false };

/** The box being gathered: its pixels, then where the drawing reaches. */
class Gathered {
  left = Number.POSITIVE_INFINITY;
  top = Number.POSITIVE_INFINITY;
  right = Number.NEGATIVE_INFINITY;
  bottom = Number.NEGATIVE_INFINITY;
  readonly drawn = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];

  add(left: number, top: number, right: number, bottom: number): void {
    this.left = Math.min(this.left, left);
    this.top = Math.min(this.top, top);
    this.right = Math.max(this.right, right);
    this.bottom = Math.max(this.bottom, bottom);
  }

  reach(left: number, top: number, right: number, bottom: number): void {
    const d = this.drawn;
    d[0] = Math.min(d[0], left);
    d[1] = Math.min(d[1], top);
    d[2] = Math.max(d[2], right);
    d[3] = Math.max(d[3], bottom);
  }

  /** `other`'s box as well, `growth` further out on each side; where it draws, unfiltered, too. */
  take(other: Gathered, growth: readonly number[]): void {
    if (other.right > other.left && other.bottom > other.top) {
      const { left, top, right, bottom } = other;
      this.add(left - growth[0], top - growth[1], right + growth[2], bottom + growth[3]);
    }

    const [left, top, right, bottom] = other.drawn;
    this.reach(left - growth[0], top - growth[1], right + growth[2], bottom + growth[3]);
  }
}

/** Where an object stands in the bitmap's space: its linear part, its place rounded level by level, and as it is. */
interface Placed {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
  x: number;
  y: number;
}

const NO_GROWTH = [0, 0, 0, 0];

/** Each object's box, for the change, the transform and the rule it was found for. */
const kept = new WeakMap<
  DisplayObject,
  { at: number; key: readonly number[]; box: BitmapBox | null }
>();

/** `x` to the nearest of `grid` parts of a pixel, a tie to the even one. */
function onGrid(x: number, grid: number): number {
  return halfEven(x * grid) / grid;
}

function halfEven(x: number): number {
  const down = Math.floor(x);
  const past = x - down;
  return past > 0.5 || (past === 0.5 && down % 2 !== 0) ? down + 1 : down;
}

/**
 * The box of `o`'s bitmap under a, b, c and d, its transform to the draw's
 * bitmap, by `rule`; null where nothing is known of it. What it holds is
 * measured on Flash's grid, each object's place rounded within its
 * parent's: a pixel reached in part is in it, and a pixel more for what
 * Flash draws as a shape with a line, a Shape or a timeline's shape, where
 * it reaches past 5/8 of one; a text field one more all round. Hidden
 * objects and unpainted paths count, a mask cuts what it masks, but a
 * timeline's clip layer nothing. (Flash Player 32 and adl, the
 * `drawn-bitmap-edges` case.)
 */
export function bitmapBox(
  o: DisplayObject,
  a: number,
  b: number,
  c: number,
  d: number,
  rule: BitmapRule,
): BitmapBox | null {
  const k = kept.get(o);
  const key = k?.key;
  const old = rule.old ? 1 : 0;
  if (
    k !== undefined &&
    k.at === pickWork.changes &&
    key?.[0] === a &&
    key[1] === b &&
    key[2] === c &&
    key[3] === d &&
    key[4] === rule.grid &&
    key[5] === old
  ) {
    return k.box;
  }

  const g = new Gathered();
  const known = gather(o, { a, b, c, d, tx: 0, ty: 0, x: 0, y: 0 }, rule, g);
  const box =
    known &&
    g.right > g.left &&
    g.bottom > g.top &&
    Number.isFinite(g.right - g.left + g.bottom - g.top)
      ? [g.left, g.top, g.right, g.bottom, ...g.drawn]
      : null;
  kept.set(o, { at: pickWork.changes, key: [a, b, c, d, rule.grid, old], box });
  return box;
}

/** The bitmap of an object as a draw places it: its pixels, left, top, right and bottom, and whether they cut what it draws. */
export interface PlacedBox {
  pixels: Float64Array;
  cuts: boolean;
}

/** Past a pixel's edge by less, nothing drawn covers a sample of the pixel beyond. */
const UNSEEN = 1 / 16;

/**
 * `o`'s bitmap in a draw of `root` through `m` by `rule`, a, b, c and d its
 * transform there: from the pixel its place lies on, each level's place
 * rounded within the one above. Null where it is not known, as of what a
 * mask outside its filters' bitmap gives, or a ShaderFilter's or a
 * displacement map's own rules.
 */
export function placedBox(
  o: DisplayObject,
  root: DisplayObject,
  m: Matrix,
  a: number,
  b: number,
  c: number,
  d: number,
  rule: BitmapRule,
): PlacedBox | null {
  const { filters } = o;
  if (filters.length > 0 && (o.mask !== null || growthOf(filters) === null)) {
    return null;
  }

  const box = bitmapBox(o, a, b, c, d, rule);
  if (box === null) {
    return null;
  }

  const p = placeOf(o, root, m, rule.grid, true);
  const x = Math.floor(p.tx);
  const y = Math.floor(p.ty);
  const pixels = Float64Array.of(box[0] + x, box[1] + y, box[2] + x, box[3] + y);
  const cuts =
    pixels[0] - (box[4] + p.x) > UNSEEN ||
    pixels[1] - (box[5] + p.y) > UNSEEN ||
    box[6] + p.x - pixels[2] > UNSEEN ||
    box[7] + p.y - pixels[3] > UNSEEN;
  return Number.isFinite(pixels[0] + pixels[1] + pixels[2] + pixels[3]) ? { pixels, cuts } : null;
}

/** `o`'s place under `root`, drawn through `m`, `own` as its bitmap is placed: by its matrix, not its scroll's shift. */
function placeOf(
  o: DisplayObject,
  root: DisplayObject,
  m: Matrix,
  grid: number,
  own: boolean,
): Placed {
  if (o === root || o.parent === null) {
    // The draw's matrix has the scroll's shift in it already.
    const s = own ? o.scroll : null;
    const x = m.tx + (s ? m.a * s.xMin + m.c * s.yMin : 0);
    const y = m.ty + (s ? m.b * s.xMin + m.d * s.yMin : 0);
    return { a: m.a, b: m.b, c: m.c, d: m.d, tx: onGrid(x, grid), ty: onGrid(y, grid), x, y };
  }

  return within(placeOf(o.parent, root, m, grid, false), own ? o.matrix : o.flatPlaced, grid);
}

/** What stands at `m` in the object placed at `p`. */
function within(p: Placed, m: Matrix, grid: number): Placed {
  const x = m.tx * p.a + m.ty * p.c;
  const y = m.tx * p.b + m.ty * p.d;
  return {
    a: m.a * p.a + m.b * p.c,
    b: m.a * p.b + m.b * p.d,
    c: m.c * p.a + m.d * p.c,
    d: m.c * p.b + m.d * p.d,
    tx: onGrid(x, grid) + p.tx,
    ty: onGrid(y, grid) + p.ty,
    x: x + p.x,
    y: y + p.y,
  };
}

/** `o` and what it holds, placed at `p`, into `g`: false where its box is not known. */
function gather(o: DisplayObject, p: Placed, rule: BitmapRule, g: Gathered): boolean {
  const s = o.scroll;
  if (s) {
    // Its edges at whole pixels of its own space, from its origin.
    const r = {
      xMin: 0,
      yMin: 0,
      xMax: Math.max(0, halfEven(s.xMax) - halfEven(s.xMin)),
      yMax: Math.max(0, halfEven(s.yMax) - halfEven(s.yMin)),
    };
    addRect(g, r, p, rule, false, 0);
    const width = Math.max(0, s.xMax - s.xMin);
    reach(g, { xMin: 0, yMin: 0, xMax: width, yMax: Math.max(0, s.yMax - s.yMin) }, p);
    return true;
  }

  if (!gatherOwn(o, p, rule, g)) {
    return false;
  }

  if (!(o instanceof Container)) {
    return true;
  }

  const children = o.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.maskOf !== null || child.clipDepth > 0) {
      continue;
    }

    if (child.space || !gatherChild(child, p, rule, g)) {
      return false;
    }
  }

  return true;
}

/** What `o` draws itself. */
function gatherOwn(o: DisplayObject, p: Placed, rule: BitmapRule, g: Gathered): boolean {
  if (o.drawing) {
    // Lines take their whole widths all round where they reach past the fills, a hairline none.
    const edges = o.drawing.bounds(false, true);
    const lines = o.drawing.bounds(true, true);
    if (edges && lines) {
      const half = Math.max(
        edges.xMin - lines.xMin,
        edges.yMin - lines.yMin,
        lines.xMax - edges.xMax,
        lines.yMax - edges.yMax,
      );
      addRect(
        g,
        half > 0 ? grown(edges, half) : edges,
        p,
        rule,
        half > 0 || o instanceof ShapeObject,
        0,
      );
      reach(g, o.drawing.bounds(true) ?? edges, p);
    }

    return true;
  }

  const shape = o instanceof ShapeObject;
  const text = o instanceof TextObject;
  if (!shape && !text && !(o instanceof BitmapObject) && !(o instanceof VideoObject)) {
    // Text drawn otherwise has its bitmap by its font, which is not known.
    return o instanceof Container && ownBounds(o, true) === null;
  }

  const r = ownBounds(o, true);
  if (r) {
    addRect(g, r, p, rule, shape, text ? 1 : 0);
    reach(g, r, p);
  }

  return true;
}

/** A child of the object placed at `p`: as it is, as its filters grow it, or cut to its mask. */
function gatherChild(child: DisplayObject, p: Placed, rule: BitmapRule, g: Gathered): boolean {
  const at = within(p, child.scroll ? child.matrix : child.placed, rule.grid);
  const { filters, mask } = child;
  // One cached is as one that is not. (Only until the stage first renders it does Flash round its
  // own box to whole pixels first, a pixel more at times.)
  if (filters.length === 0 && mask === null) {
    return gather(child, at, rule, g);
  }

  const own = new Gathered();
  if (!gather(child, at, rule, own)) {
    return false;
  }

  if (mask) {
    const by = new Gathered();
    // One elsewhere is placed otherwise, and one in 3D masks nothing.
    if (
      mask.parent !== child.parent ||
      mask.space ||
      !gather(mask, within(p, mask.scroll ? mask.matrix : mask.placed, rule.grid), rule, by)
    ) {
      return false;
    }

    own.left = Math.max(own.left, by.left);
    own.top = Math.max(own.top, by.top);
    own.right = Math.min(own.right, by.right);
    own.bottom = Math.min(own.bottom, by.bottom);
  }

  const growth = growthOf(filters);
  if (growth === null) {
    return false;
  }

  g.take(own, growth);
  return true;
}

/** How far `filters` grow what they run on in a draw, left, top, right and bottom; null where that is not known. */
function growthOf(filters: readonly Filter[]): readonly number[] | null {
  let grows = NO_GROWTH;
  for (const f of filters) {
    switch (f.kind) {
      case "colorMatrix":
        break;
      case "blur":
      case "glow":
      case "dropShadow":
      case "bevel":
      case "gradientGlow":
      case "gradientBevel":
        if (!isInner(f)) {
          const by = filterGrowth(f);
          grows = grows.map((n, side) => n + Math.max(0, Math.ceil(by[side])));
        }

        break;
      case "convolution": {
        const by = [f.matrixX >> 1, f.matrixY >> 1];
        grows = grows.map((n, side) => n + by[side & 1]);
        break;
      }

      default:
        return null;
    }
  }

  return grows;
}

function grown(r: Rect, by: number): Rect {
  return { xMin: r.xMin - by, yMin: r.yMin - by, xMax: r.xMax + by, yMax: r.yMax + by };
}

/** The end of the pixels of a shape that reaches `high`. */
function shapeEdge(high: number, grid: number): number {
  return Math.floor(high + (grid === 4 ? 0.25 : 0)) + 1;
}

/** The end of the pixels of what reaches `high`, a `shape` or not. */
function edgeOf(high: number, rule: BitmapRule, shape: boolean): number {
  if (rule.old) {
    return Math.ceil(high) + (rule.grid > 1 ? 1 : 0);
  }

  return shape ? shapeEdge(high, rule.grid) : Math.ceil(high);
}

/** `r`, of the object placed at `p`, in pixels, `past` more all round. */
function addRect(
  g: Gathered,
  r: Rect,
  p: Placed,
  rule: BitmapRule,
  shape: boolean,
  past: number,
): void {
  const { grid } = rule;
  const [x0, y0, x1, y1] = through(r, p);
  g.add(
    Math.floor(onGrid(x0, grid) + p.tx) - past,
    Math.floor(onGrid(y0, grid) + p.ty) - past,
    edgeOf(onGrid(x1, grid) + p.tx, rule, shape) + past,
    edgeOf(onGrid(y1, grid) + p.ty, rule, shape) + past,
  );
}

/** `r`, of the object placed at `p`, as far as it is drawn. */
function reach(g: Gathered, r: Rect, p: Placed): void {
  const [x0, y0, x1, y1] = through(r, p);
  g.reach(x0 + p.x, y0 + p.y, x1 + p.x, y1 + p.y);
}

/** The least and the greatest x and y of `r` through `p`'s linear part. */
function through(r: Rect, p: Placed): [number, number, number, number] {
  const { a, b, c, d } = p;
  const xs = [a * r.xMin, a * r.xMax];
  const xt = [c * r.yMin, c * r.yMax];
  const ys = [b * r.xMin, b * r.xMax];
  const yt = [d * r.yMin, d * r.yMax];
  return [
    Math.min(xs[0], xs[1]) + Math.min(xt[0], xt[1]),
    Math.min(ys[0], ys[1]) + Math.min(yt[0], yt[1]),
    Math.max(xs[0], xs[1]) + Math.max(xt[0], xt[1]),
    Math.max(ys[0], ys[1]) + Math.max(yt[0], yt[1]),
  ];
}
