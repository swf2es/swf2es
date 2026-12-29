// A script's hit tests by shape, hitTestPoint(x, y, true), AVM1's hitTest
// and getObjectsUnderPoint: by the picture last drawn, as Flash has them
// (docs/architecture/rendering.md, "The picture a script tests"). Those by
// bounds are in box-hits.ts, the pointer's in pointer-hits.ts.
import { hidden3D, inHidden3D } from "./bounds.js";
import {
  BitmapObject,
  Clips,
  Container,
  type DisplayObject,
  ShapeObject,
  StaticTextObject,
  TextObject,
  VideoObject,
} from "./display.js";
import {
  apply,
  behindEye,
  concat,
  contains,
  halfEven,
  IDENTITY,
  invert,
  isProjective,
  overlaps,
  type Rect,
  toStage,
  transformRect,
} from "./geometry.js";
import { clippedAbove, clippedFrom, inMask, outsideLayers } from "./mask-hits.js";
import { ownBounds, shapeBounds } from "./own-bounds.js";
import { inField, ownAt } from "./own-hits.js";
import {
  childSincePicture,
  drawnPlace,
  drawnToStage,
  frameAround,
  HIDDEN,
  MOVED,
  NEW,
  pictureMade,
  pictures,
  sincePicture,
  stands,
  stoodStill,
  undrawn,
} from "./picture.js";
import { drawnAt } from "./pointer-hits.js";
import { ask, asked, locally, NOWHERE, probeAt, STILL, standing, underRoot } from "./probe.js";
import { reportedBounds, shownBounds } from "./reported-bounds.js";
import { misses, testChecks } from "./test-bounds.js";
import { TextLineObject } from "./textline.js";
import { isIdentity } from "./twips.js";

/**
 * Whether the point (x, y) is within `d`'s own bounds, or, for `shape`, on
 * what it or its children draw; a script's test by bounds is hitsBox. The
 * point is in the main root's space, as Flash
 * has it (the corpus's `displayobject_hittestpoint_root`): moving the root
 * moves nothing under the point, moving a loaded SWF's root does. The
 * shape test asks for a root above `d`, the bounds test does not, and
 * goes by the picture last drawn (Asked). `quality` is the stage's.
 * `pointer`, for the pointer's own pick (Probe), whose place is a pixel's
 * already, or finer on a stage shown larger, and which finds things where
 * they are: on what `d` shows, or, for a button's hit test state or a
 * hitArea ("area"), on all it holds, hidden or not. A hitArea is within
 * its own mask and the scrolls above it, but not the masks there: those
 * over its owner count, which the caller asks (Flash Player 32).
 */
export function hitsPoint(
  d: DisplayObject,
  x: number,
  y: number,
  shape: boolean,
  root: DisplayObject | null,
  quality = "HIGH",
  pointer: "shown" | "all" | "area" | null = null,
): boolean {
  const up = toStage(d, root);
  if (isProjective(up) && inHidden3D(d)) {
    return false;
  }

  // In 3D, the bounds are the box around what is drawn on the stage, as Flash tests them.
  if (!shape && isProjective(up)) {
    const r = reportedBounds(d, true);
    return r !== null && !behindEye(r, up) && contains(transformRect(r, up), x, y);
  }

  const toLocal = invert(up);
  if (!toLocal) {
    return false;
  }

  if (!shape) {
    const [lx, ly] = apply(toLocal, x, y);
    const r = shownBounds(d);
    return r !== null && contains(r, lx, ly);
  }

  // A mask is not drawn, and adl hits nothing of it, a script's or a timeline's, nor of what
  // is in it. Nor the stage's shape test, though the stage is a root for what a script puts
  // on it: the one root with no parent.
  // A text field that is one is a hitArea all the same (Flash Player 32).
  const field = pointer !== null && pointer !== "shown" && d instanceof TextObject;
  const stands = standing((field && d.parent) || d, root);
  if (stands === NOWHERE || (d.parent === null && d.loaderInfo !== null)) {
    return false;
  }

  if (pointer) {
    const probe = probeAt(x, y, root, quality);
    const [lx, ly] = apply(toLocal, probe.x, probe.y);
    const children = pointer === "shown" ? "shown" : "all";
    return drawnAt(d, lx, ly, probe, children) && !clippedAbove(d, probe, pointer !== "area");
  }

  ask(halfEven(x), halfEven(y), root, quality);
  const [nx, ny] = apply(toLocal, asked.now.x, asked.now.y);
  return answer(d, nx, ny, stands === STILL, true);
}

