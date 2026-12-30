// A display object drawn into a bitmap: rendered by the host's renderer
// over its own bounds alone, then composited as a bitmap is
// (composite.ts). AS3's BitmapData.draw and AVM1's share it.

import { paintBounds } from "../display/bounds.js";
import { Container } from "../display/container.js";
import { backgrounds, type DisplayObject, pickWork } from "../display/displayobject.js";
import { transformRect, union } from "../display/geometry.js";
import { holdsBackground, ownBox } from "../display/opaque-box.js";
import { drawnAsStage } from "../display/perspective.js";
import { VideoObject } from "../display/videoobject.js";
import type { Drawer } from "../hosts.js";
import { drawnBy } from "../scene/bitmap-box.js";
import { filtersPadding, needsBitmapEdges } from "../scene/filters.js";
import { BitmapStore, noticesRead } from "./bitmap.js";
import { type Affine, type ColorTransformValues, drawBitmap } from "./composite.js";
import { drawClock } from "./draw-clock.js";
import type { PixelRect } from "./pixel-rect.js";

/** Samples a side on Flash's stage grid, also used by AVM1's BitmapData.draw. */
export function stageSamples(quality: string): number {
  switch (quality) {
    case "LOW":
      return 1;
    case "MEDIUM":
      return 2;
    default:
      return 4;
  }
}

/** Effects keep the existing display-list compositor, including its mask placement. */
export function videoNeedsRenderer(video: VideoObject): boolean {
  return (
    video.filters.length > 0 ||
    video.mask !== null ||
    video.scroll !== null ||
    video.opaqueBackground !== null
  );
}

/** A plain Video copies its host's CPU frame without rendering or reading back a texture. */
export function drawVideo(
  store: BitmapStore,
  video: VideoObject,
  m: Affine,
  c: ColorTransformValues | null,
  blend: string,
  r: PixelRect | null,
  smoothing: boolean,
): void {
  const frame = video.picture ? video.source?.bitmap() : null;
  if (!frame) {
    return;
  }

  const sx = video.boxWidth / frame.width;
  const sy = video.boxHeight / frame.height;
  const placed = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
  drawBitmap(store, frame, placed, c, blend, r, smoothing, false, "bitmap");
}

/** `d` drawn into `store` through `m`, as drawInto draws a display object. */
function drawObject(
  drawer: Drawer,
  store: BitmapStore,
  d: DisplayObject,
  m: Affine,
  c: ColorTransformValues | null,
  blend: string,
  r: PixelRect | null,
  samples: number,
): void {
  const filled = holdsAny(d);
  const part = partDrawn(store, d, m, r, filled);
  if (!part) {
    return;
  }

  const { x: x0, y: y0, width, height } = part;
  const placed = { ...m, tx: m.tx - x0, ty: m.ty - y0 };
  // What the renderer follows of the draw, where it keeps stores at the display's resolution.
  const follows = drawer.displayDraws === true;
  const before = follows ? store.version : 0;
  const solid = follows ? store.solidPixel : null;

  // Erase and alpha go by where the object is, not how much of a pixel it covers: adl draws
  // them unsmoothed, as low quality draws.
  const grid = blend === "erase" || blend === "alpha" ? 1 : samples;

  // A renderer can composite the draw itself, tinted where it tints: the result then stays
  // where it was drawn, a GPU's read back only if a script reads it.
  const transform = c && !unchanging(c) ? c : null;
  // Neither the transform nor the blend takes an opaque background: those first, as they are.
  const apart = filled && (blend !== "normal" || transform !== null);
  if (apart) {
    drawBackgrounds(drawer, store, d, m, r, samples);
  }

  if (
    apart
      ? false
      : blend !== "normal"
        ? drawer.drawBlended?.(store, d, placed, x0, y0, width, height, grid, transform, blend)
        : transform
          ? drawer.drawTinted?.(store, d, placed, x0, y0, width, height, samples, transform)
          : drawer.drawInto(store, d, placed, x0, y0, width, height, samples)
  ) {
    if (follows) {
      const plain = blend === "normal" && !transform;
      drawer.drawn?.(store, d, placed, x0, y0, width, height, samples, plain, before, solid);
    }

    return;
  }

  const drawn = new BitmapStore(width, height, true, 0);
  try {
    const at = { a: 1, b: 0, c: 0, d: 1, tx: x0, ty: y0 };
    const take = () => drawer.snapshot(d, placed, width, height, grid);
    drawn.pixels = apart ? snapshotPart("rest", take) : take();
    // Not where compositing reads back what is below first.
    const timed = drawer.snapshotComposited && blend !== "normal" && !store.newerOnGpu;
    const start = timed ? drawClock() : 0;
    drawBitmap(store, drawn, at, transform, blend, r, false, false, "drawing");
    if (timed) {
      drawer.snapshotComposited?.(width * height, drawClock() - start);
    }
  } finally {
    // As the drawer may have marked it (DrawChoice.snapshotBlended).
    store.drawnByChoice = false;
  }

  if (follows) {
    const plain = blend === "normal" && !transform;
    drawer.drawn?.(store, d, placed, x0, y0, width, height, samples, plain, before, solid);
  }
}

/** Whether anything in `d`, or `d`, has an opaque background. */
const holdsAny = (d: DisplayObject): boolean => backgrounds.given && holdsBackground(d);

/**
 * The part of `store` that `d` can reach drawn into it through `m`: its
 * bounds through the matrix, a pixel wider for anti-aliasing and as far as
 * its filters draw past it, within the clip `r` and the bitmap, so that the
 * snapshot's cost is the object's size, not the bitmap's; null for none.
 * `filled` where it holds an opaque background, whose box holds what is not
 * painted too.
 */
