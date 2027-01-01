// How a kept picture (pictures.ts) is drawn: where the object lies in it, how large it is, and the
// object drawn alone into its cell. An exact one is drawn as the object is on the screen, a texel a
// pixel; any other as it is but not turned, and a step of scale larger.
import type { Matrix } from "@swf2es/format";
import { drawnArea } from "@swf2es/render";
import { paintBounds } from "../display/bounds.js";
import { Container } from "../display/container.js";
import type { DisplayObject } from "../display/displayobject.js";
import type { Rect } from "../display/geometry.js";
import { ownBounds } from "../display/own-bounds.js";
import { filtersPadding } from "./filters.js";
import type { Cell } from "./picture-pages.js";
import { drawAlone, drawOnBackend } from "./snapshots.js";
import type { RenderView } from "./view.js";

/** The scales pictures are drawn at, each a fifth over the last. */
const STEP = 1.2;
/** The most texels a side of one. */
const LARGEST = 512;

/** Pixels a picture has past what its filters reach, on each side. */
const MARGIN = 2;

/** The box being measured, in the picture's pixels, and the same without what filters grow it by. */
const box = { left: 0, top: 0, right: 0, bottom: 0 };
const bare = { left: 0, top: 0, right: 0, bottom: 0 };
/** What was drawn: least x and y, then greatest (drawnArea). */
const drawn = [0, 0, 0, 0];

/** The picture to be drawn, as planPicture found it. */
export const planned = {
  /** What it is drawn through, but for where it lies. */
  a: 1,
  b: 0,
  c: 0,
  d: 1,
  /** How far into a pixel its object's origin lies, in an exact one. */
  fx: 0,
  fy: 0,
  /** How much larger than on the screen, and the pixels its filters are given in to one of its own. */
  larger: 1,
  units: 1,
  /** Its box, from its object's origin. */
  left: 0,
  top: 0,
  width: 0,
  height: 0,
};

/** What planPicture says: a picture to draw, nothing in it, or none to be had. */
const DRAWN = 0;
export const EMPTY = 1;
export const REFUSED = 2;

/** The step of scale at or above `s`. */
function stepped(s: number): number {
  return STEP ** Math.ceil(Math.log(s) / Math.log(STEP) - 0.02);
}

/** A picture of `o` planned, shown under `at` (a b c d tx ty) on a target of `scale`. */
export function planPicture(
  o: DisplayObject,
  at: Float64Array,
  scale: number,
  exact: boolean,
): number {
  const p = planned;
  const area = Math.abs(at[0] * at[3] - at[1] * at[2]);
  if (!(area * scale * scale > 1e-6)) {
    return REFUSED;
  }

  p.fx = 0;
  p.fy = 0;
  p.larger = 1;
  if (exact) {
    p.a = at[0] * scale;
    p.b = at[1] * scale;
    p.c = at[2] * scale;
    p.d = at[3] * scale;
    p.fx = at[4] * scale - Math.floor(at[4] * scale);
    p.fy = at[5] * scale - Math.floor(at[5] * scale);
  } else {
    // Its transform's stretch alone, the root of its square, for its filters, which look the same
    // turned, to look so however it is slanted.
    const aa = at[0] * at[0] + at[1] * at[1];
    const dd = at[2] * at[2] + at[3] * at[3];
    const root = Math.sqrt(aa + dd + 2 * area);
    const size = Math.sqrt(area) * scale;
    p.larger = stepped(size) / size;
    const k = (scale * p.larger) / root;
    p.a = (aa + area) * k;
    p.b = (at[0] * at[2] + at[1] * at[3]) * k;
    p.c = p.b;
    p.d = (dd + area) * k;
  }

  // Shown, its filters are to reach as far as on the screen.
  p.units = scale * p.larger;
  empty(box);
  empty(bare);
  reach(o, p.a, p.b, p.c, p.d, p.fx, p.fy, p.units);
  if (!(box.right > box.left && box.bottom > box.top)) {
    return EMPTY;
  }

  const pad = filtersPadding(o.filters, p.units) + MARGIN;
  p.left = Math.floor(box.left - pad);
  p.top = Math.floor(box.top - pad);
  p.width = Math.ceil(box.right + pad) - p.left;
  p.height = Math.ceil(box.bottom + pad) - p.top;
  return p.width > LARGEST || p.height > LARGEST ? REFUSED : DRAWN;
}

