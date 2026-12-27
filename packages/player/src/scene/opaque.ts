// Opaque backgrounds as the walk (walk.ts) draws them, as Flash Player 32
// does (docs/architecture/compositing.md, "Opaque backgrounds"): an object's
// box filled under all it draws, over all that is below it, in its colour as
// it is, whatever alpha, colour transform and blend mode it and those it is in
// have. So the ones in a blend's layer are drawn before it, onto what the
// layer is composited onto, and in the layer what they cover is erased. A
// bitmap Flash makes of an object, for its filters, its 3D transform or a
// blend of one cached, has those in it drawn in it.
import type { Matrix } from "@swf2es/format";
import { ERASE, NORMAL } from "@swf2es/render";
import { Container } from "../display/container.js";
import { backgrounds, type DisplayObject, TRANSFORM } from "../display/displayobject.js";
import { halfEven, type Rect } from "../display/geometry.js";
import { holdsBackground, opaqueBox, PLANE_MARGIN, wholeBox } from "../display/opaque-box.js";
import { cached } from "../display/shapeobject.js";
import type { TwipsMatrix } from "../display/twips.js";
import { Clips } from "../display/walk.js";
import { placedMask, pushMask } from "./mask-walk.js";
import type { RenderView } from "./view.js";

const TWIPS = 20;

/** From twips to twips: what a turned object's box is measured through. */
const OWN_SPACE: TwipsMatrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** A colour as a row gives it to a white quad, rewritten for each. */
const paint = { rMul: 1, gMul: 1, bMul: 1, aMul: 1, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };

/** An object's box as last measured (Boxes). */
interface Kept {
  frame: number;
  generation: number;
  perPixel: number;
  upright: boolean;
  m: TwipsMatrix;
  box: Rect | null;
}

/** The boxes of the objects with an opaque background, those of more than a bitmap or a text kept while nothing in them changes. */
export class Boxes {
  private readonly kept = new WeakMap<DisplayObject, Kept>();

  /** opaqueBox of `o` in this frame of `view`. */
  of(
    view: RenderView,
    o: DisplayObject,
    m: TwipsMatrix,
    perPixel: number,
    upright: boolean,
  ): Rect | null {
    if (!(o instanceof Container || o.drawing)) {
      return opaqueBox(o, m, perPixel, upright).box;
    }

    const k = this.kept.get(o);
    // Its flags tell of a change since the frame before's walk, which cleared them.
    const unchanged =
      k !== undefined &&
      (k.frame === view.frames ||
        (k.frame === view.frames - 1 &&
          (o.dirty & ~TRANSFORM) === 0 &&
          !(o instanceof Container && o.descendantsDirty)));
    if (
      unchanged &&
      k.generation === view.keptGeneration &&
      k.perPixel === perPixel &&
      k.upright === upright &&
      k.m.a === m.a &&
      k.m.b === m.b &&
      k.m.c === m.c &&
      k.m.d === m.d
    ) {
      if (!view.snapshotting) {
        k.frame = view.frames;
      }

      return k.box;
    }

    const { box, outside } = opaqueBox(o, m, perPixel, upright);
    if (!view.snapshotting && !outside) {
      const generation = view.keptGeneration;
      this.kept.set(o, { frame: view.frames, generation, perPixel, upright, m: { ...m }, box });
    }

    return box;
  }
}

/**
 * The opaque background of `o`, placed by `view.places[at]`, drawn where the
 * walk is: or, in a blend's layer, below which it is drawn already
 * (drawBackgroundsBelow), what it covers of the layer erased.
 */