function partDrawn(
  store: BitmapStore,
  d: DisplayObject,
  m: Affine,
  r: PixelRect | null,
  filled: boolean,
): PixelRect | null {
  const painted = paintBounds(d, true);
  const local = filled ? union(painted, ownBox(d, 0)) : painted;
  if (!local) {
    return null;
  }

  const reach = transformRect(local, m);
  const past = 1 + filtersReach(d);
  const x = Math.max(0, Math.floor(reach.xMin) - past, r ? r.x : 0);
  const y = Math.max(0, Math.floor(reach.yMin) - past, r ? r.y : 0);
  const right = Math.min(
    store.width,
    Math.ceil(reach.xMax) + past,
    r ? r.x + r.width : store.width,
  );
  const bottom = Math.min(
    store.height,
    Math.ceil(reach.yMax) + past,
    r ? r.y + r.height : store.height,
  );
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

/** The opaque backgrounds of `d` and of what it holds alone, drawn into `store` through `m`. */
function drawBackgrounds(
  drawer: Drawer,
  store: BitmapStore,
  d: DisplayObject,
  m: Affine,
  r: PixelRect | null,
  samples: number,
): void {
  const part = partDrawn(store, d, m, r, true);
  if (part) {
    const { x, y, width, height } = part;
    const placed = { ...m, tx: m.tx - x, ty: m.ty - y };
    const drawn = new BitmapStore(width, height, true, 0);
    drawn.pixels = snapshotPart("backgrounds", () =>
      drawer.snapshot(d, placed, width, height, samples),
    );
    const at = { a: 1, b: 0, c: 0, d: 1, tx: x, ty: y };
    drawBitmap(store, drawn, at, null, "normal", r, false, false, "drawing");
  }
}

/** A Bitmap's opaque background drawn into `store`, before its bitmap is as any other. */
export function drawBitmapBackground(
  drawer: Drawer | null,
  store: BitmapStore,
  d: DisplayObject,
  m: Affine,
  r: PixelRect | null,
  samples: number,
): void {
  if (d.opaqueBackground === null) {
    return;
  }

  if (!drawer) {
    throw new Error("A renderer is required for this display-object copy");
  }

  drawBackgrounds(drawer, store, d, m, r, samples);
}

/** What `take` takes of an object's draw, one part of it alone (backgrounds.part). */
function snapshotPart(part: "backgrounds" | "rest", take: () => Uint32Array): Uint32Array {
  backgrounds.part = part;
  try {
    return take();
  } finally {
    backgrounds.part = "all";
  }
}

/**
 * How far past `d`'s bounds its filters, and those of what it holds, draw
 * in a bitmap, in the bitmap's pixels, which a draw filters at whatever
 * its matrix: each object's padding (filtersPadding) past the furthest of
 * those in it. A glow drawn into a bitmap is drawn whole, as adl draws it.
 */
function filtersReach(d: DisplayObject): number {
  let within = 0;
  if (d instanceof Container) {
    const children = d.children;
    for (let i = 0; i < children.length; i++) {
      within = Math.max(within, filtersReach(children[i]));
    }
  }

  if (d.filters.length === 0) {
    return within;
  }

  // As far as adl's bitmap may reach past the object, whatever the draw's matrix (bitmapEdges).
  return within + filtersPadding(d.filters, 1, needsBitmapEdges(d.filters) ? 2 : 0);
}

/** Whether `c` leaves every colour as it is, as a layer's own colour transform often does. */
function unchanging(c: ColorTransformValues): boolean {
  return (
    c.rMul === 1 &&
    c.gMul === 1 &&
    c.bMul === 1 &&
    c.aMul === 1 &&
    c.rAdd === 0 &&
    c.gAdd === 0 &&
    c.bAdd === 0 &&
    c.aAdd === 0
  );
}

/**
 * A display object drawn into `store` through `m` by `drawer`, the host's
 * renderer, over its own bounds alone, then composited as a bitmap is: an
 * AS3 BitmapData's draw, and an AVM1 one's.
 */
export function drawDisplayObject(
  drawer: Drawer | null,
  store: BitmapStore,
  d: DisplayObject,
  m: Affine,
  c: ColorTransformValues | null,
  blend: string,
  r: PixelRect | null,
  samples: number,
  old = false,
): void {
  // What a draw keeps by the Bitmaps' marks, the stores' changes after it mark again (noticesRead).
  noticesRead();
  drawnBy.old = old;
  try {
    drawDisplayObjectNow(drawer, store, d, m, c, blend, r, samples);
  } finally {
    drawnBy.old = false;
    noticesRead();
  }
}

function drawDisplayObjectNow(
  drawer: Drawer | null,
  store: BitmapStore,
  d: DisplayObject,
  m: Affine,
  c: ColorTransformValues | null,
  blend: string,
  r: PixelRect | null,
  samples: number,
): void {
  if (d instanceof VideoObject && !videoNeedsRenderer(d)) {
    drawVideo(store, d, m, c, blend, r, d.smoothed);
    return;
  }

  if (!drawer) {
    throw new Error("A renderer is required for this display-object copy");
  }

  // What is in 3D in an object on no stage projects as on a stage the bitmap's size.
  let top: DisplayObject = d;
  while (top.parent) {
    top = top.parent;
  }

  const restore = drawnAsStage(top, store.width, store.height);
  if (!restore) {
    drawObject(drawer, store, d, m, c, blend, r, samples);
    return;
  }

  // Planes in perspective made before are made again, for that stage and after it; only then,
  // as each change picks the pointer's hover again and remakes every plane.
  pickWork.changes++;
  try {
    drawObject(drawer, store, d, m, c, blend, r, samples);
  } finally {
    restore();
    pickWork.changes++;
  }
}