/**
 * `v`, of a point a script tests, cut to whole twips toward 0 as Flash cuts
 * it before anything else: 100.54 is 100.5, and so a pixel's half (the
 * `hit-halves` cases).
 */
export function cutToTwips(v: number): number {
  return Math.trunc(v * 20) / 20;
}

/**
 * Whether `d` itself draws at the pixel (x, y) of the stage, without asking
 * its children, for `container`'s getObjectsUnderPoint: by the picture last
 * drawn, as a script's shape test goes (Asked), and clipped by nothing above
 * `container`. Flash takes the point for one of the space `container` is in,
 * too: where that is not the stage's own, what the picture has at the point
 * is found only within its box there, and what it finds in no picture is
 * looked for there alone (the `hit-under` case). So is what is off the
 * stage, by Flash Player 32, where AIR finds none of it.
 */
export function drawsAt(
  d: DisplayObject,
  x: number,
  y: number,
  container: DisplayObject,
  stage: DisplayObject,
  quality: string,
): boolean {
  if (d.maskOf) {
    return false;
  }

  const toLocal = invert(toStage(d, stage));
  if (toLocal === null) {
    return false;
  }

  ask(x, y, stage, quality);
  asked.top = container;
  const { now } = asked;
  const space = container.parent;
  const shared = space === null || space === stage || isIdentity(toStage(space, stage));
  let hit: boolean;
  if (!underRoot(d) || (!shared && !pictured(d))) {
    hit = drawsIn(space, d);
  } else {
    const [nx, ny] = apply(toLocal, now.x, now.y);
    hit = (shared || inBox(d)) && answer(d, nx, ny, stoodStill(d, stage), false);
  }

  asked.top = null;
  now.root = null;
  asked.drawn.root = null;
  return hit;
}

/** Whether `d` itself draws at the point asked of, taken for one of `space`; what clips it does so on the stage. */
function drawsIn(space: DisplayObject | null, d: DisplayObject): boolean {
  const probe = { ...asked.now, root: space };
  const at = locally(d, probe);
  return (
    at !== null &&
    (d instanceof TextObject ? inBox(d) : ownAt(d, at[0], at[1], probe)) &&
    !clippedFrom(d, asked.now)
  );
}

/**
 * Whether Flash finds `d` by a picture, for getObjectsUnderPoint, the last
 * drawn or one a test made of it since: not a field nor a line of text, nor
 * a Bitmap it copies to the stage pixel by pixel.
 */
function pictured(d: DisplayObject): boolean {
  if (d instanceof TextObject || (d instanceof TextLineObject && d.drawing === null)) {
    return false;
  }

  const since = sincePicture(d);
  if (
    since === NEW ||
    since === HIDDEN ||
    (d.drawing !== null && d.drawing.changedAt > pictures.drawnAt)
  ) {
    const shape = d.drawing === null && d instanceof ShapeObject ? d.tested(true) : null;
    return d.firstTest !== null && stands(d.firstTest, d, shape);
  }

  return !(d instanceof BitmapObject && copied(d));
}