/** `o` drawn into `cell` as planned; whether it was. */
export function drawPlanned(view: RenderView, o: DisplayObject, cell: Cell): boolean {
  const { a, b, c, d, fx, fy, left, top, width, height, units } = planned;
  const id = cell.page.handle.id;
  view.backend.fillTexture(view.textures, id, cell.x, cell.y, cell.width, cell.height, 0);
  // None where the stage's edges have none, at a low quality too.
  const samples = view.backend.samples <= 1 ? 1 : width * height <= LARGEST * (LARGEST / 2) ? 4 : 2;
  const m = { a, b, c, d, tx: fx - left, ty: fy - top };
  // Something in it still to come, or drawn by what no flag tells, would stand as it is now; and what
  // is past the last mask there is room for is drawn whole, which the stage's layer cuts to its box.
  const passing = view.passing + view.masks.past;
  const done = drawAlone(
    view,
    o,
    m,
    width,
    height,
    samples,
    (n) => within(view, n) && drawOnBackend(view, width, height, n, id, cell.x, cell.y, false),
    1,
    units,
    planned.larger,
  );
  return Boolean(done) && view.passing + view.masks.past === passing;
}

/** `box` grown by what `o` draws through a b c d tx ty, its own filters left out, those in it in. */
function reach(
  o: DisplayObject,
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
  units: number,
): void {
  const container = o instanceof Container;
  const own = container ? ownBounds(o, true) : paintBounds(o, true, true);
  if (own) {
    grow(own, a, b, c, d, tx, ty);
  }

  if (!container) {
    return;
  }

  const children = (o as Container).children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child.visible || child.clipDepth > 0 || child.maskOf) {
      continue;
    }

    const m: Matrix = child.placed;
    const pad = child.filters.length > 0 ? filtersPadding(child.filters, units) : 0;
    const { left, top, right, bottom } = box;
    if (pad > 0) {
      empty(box);
    }

    reach(
      child,
      a * m.a + c * m.b,
      b * m.a + d * m.b,
      a * m.c + c * m.d,
      b * m.c + d * m.d,
      a * m.tx + c * m.ty + tx,
      b * m.tx + d * m.ty + ty,
      units,
    );
    if (pad > 0) {
      box.left = Math.min(left, box.left - pad);
      box.top = Math.min(top, box.top - pad);
      box.right = Math.max(right, box.right + pad);
      box.bottom = Math.max(bottom, box.bottom + pad);
    }
  }
}

function grow(r: Rect, a: number, b: number, c: number, d: number, tx: number, ty: number): void {
  for (let i = 0; i < 4; i++) {
    const x = i & 1 ? r.xMax : r.xMin;
    const y = i & 2 ? r.yMax : r.yMin;
    const px = a * x + c * y + tx;
    const py = b * x + d * y + ty;
    box.left = Math.min(box.left, px);
    box.top = Math.min(box.top, py);
    box.right = Math.max(box.right, px);
    box.bottom = Math.max(box.bottom, py);
    bare.left = Math.min(bare.left, px);
    bare.top = Math.min(bare.top, py);
    bare.right = Math.max(bare.right, px);
    bare.bottom = Math.max(bare.bottom, py);
  }
}

function empty(r: typeof box): void {
  r.left = Number.POSITIVE_INFINITY;
  r.top = Number.POSITIVE_INFINITY;
  r.right = Number.NEGATIVE_INFINITY;
  r.bottom = Number.NEGATIVE_INFINITY;
}

/**
 * Whether what `view` is to draw, at `n` samples a side, lies within the bounds the picture was
 * planned by. What a SWF's tag declares may be less than its shape or text, and a script's line
 * reaches past its drawing's at a mitred corner: the stage measures what it draws, and a picture
 * would cut it. Looked at as the picture is drawn, once for all the frames it is shown in.
 */
function within(view: RenderView, n: number): boolean {
  drawnArea(view.scene, view.rows, view.geometries, 0, view.target.scale, drawn);
  const { left, top } = planned;
  return (
    drawn[0] >= (bare.left - left - MARGIN) * n &&
    drawn[1] >= (bare.top - top - MARGIN) * n &&
    drawn[2] <= (bare.right - left + MARGIN) * n &&
    drawn[3] <= (bare.bottom - top + MARGIN) * n
  );
}
