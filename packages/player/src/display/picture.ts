// The picture last drawn, which a script's shape test goes by, as Flash's
// does, and not by where things are since (docs/architecture/rendering.md,
// "The picture a script tests"). None is kept: an object that moves notes
// where it was drawn (DisplayObject.moving), and the test asks there.
import type { Matrix } from "@swf2es/format";
import type { DisplayObject } from "./displayobject.js";
import type { Drawing } from "./drawing.js";
import { concat, IDENTITY, invert, type Rect, shifted } from "./geometry.js";
import type { ShapeCharacter } from "./timeline.js";

/**
 * The clock of pictures. What is noted after `drawnAt` was so since the
 * stage was last drawn. What changed between that and `flushedAt` is in no
 * picture any more, and nothing at all is from `lostAt` on, until the
 * stage is drawn again. One for every player on the page, as pickWork is:
 * another's frame, drawn between a timer of this one's and its next frame,
 * has what the timer moved count as drawn there. `drawnBefore` is the
 * `drawnAt` of the picture before the last, and `testedAt` when a script's
 * test last noted a picture made for it (FirstTest).
 */
export const pictures = {
  clock: 1,
  drawnAt: 0,
  drawnBefore: 0,
  flushedAt: 0,
  lostAt: 0,
  testedAt: 0,
};

/**
 * The stage is drawn: at the end of a frame, `stage`'s, whether a host
 * shows it or not and however many play in one of its calls, and where
 * Flash draws between frames.
 */
export function pictureDrawn(stage: DisplayObject | null = null): void {
  pictures.drawnBefore = pictures.drawnAt;
  pictures.drawnAt = pictures.clock++;
  if (stage?.movedAt === UNDRAWN) {
    stage.movedAt = 0;
  }
}

/**
 * A script did what has Flash let go of its picture of each object changed
 * since it last drew, without drawing it: a BitmapData.draw, the quality
 * set to what it was, another scale mode or alignment.
 */
export function picturesFlushed(): void {
  pictures.flushedAt = ++pictures.clock;
}

/**
 * BitmapData.draw of `d`, which goes from the picture itself with all in
 * it: a change that test bounds do not stand for (test-bounds.ts).
 */
export function pictureTaken(d: DisplayObject): void {
  picturesFlushed();
  d.unpictured();
  d.pickChanged(false);
}

/** A script set the quality, `changed` or to what it was: for another, Flash lets go of every picture. */
export function qualitySet(changed: boolean): void {
  if (changed) {
    pictures.lostAt = ++pictures.clock;
  } else {
    picturesFlushed();
  }
}

/**
 * The `movedAt` of an AVM1 movie's stage never drawn, past any clock:
 * nothing on it is in a picture, nor is one made of what its first frame's
 * scripts test. AS3's, from the document's constructor on, make theirs.
 */
const UNDRAWN = 0x3fffffff;

/** The part of each player's stage that is drawn: its SWF's frame. */
const stageFrames = new WeakMap<DisplayObject, Rect>();

/** `stage` is a player's new one, which shows `frame`, for AVM1 alone where `avm1`. */
export function stageMade(stage: DisplayObject, frame: Rect, avm1: boolean): void {
  stageFrames.set(stage, frame);
  if (avm1) {
    stage.movedAt = UNDRAWN;
  } else {
    stage.unpictured();
  }
}

/** `stage` shows another `frame` now, its SWF another's in place of the first. */
export function stageFramed(stage: DisplayObject, frame: Rect): void {
  stageFrames.set(stage, frame);
}

/** The frame of the stage `d` is on; undefined off the list, and on a stage no player made. */
export function frameAround(d: DisplayObject): Rect | undefined {
  return stageFrames.get(topOf(d));
}

/** Whether `d` is on an AVM1 movie's stage that has yet to be drawn, where no test makes a picture. */
export function undrawn(d: DisplayObject): boolean {
  return topOf(d).movedAt === UNDRAWN;
}

function topOf(d: DisplayObject): DisplayObject {
  let top = d;
  while (top.parent !== null) {
    top = top.parent;
  }

  return top;
}

/**
 * Where a test found an object that is in no picture: Flash makes one of
 * it there, which later tests go by.
 */
export interface FirstTest {
  at: number;
  /** From the object's space to its stage's, whatever root the test's point was given in. */
  toStage: Matrix;
  /** What a Shape or MorphShape drew then. */
  shape: ShapeCharacter | null;
  /** Whether it had not changed since the stage was drawn: it stands until the stage is drawn with it changed. */
  lasting: boolean;
}

/** A script draws into `d`: its own drawing, and nothing else of it, is in no picture until it is drawn. */
export function redrawing(d: DisplayObject, drawing: Drawing): void {
  drawing.changedAt = pictures.clock;
  d.firstTest = null;
}

/** The clock as a test notes the picture made for it, which moves past it. */
export function pictureMade(): number {
  pictures.testedAt = pictures.clock++;
  return pictures.testedAt;
}

/** In the picture where it is. */
export const SAME = 0;
/** Where it was when the stage was last drawn, but not drawn then, hidden or of alpha 0: in no picture. */
export const HIDDEN = 1;
/** In the picture, but not where it is by now. */
export const MOVED = 2;
/** In no picture, and tested where it is: put on the list since, or moved and hidden, or taken out. */
export const NEW = 3;