/** Whether nothing above a Bitmap, nor itself, has Flash draw it as a fill: a scale or a turn, an effect, a mask, a scroll. */
function copied(d: DisplayObject): boolean {
  for (let o: DisplayObject | null = d; o; o = o.parent) {
    const { colorTransform } = o;
    if (
      o.mask !== null ||
      o.scroll !== null ||
      o.filters.length > 0 ||
      o.blendMode !== "normal" ||
      (colorTransform !== null && (colorTransform.aMul !== 1 || colorTransform.aAdd !== 0))
    ) {
      return false;
    }
  }

  const { a, b, c, d: down } = toStage(d, null);
  return a === 1 && b === 0 && c === 0 && down === 1;
}

/**
 * The test asked of `d`, and with `children` of what is in it, the probe at
 * (nx, ny) in its space where it is by now. `still` is stoodStill's. With
 * `children` it is a hit test, which masks above `d` do not clip, though
 * scrolls do; they do clip getObjectsUnderPoint's, without (Flash Player
 * 32).
 */
function answer(
  d: DisplayObject,
  nx: number,
  ny: number,
  still: boolean,
  children: boolean,
): boolean {
  const { now } = asked;
  const alone = !children || !(d instanceof Container) || d.children.length === 0;
  let hit: boolean;
  if (still && alone && d.mask === null && d.scroll === null && ownUnchanged(d)) {
    // The most asked of all, one thing where it was drawn, comes to the one question.
    hit = ownAt(d, nx, ny, now);
    if (hit) {
      pictureUnshown(d, sincePicture(d));
      hit = !clippedAbove(d, now, !children);
    }
  } else {
    // A drawing moved is hit in its box alone, which is asked before where it was.
    hit = (still || !alone || d.drawing === null || inBox(d)) && meets(d, nx, ny, still, children);
  }

  // Nothing of a player is held on to once it is answered.
  asked.now.root = null;
  asked.drawn.root = null;
  return hit;
}

function meets(
  d: DisplayObject,
  nx: number,
  ny: number,
  still: boolean,
  children: boolean,
): boolean {
  const { now, drawn } = asked;
  const { root } = now;
  // The point is the root's where it is by now, and meets there what was there.
  if (!still && root !== null && sincePicture(root) === MOVED) {
    const back = invert(drawnToStage(root, null));
    if (back !== null) {
      [drawn.x, drawn.y] = apply(concat(toStage(root, null), back), now.x, now.y);
    }
  }

  let since = sincePicture(d);
  let x = nx;
  let y = ny;
  if (since === MOVED) {
    const place = locally(d, drawn);
    if (place === null) {
      // Drawn as nothing, at a scale of 0.
      since = NEW;
    } else {
      [x, y] = place;
    }
  }

  return (
    askedAt(d, x, y, nx, ny, since, children) &&
    !clippedAbove(d, since === NEW ? now : drawn, !children)
  );
}

/**
 * Whether a script's test meets `d` or, with `children`, what is in it,
 * within the scrolls and the masks that clip them. The probe is at (x, y)
 * in `d`'s space as it was drawn, at (nx, ny) as it is by now, and `since`
 * is what became of `d` in between (picture.ts), (x, y) being (nx, ny) but
 * for one MOVED. What its test bounds have the point miss is passed over
 * (test-bounds.ts).
 */
