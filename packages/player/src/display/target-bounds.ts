// An object's reported bounds in another's space, as getBounds and getRect
// give them for a target, and on the stage in whole pixels, as pixelBounds:
// corner by corner to the stage and from there into the target's space, or
// through the planes of what is in 3D on the way.
import type { DisplayObject } from "./display.js";
import {
  boxThrough,
  concat,
  IDENTITY,
  invert,
  isProjective,
  newBox,
  type Rect,
  toStage,
  transformRect,
} from "./geometry.js";
import { OWN_SPACE, ownTwips } from "./reported-bounds.js";
import {
  invertTwips,
  joinCorners,
  newMatrix,
  rectTwips,
  throughBoth,
  toStageTwipsInto,
  toUnitsInto,
  twipsInto,
} from "./twips.js";

const TWIPS = 20;

/**
 * What Flash has for the bounds of an object with nothing in it, in twips: a
 * point far off, which goes through matrices as any does, 6710886.4 pixels
 * each way in the space of another object.
 */
export const NOTHING_TWIPS: Rect = {
  xMin: 0x7ffffff,
  yMin: 0x7ffffff,
  xMax: 0x7ffffff,
  yMax: 0x7ffffff,
};

const units = newMatrix();

/**
 * pixelBounds of `d`, in units of the renderer (toUnitsInto), `perPixel` of
 * them a pixel, `alone` with its own matrix only: its own box, where it would
 * lie without its own scroll (a scroll above shifts it, and one in it counts
 * as ever: the `scroll-hits` case), its place cut to a whole pixel toward 0,
 * its sides each out to whole ones; a point for `d` with nothing in it, or
 * where `point`.
 */
export function pixelBox(
  d: DisplayObject,
  stage: DisplayObject | null,
  perPixel: number,
  alone: boolean,
  point: boolean,
): { x: number; y: number; width: number; height: number } {
  if (alone) {
    twipsInto(units, d.matrix);
  } else {
    toUnitsInto(units, d.matrix, d.parent, stage, perPixel);
  }

  const own = point ? null : ownTwips(d, true, false);
  const box = newBox();
  if (own === null) {
    joinCorners(box, 0, 0, 0, 0, units);
  } else {
    joinCorners(box, own.xMin, own.yMin, own.xMax, own.yMax, units);
  }

  return {
    x: Math.trunc(box.xMin / perPixel) + 0,
    y: Math.trunc(box.yMin / perPixel) + 0,
    width: Math.ceil((box.xMax - box.xMin) / perPixel),
    height: Math.ceil((box.yMax - box.yMin) / perPixel),
  };
}

const upward = newMatrix();
const downward = newMatrix();

/**
 * `own`, a box in twips of `d`'s space, in `target`'s: as Flash takes it,
 * the box's corners to the stage, each to a twip, and from there each into
 * the target's space, to a twip again, even where the target is `d`'s
 * parent. So getBounds of a turned object is the box of a box, but of one
 * alone, however deep it is. The stage, or null, is a target like another, and
 * one scaled to nothing leaves the corners on the stage.
 */
export function boxIn(
  own: Rect,
  d: DisplayObject,
  target: DisplayObject | null,
  stage: DisplayObject | null,
): Rect {
  if (projects(d, stage) || projects(target, stage)) {
    const r = {
      xMin: own.xMin / TWIPS,
      yMin: own.yMin / TWIPS,
      xMax: own.xMax / TWIPS,
      yMax: own.yMax / TWIPS,
    };
    return rectTwips(boundsInThrough(d, target, stage, r), null);
  }

  toStageTwipsInto(upward, d.placed, d.parent, stage);
  if (target === null || target === stage) {
    return throughBoth(own, upward, OWN_SPACE);
  }

  toStageTwipsInto(downward, target.placed, target.parent, stage);
  return throughBoth(own, upward, invertTwips(downward) ?? OWN_SPACE);
}

/** Whether `d` or anything above it up to `stage` is seen in perspective. */
export function projects(d: DisplayObject | null, stage: DisplayObject | null): boolean {
  for (let o = d; o !== null && o !== stage; o = o.parent) {
    if (o.space !== null && isProjective(o.placed)) {
      return true;
    }
  }

  return false;
}

/** boxIn, in pixels, where a plane is on the way: up or down through a projective matrix. */
function boundsInThrough(
  d: DisplayObject,
  target: DisplayObject | null,
  stage: DisplayObject | null,
  own: Rect,
): Rect {
  const up = toStage(d, stage);
  const down =
    target === null || target === stage ? IDENTITY : (invert(toStage(target, stage)) ?? IDENTITY);
  if (!isProjective(up)) {
    return transformRect(own, concat(up, down));
  }

  // Through a plane: a 2D object's only up to where it and the target meet, so that a plane and
  // its inverse do not both go into it, out to whole pixels where they cancel.
  if (!d.space) {
    let common: DisplayObject | null = target;
    while (common && !common.encloses(d)) {
      common = common.parent;
    }

    if (target === null || !common || common === stage) {
      return transformRect(own, concat(up, down));
    }

    const toTarget = target === common ? IDENTITY : invert(toStage(target, common));
    return toTarget
      ? transformRect(own, concat(toStage(d, common), toTarget))
      : transformRect(own, concat(up, down));
  }

  // A 3D object's, as Flash measures it: the box on the stage, out to whole pixels, then that
  // box taken into the target's space, a box of a box (the `three-d-bounds` case).
  const box = transformRect(own, up);
  return down === IDENTITY ? box : boxThrough(box, down);
}