export function drawBackground(view: RenderView, o: DisplayObject, at: number): void {
  if (view.inAlphaMask) {
    return;
  }

  const erase = inBlend(view, o);
  if (erase && view.scene.length === view.blendedFrom) {
    return;
  }

  const p = view.places;
  const unit = view.target.scale / view.target.pixel;
  const perPixel = unitsAPixel(view);
  const k = Math.fround((unit * perPixel) / TWIPS);
  const a = p[at];
  const b = p[at + 1];
  const c = p[at + 2];
  const d = p[at + 3];
  if (!Number.isFinite(p[at + 4] + p[at + 5]) || a * d - b * c === 0) {
    return;
  }

  const straight = Math.abs(b) + Math.abs(c) < STRAIGHT * (Math.abs(a) + Math.abs(d));
  const upright = straight || Math.abs(a) + Math.abs(d) < STRAIGHT * (Math.abs(b) + Math.abs(c));
  const m = upright
    ? {
        a: straight ? Math.fround(Math.fround(a) * k) : 0,
        b: straight ? 0 : Math.fround(Math.fround(b) * k),
        c: straight ? 0 : Math.fround(Math.fround(c) * k),
        d: straight ? Math.fround(Math.fround(d) * k) : 0,
        tx: 0,
        ty: 0,
      }
    : OWN_SPACE;
  const box = view.boxes.of(view, o, m, perPixel, upright);
  if (!box) {
    return;
  }

  const fill = erase ? 0 : (o.opaqueBackground as number);
  paint.rMul = (fill >> 16) / 255;
  paint.gMul = ((fill >> 8) & 0xff) / 255;
  paint.bMul = (fill & 0xff) / 255;
  // The box of a scrolled object is where the object is, not where its scroll moves what it draws.
  const r = o.scroll;
  const x = unitsTo(view, o, at + 4, r ? a * r.xMin + c * r.yMin : 0, unit * perPixel);
  const y = unitsTo(view, o, at + 5, r ? b * r.xMin + d * r.yMin : 0, unit * perPixel);
  let row: number;
  if (upright) {
    // Whole pixels, out from the box and from where the object's own pixel begins.
    const margin = view.planes.inPass && o === view.drawRoot ? planeMargin(o) : 0;
    const { xMin, yMin, xMax, yMax } = wholeBox(box, perPixel, margin);
    if (xMax <= xMin || yMax <= yMin) {
      return;
    }

    row = view.rows.add(
      (xMax - xMin) / unit,
      0,
      0,
      (yMax - yMin) / unit,
      (Math.floor(x / perPixel) + xMin) / unit,
      (Math.floor(y / perPixel) + yMin) / unit,
      paint,
    );
  } else {
    const left = box.xMin / TWIPS;
    const top = box.yMin / TWIPS;
    const width = (box.xMax - box.xMin) / TWIPS;
    const height = (box.yMax - box.yMin) / TWIPS;
    const units = unit * perPixel;
    row = view.rows.add(
      a * width,
      b * width,
      c * height,
      d * height,
      x / units + a * left + c * top,
      y / units + b * left + d * top,
      paint,
    );
  }

  const quad = view.parts.unitQuad();
  view.geometries.use(quad.id);
  view.scene.draw(quad.id, row, erase ? ERASE : NORMAL);
}

/**
 * Where `o` is along an axis, its place's at `view.places[i]`, `by` more, in
 * whole units, `units` of them a pixel of the stage: a sum of whole ones, as
 * Flash's matrices round where each object is in its parent, a half to the
 * even one, and as BitmapData.draw takes its matrix, down.
 */
function unitsTo(view: RenderView, o: DisplayObject, i: number, by: number, units: number): number {
  const p = view.places;
  const drawn = view.drawRoot;
  let sum = 0;
  let from = i;
  let moved = by;
  for (let q: DisplayObject | null = o; q; q = q === drawn ? null : q.parent) {
    const v = settled((p[from] - p[from - 6] + moved) * units);
    sum += q === drawn ? Math.floor(v) : halfEven(v);
    moved = 0;
    from -= 6;
  }

  return sum + halfEven(settled(p[from] * units));
}

/** `v` without the last bits that sums of doubles leave, which would keep it off a whole or a half. */
const settled = (v: number): number => Math.round(v * 2 ** 20) / 2 ** 20;

/** The least part of its scales a matrix' skew is taken for one. */
const STRAIGHT = 1e-7;

/** How far past its box a 3D object's is filled: over the edge its quad reads its bitmap past, where no filter does. */
function planeMargin(o: DisplayObject): number {
  return o.filters.length > 0 ? PLANE_MARGIN : PLANE_MARGIN + 1;
}

/** The units a pixel of the screen, or of the bitmap drawn into, that Flash's renderer places by at the quality it draws at. */
function unitsAPixel(view: RenderView): number {
  if (view.drawRoot !== null) {
    return Math.min(4, view.target.pixel);
  }

  switch (view.stageQuality) {
    case "LOW":
      return 1;
    case "MEDIUM":
      return 2;
    default:
      return 4;
  }
}

/**
 * The opaque backgrounds in the layer `o`'s blend is about to begin, `o`'s
 * and those of all it holds, in the order they are met, drawn onto what the
 * layer is composited onto. `o` is placed by `view.places[at]`. Returns
 * whether it holds any.
 */
