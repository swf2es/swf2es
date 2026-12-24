// Where a script's shape test may find anything in a container, kept so
// that hitTestPoint passes over the children far from its point rather than
// asking everything in them (bounds.ts, askedAt). Apart from the bounds
// scripts are told and those the pointer's pick keeps (input/hit-test.ts):
// a shape is taken by its paths, as the test has it, not by the bounds its
// SWF recorded.
import { textExtent } from "../text/static.js";
import {
  Container,
  type DisplayObject,
  ShapeObject,
  StaticTextObject,
  TextObject,
} from "./display.js";
import type { Rect } from "./geometry.js";
import { ownBounds, shapeBounds } from "./own-bounds.js";
import { HIDDEN, MOVED, pictures, SAME } from "./picture.js";
import { extentOf, TagShape } from "./tag-shapes.js";
import type { ShapeCharacter } from "./timeline.js";

/** Whether each test that passes over a container is asked in full too (Scripting.checkPicks). */
export const testChecks = { on: false };

/**
 * Whether a test finds nothing in `d` by its bounds, nor notes anything of
 * it: the point is at (x, y) in its space as it was drawn, at (nx, ny) as
 * it is by now, and `since` is what became of it in between (picture.ts).
 *
 * Only of one in which nothing changed since the stage was drawn, whose
 * bounds then hold what the picture has and what is there now alike. Under
 * something that moved, a test may also meet what an earlier one found,
 * where that did (DisplayObject.firstTest): then nothing is passed over
 * once a test has found anything since the stage was drawn.
 */
export function misses(
  d: Container,
  since: number,
  x: number,
  y: number,
  nx: number,
  ny: number,
): boolean {
  const stood = since === SAME || since === HIDDEN;
  if (!stood && (since !== MOVED || pictures.testedAt > pictures.drawnAt)) {
    return false;
  }

  if (d.pickChangedAt >= d.testBoundsAt) {
    // Bounds that stand were measured once two pictures had it as it was, so that nothing in it
    // changed since the last. What changes on most frames costs less gone through than measured.
    if (d.pickChangedAt > pictures.drawnBefore) {
      return false;
    }

    testBounds(d);
  }

  const r = d.testBounds;
  return r === null || (outside(r, x, y) && (stood || outside(r, nx, ny)));
}

/**
 * Whether (x, y) is more than a pixel, for rounding, out of `r`. A NaN, of a
 * 3D object or an odd matrix, rules nothing out.
 */
function outside(r: Rect, x: number, y: number): boolean {
  return x < r.xMin - 1 || x > r.xMax + 1 || y < r.yMin - 1 || y > r.yMax + 1;
}

/** Bounds no point is outside of. */
const UNKNOWN: Rect = { xMin: Number.NaN, yMin: Number.NaN, xMax: Number.NaN, yMax: Number.NaN };

/** A container's test bounds in its own space, worked out where something changed in it: null for nothing to find. */
function testBounds(d: Container): Rect | null {
  if (d.pickChangedAt < d.testBoundsAt) {
    return d.testBounds;
  }

  const box = new Box();
  box.own(d);
  for (const child of d.children) {
    // Masks are not met, nor a text field but by itself.
    if (child.clipDepth !== 0 || child.maskOf !== null || child instanceof TextObject) {
      continue;
    }

    // Its plane moves with what is above it, which marks nothing here changed.
    if (child.space !== null) {
      box.add(UNKNOWN);
      continue;
    }

    const { scroll } = child;
    if (scroll) {
      box.through(child, scroll);
    } else if (child instanceof Container) {
      box.through(child, testBounds(child));
    } else {
      const own = new Box();
      own.own(child);
      box.through(child, own.rect());
    }
  }

  d.testBounds = box.rect();
  d.testBoundsAt = pictures.clock;
  return d.testBounds;
}

/** An extent that grows. */
class Box {
  private xMin = Number.POSITIVE_INFINITY;
  private yMin = Number.POSITIVE_INFINITY;
  private xMax = Number.NEGATIVE_INFINITY;
  private yMax = Number.NEGATIVE_INFINITY;

  /** What it holds, null for nothing. A NaN is not nothing. */
  rect(): Rect | null {
    const { xMin, yMin, xMax, yMax } = this;
    return xMin > xMax || yMin > yMax ? null : { xMin, yMin, xMax, yMax };
  }

  add(r: Rect | null): void {
    if (r) {
      this.point(r.xMin, r.yMin);
      this.point(r.xMax, r.yMax);
    }
  }

  /** `r`, in `d`'s space, taken into its parent's. */
  through(d: DisplayObject, r: Rect | null): void {
    if (!r) {
      return;
    }

    const m = d.placed;
    for (let i = 0; i < 4; i++) {
      const x = i & 1 ? r.xMax : r.xMin;
      const y = i & 2 ? r.yMax : r.yMin;
      this.point(m.a * x + m.c * y + m.tx, m.b * x + m.d * y + m.ty);
    }
  }

  /**
   * What `d` itself draws, as a test has it (bounds.ts, ownAt), and the
   * bounds of it, in which one makes a picture of what is in none, and in
   * which a 9-slice of it lies.
   */
  own(d: DisplayObject): void {
    const { drawing } = d;
    // Asked first: it makes a MorphShape the blend that its bounds are then of.
    const shape = drawing === null && d instanceof ShapeObject ? d.tested(false) : null;
    this.add(ownBounds(d, true));
    if (shape !== null) {
      this.add(shapeBounds(shape, true));
      this.layers(shape);
    } else if (drawing !== null) {
      this.layers(drawing);
    }

    if (d instanceof StaticTextObject) {
      this.add(textExtent(d.definition, d.glyphs.glyphs));
    }
  }

  private layers(drawn: Pick<ShapeCharacter, "layers">): void {
    const [xMin, yMin, xMax, yMax, half] =
      drawn instanceof TagShape ? drawn.reach() : extentOf(drawn.layers);
    if (!(xMin > xMax)) {
      this.add({ xMin: xMin - half, yMin: yMin - half, xMax: xMax + half, yMax: yMax + half });
    }

    for (const { meshes } of drawn.layers) {
      for (const { positions } of meshes ?? []) {
        for (let i = 0; i < positions.length; i += 2) {
          this.point(positions[i], positions[i + 1]);
        }
      }
    }
  }

  private point(x: number, y: number): void {
    this.xMin = Math.min(this.xMin, x);
    this.yMin = Math.min(this.yMin, y);
    this.xMax = Math.max(this.xMax, x);
    this.yMax = Math.max(this.yMax, y);
  }
}