function askedAt(
  d: DisplayObject,
  x: number,
  y: number,
  nx: number,
  ny: number,
  since: number,
  children: boolean,
): boolean {
  const probe = since === NEW ? asked.now : asked.drawn;
  // Flash finds a text field where it is, as it does a Bitmap.
  if (d instanceof TextObject) {
    return inField(d, asked.now) && (!d.mask || inMask(d.mask, probe));
  }

  const scroll = d.scroll;
  if (scroll && !(x >= scroll.xMin && x < scroll.xMax && y >= scroll.yMin && y < scroll.yMax)) {
    return false;
  }

  if (children && d instanceof Container && !inFull && misses(d, since, x, y, nx, ny)) {
    if (testChecks.on) {
      checkMissed(d, x, y, nx, ny, since);
    }

    return false;
  }

  if (d.mask && !d.mask.encloses(d) && !inMask(d.mask, probe)) {
    return false;
  }

  if (ownAskedAt(d, x, y, nx, ny, since)) {
    return true;
  }

  if (!children || !(d instanceof Container)) {
    return false;
  }

  // Masks and clip layers as drawnAt has them.
  let clips: Clips | null = null;
  for (const child of d.children) {
    if (child.clipDepth > 0) {
      clips ??= new Clips();
    }

    const n = clips ? clips.enter(child) : 0;
    if (child.clipDepth !== 0 || child.maskOf !== null) {
      continue;
    }

    const toChild = invert(child.placed);
    if (!toChild || (child.space && hidden3D(child))) {
      continue;
    }

    let from = childSincePicture(child, since);
    const now = apply(toChild, nx, ny);
    let drawn = now;
    if (from === MOVED) {
      const back = child.movedAt > pictures.drawnAt ? invert(drawnPlace(child)) : toChild;
      if (back === null) {
        from = NEW;
      } else {
        drawn = apply(back, x, y);
      }
    }

    if (
      !(clips && outsideLayers(clips, n, probe)) &&
      askedAt(child, drawn[0], drawn[1], now[0], now[1], from, true)
    ) {
      return true;
    }
  }

  return false;
}

/** Whether askedAt goes through all, passing over nothing. */
let inFull = false;

/** Throws where a test in full finds something in `d`, passed over, or makes a picture of it (testChecks). */
function checkMissed(
  d: DisplayObject,
  x: number,
  y: number,
  nx: number,
  ny: number,
  since: number,
): void {
  const { clock } = pictures;
  inFull = true;
  try {
    if (askedAt(d, x, y, nx, ny, since, true) || pictures.clock !== clock) {
      throw new Error(`a shape test at (${x}, ${y}) passed over what is there in ${d.name}`);
    }
  } finally {
    inFull = false;
  }
}

/** askedAt of what `d` itself draws. */
function ownAskedAt(
  d: DisplayObject,
  x: number,
  y: number,
  nx: number,
  ny: number,
  since: number,
): boolean {
  const { drawing } = d;
  const { drawn, now } = asked;
  // Flash finds a Bitmap, a Video and a TextLine where they are.
  if (
    d instanceof BitmapObject ||
    d instanceof VideoObject ||
    (drawing === null && d instanceof TextLineObject)
  ) {
    return ownAt(d, nx, ny, now);
  }

  const shape = drawing === null && d instanceof ShapeObject ? d : null;
  if (drawing === null && shape === null && !(d instanceof StaticTextObject)) {
    return false;
  }

  // A drawing changed since is in no picture; a shape given another, or another ratio, is, as it was.
  const { drawnAt, flushedAt } = pictures;
  let state = since;
  if (drawing !== null && drawing.changedAt > drawnAt) {
    state = NEW;
  } else if (shape !== null && shape.reshapedAt > drawnAt) {
    state = since === HIDDEN || shape.reshapedAt < flushedAt ? NEW : Math.max(since, MOVED);
  }

  if (state !== MOVED && state !== NEW) {
    const hit = ownAt(d, x, y, drawn);
    if (hit) {
      pictureUnshown(d, state);
    }

    return hit;
  }

  const r = drawnBounds(d, false);
  const boxed = r !== null && contains(r, nx, ny);
  const first = d.firstTest;
  if (state === MOVED) {
    if (ownAt(d, x, y, drawn)) {
      return inBox(d);
    }

    // Drawn off the stage, or scrolled out, it was in no picture: asked last, of few.
    if (!(boxed || first !== null) || wasShown(d)) {
      return false;
    }
  }

  if (first !== null && stands(first, d, shape ? shape.tested(true) : null)) {
    const back = invert(first.toStage);
    if (back === null) {
      return false;
    }

    const { x: px, y: py, root } = now;
    const [sx, sy] = root === null ? [px, py] : apply(toStage(root, null), px, py);
    return ownAt(d, ...apply(back, sx, sy), now, first.shape) && inBox(d);
  }

  if (!boxed) {
    return false;
  }

  if (!undrawn(d) && inBox(d)) {
    const made = shape ? shape.tested(false) : null;
    d.firstTest = {
      at: pictureMade(),
      toStage: toStage(d, null),
      shape: made,
      lasting: false,
    };
  }

  return ownAt(d, nx, ny, now);
}