/** Whether `d` itself was hidden as the stage was last drawn. Its alpha is taken as it is by now. */
function wasHidden(d: DisplayObject): boolean {
  const turned = d.turnedAt;
  const hidden = Math.abs(turned) > pictures.drawnAt ? turned > 0 : !d.visible;
  const color = d.colorTransform;
  return hidden || (color !== null && color.aMul === 0 && color.aAdd === 0);
}

/** Whether `d`, in `root` where there is one, is where the picture last drawn has it, or would but for being hidden. */
export function stoodStill(d: DisplayObject, root: DisplayObject | null): boolean {
  const { drawnAt, lostAt } = pictures;
  let within = root === null;
  for (let p: DisplayObject | null = d; p; p = p.parent) {
    if (p.movedAt > drawnAt) {
      return false;
    }

    within ||= p === root;
  }

  return within && lostAt <= drawnAt;
}

/** How `d` is to the picture last drawn, by all above it: SAME, HIDDEN, MOVED or NEW. */
export function sincePicture(d: DisplayObject): number {
  const { drawnAt, flushedAt, lostAt } = pictures;
  if (lostAt > drawnAt) {
    return NEW;
  }

  let moved = false;
  let hidden = false;
  for (let p: DisplayObject | null = d; p; p = p.parent) {
    if (p.movedAt > drawnAt) {
      if (p.drawnMatrix === null || p.movedAt < flushedAt) {
        return NEW;
      }

      moved = true;
    }

    hidden ||= wasHidden(p);
  }

  return moved ? (hidden ? NEW : MOVED) : hidden ? HIDDEN : SAME;
}

/** sincePicture of a child, its parent's being `parent`. */
export function childSincePicture(child: DisplayObject, parent: number): number {
  if (parent === NEW) {
    return NEW;
  }

  const { drawnAt, flushedAt } = pictures;
  const moved = child.movedAt > drawnAt;
  if (moved && (child.drawnMatrix === null || child.movedAt < flushedAt)) {
    return NEW;
  }

  if (parent === HIDDEN || wasHidden(child)) {
    return moved || parent === MOVED ? NEW : HIDDEN;
  }

  return moved ? MOVED : parent;
}

/**
 * Whether the picture a test made of `d`, in none of the stage's, still
 * stands. `shape` is what a Shape was last drawn as.
 */
export function stands(first: FirstTest, d: DisplayObject, shape: ShapeCharacter | null): boolean {
  const { drawnAt, flushedAt, lostAt } = pictures;
  if (first.at < lostAt) {
    return false;
  }

  if (first.at <= drawnAt) {
    // Had it moved, one of the draws since would have let it go.
    return (
      first.lasting &&
      first.shape === shape &&
      !flushed(d) &&
      samePlace(first.toStage, drawnToStage(d, null))
    );
  }

  if (first.at < flushedAt) {
    return false;
  }

  // Put on the list again since.
  for (let p: DisplayObject | null = d; p; p = p.parent) {
    if (p.drawnMatrix === null && p.movedAt > first.at) {
      return false;
    }
  }

  return true;
}

/** Whether `d` or anything above it had moved, or been hidden or shown, when a script last had changed pictures let go. */
function flushed(d: DisplayObject): boolean {
  const { drawnAt, flushedAt } = pictures;
  if (flushedAt <= drawnAt) {
    return false;
  }

  for (let p: DisplayObject | null = d; p; p = p.parent) {
    const turnedAt = Math.abs(p.turnedAt);
    if (
      (p.movedAt > drawnAt && p.movedAt < flushedAt) ||
      (turnedAt > drawnAt && turnedAt < flushedAt)
    ) {
      return true;
    }
  }

  return false;
}

function samePlace(m: Matrix, n: Matrix): boolean {
  return m.a === n.a && m.b === n.b && m.c === n.c && m.d === n.d && m.tx === n.tx && m.ty === n.ty;
}

/**
 * The matrix `d` was drawn with: its own for one that has not moved since,
 * or is in no picture. A 3D object is taken where it is.
 */
export function drawnMatrix(d: DisplayObject): Matrix {
  return (d.movedAt > pictures.drawnAt && !d.space && d.drawnMatrix) || d.matrix;
}

/** DisplayObject.placed, as it was drawn. */
export function drawnPlace(d: DisplayObject): Matrix {
  const matrix = d.movedAt > pictures.drawnAt && !d.space ? d.drawnMatrix : null;
  if (matrix === null) {
    return d.placed;
  }

  return d.scroll ? shifted(matrix, d.scroll) : matrix;
}

/** toStage (geometry.ts), as it was drawn. */
export function drawnToStage(d: DisplayObject, stage: DisplayObject | null): Matrix {
  if (d === stage) {
    return IDENTITY;
  }

  let m = drawnPlace(d);
  for (let p = d.parent; p && p !== stage; p = p.parent) {
    m = concat(m, drawnPlace(p));
  }

  return m;
}

/**
 * `d` is about to go straight from its parent into `to`: Flash's picture
 * has it where it was, so that it is noted as drawn there under `to`. One
 * taken off the list and put on it again is in no picture, nor here one
 * put into an object that is in none, where Flash's keeps its own.
 */
export function reparenting(d: DisplayObject, to: DisplayObject): void {
  const back =
    sincePicture(d) === NEW || sincePicture(to) === NEW || d.space || d.scroll
      ? null
      : invert(drawnToStage(to, null));
  if (back === null) {
    d.unpictured();
    return;
  }

  d.drawnMatrix = concat(drawnToStage(d, null), back);
  d.movedAt = pictures.clock;
}