export function drawBackgroundsBelow(view: RenderView, o: DisplayObject, at: number): boolean {
  if (!backgrounds.given || view.inAlphaMask || !holdsBackground(o)) {
    return false;
  }

  drawWithin(view, o, at);
  return true;
}

/** The opaque backgrounds alone of `o`, the root of a draw into a bitmap (backgrounds.part). */
export function drawBackgroundsAlone(view: RenderView, o: DisplayObject): void {
  if (o.filters.length === 0 && !alphaMasked(view, o)) {
    drawPlaced(view, o, view.drawMatrix);
  }
}

/** Those of `o`, placed by `m` in the space of the walk's depth, masked as `o` is. */
function drawPlaced(view: RenderView, o: DisplayObject, m: Matrix): void {
  const at = view.walkDepth * 6;
  if (at + 12 > view.places.length) {
    const grown = new Float64Array(view.places.length * 2);
    grown.set(view.places);
    view.places = grown;
  }

  const p = view.places;
  p[at + 6] = p[at] * m.a + p[at + 2] * m.b;
  p[at + 7] = p[at + 1] * m.a + p[at + 3] * m.b;
  p[at + 8] = p[at] * m.c + p[at + 2] * m.d;
  p[at + 9] = p[at + 1] * m.c + p[at + 3] * m.d;
  p[at + 10] = p[at] * m.tx + p[at + 2] * m.ty + p[at + 4];
  p[at + 11] = p[at + 1] * m.tx + p[at + 3] * m.ty + p[at + 5];

  view.walkDepth++;
  const mask = o.mask && !o.mask.space && !o.mask.encloses(o) ? o.mask : null;
  if (mask) {
    pushMask(view, mask, placedMask(view, mask));
  }

  drawWithin(view, o, at + 6);
  if (mask) {
    view.masks.popMask(view.scene);
  }

  view.walkDepth--;
}

/** Those of `o`, placed by `view.places[at]`, and of its children, clipped by its scroll and by its timeline's masks. */
function drawWithin(view: RenderView, o: DisplayObject, at: number): void {
  if (o.opaqueBackground !== null) {
    drawBackground(view, o, at);
  }

  if (!(o instanceof Container)) {
    return;
  }

  const { masks, scene, rows } = view;
  const r = o.scroll;
  if (r) {
    const width = Math.max(0, r.xMax - r.xMin);
    const height = Math.max(0, r.yMax - r.yMin);
    const first = masks.maskBegin(scene);
    masks.rectMask(scene, rows, view.places, at, r.xMin, r.yMin, width, height);
    masks.maskUse(scene, first);
  }

  const clips = new Clips();
  let open = 0;
  for (const child of o.children) {
    for (const n = clips.enter(child); open > n; open--) {
      masks.popMask(scene);
    }

    if (child.clipDepth > 0) {
      const [a, b, c, d, tx, ty] = view.places.subarray(at, at + 6);
      const { snapshotting, leastWidth } = view;
      const first = masks.maskBegin(scene);
      masks.walkMask(scene, rows, snapshotting, leastWidth, child, a, b, c, d, tx, ty, false, true);
      masks.maskUse(scene, first);
      open++;
    } else if (
      child.visible &&
      child.maskOf === null &&
      !hasBitmap(child) &&
      holdsBackground(child)
    ) {
      drawPlaced(view, child, child.flatPlaced);
    }
  }

  for (; open > 0; open--) {
    masks.popMask(scene);
  }

  if (r) {
    masks.popMask(scene);
  }
}

/**
 * Whether the opaque backgrounds in `o`, met in a blend's layer, are drawn
 * where they are met: in a bitmap Flash makes of it, for its filters or its
 * plane, or as it is cached.
 */
function hasBitmap(o: DisplayObject): boolean {
  return o.filters.length > 0 || o.space !== null || o.cachedAsBitmap;
}

/** Whether `o` is in the layer the walk is in, one for its blend alone, and in no bitmap in it. */
function inBlend(view: RenderView, o: DisplayObject): boolean {
  const blended = view.blended;
  if (!blended) {
    return false;
  }

  for (let p: DisplayObject | null = o; p && p !== blended; p = p.parent) {
    if (hasBitmap(p)) {
      return false;
    }
  }

  return true;
}

/** Whether `o` is masked by its mask's alpha, not its shape (walk.ts). */
function alphaMasked(view: RenderView, o: DisplayObject): boolean {
  const mask = o.mask;
  return (
    mask?.parent != null &&
    !mask.space &&
    !mask.encloses(o) &&
    !view.inAlphaMask &&
    cached(o) &&
    cached(mask)
  );
}