/** Whether what `d` itself draws is what was last drawn; never of a text field, which is met by its box. */
function ownUnchanged(d: DisplayObject): boolean {
  if (d.drawing !== null) {
    return d.drawing.changedAt <= pictures.drawnAt;
  }

  return d instanceof ShapeObject ? d.reshapedAt <= pictures.drawnAt : !(d instanceof TextObject);
}

/** `d` is hit where it was last drawn, but in no picture there, hidden or out of sight: Flash makes one of it. */
function pictureUnshown(d: DisplayObject, since: number): void {
  if (since === HIDDEN || (offStage(d) && !wasShown(d))) {
    const shape = d.drawing === null && d instanceof ShapeObject ? d.tested(false) : null;
    d.firstTest = {
      at: pictureMade(),
      toStage: toStage(d, null),
      shape,
      lasting: true,
    };
  }
}

/** The bounds of what `d` itself draws, its lines included: as last drawn where `drawn`, else as it is by now. */
function drawnBounds(d: DisplayObject, drawn: boolean): Rect | null {
  return d.drawing === null && d instanceof ShapeObject
    ? shapeBounds(d.tested(drawn), true)
    : ownBounds(d, true);
}

/**
 * Whether the pixel asked of is in the box around what `d` itself draws,
 * where it is by now, to the sample: in the root's space, or, for
 * getObjectsUnderPoint, in the one its container is in.
 */
function inBox(d: DisplayObject): boolean {
  const r = drawnBounds(d, false);
  if (r === null) {
    return false;
  }

  const { samples, top, now } = asked;
  const box = transformRect(r, toStage(d, top === null ? now.root : top.parent));
  const x = asked.x * samples;
  const y = asked.y * samples;
  return (
    x >= halfEven(box.xMin * samples) &&
    x <= halfEven(box.xMax * samples) &&
    y >= halfEven(box.yMin * samples) &&
    y <= halfEven(box.yMax * samples)
  );
}

/** Whether the pixel asked of is outside the frame of `d`'s stage. */
function offStage(d: DisplayObject): boolean {
  const frame = frameAround(d);
  return frame !== undefined && !contains(frame, asked.x, asked.y);
}

/**
 * Whether any of what `d` itself draws was shown as the stage was last
 * drawn: its box, to the sample, within the scrolls above it and the
 * stage's frame, their edges included. A mask counts for nothing here, and
 * a stage a host shows more of than its frame is not told.
 */
function wasShown(d: DisplayObject): boolean {
  const { samples } = asked;
  let r = drawnBounds(d, true);
  if (r === null) {
    return false;
  }

  let p = d;
  for (let m = IDENTITY; ; p = p.parent) {
    if (p.scroll && !overlaps(transformRect(r, m), p.scroll)) {
      return false;
    }

    m = concat(m, drawnPlace(p));
    if (p.parent === null) {
      r = transformRect(r, m);
      break;
    }
  }

  const frame = frameAround(p);
  return (
    frame === undefined ||
    (halfEven(r.xMax * samples) >= frame.xMin * samples &&
      halfEven(r.xMin * samples) <= frame.xMax * samples &&
      halfEven(r.yMax * samples) >= frame.yMin * samples &&
      halfEven(r.yMin * samples) <= frame.yMax * samples)
  );
}
