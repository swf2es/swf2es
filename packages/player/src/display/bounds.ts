// The bounds of what a display object and all in it draw, for the renderer
// and the player (docs/architecture/rendering.md, "Bounds and hit tests"): a
// SWF shape's recorded rectangles, a drawing's true extent, a container's
// children's through their matrices. Scripts are told others
// (reported-bounds.ts).
import { Container, type DisplayObject, TextObject } from "./display.js";
import { behindEye, boxThrough, type Rect, sizeOf, transformRect, union } from "./geometry.js";
import { ownBounds } from "./own-bounds.js";

/**
 * `d`'s bounds in its own space, its children's included: null for an
 * object with nothing in it. A scrolled object's are its scroll's size at
 * (0, 0), whatever it draws, as Flash reports them; masks clip none.
 * `drawn` takes a 3D object in another as drawn, not as reported
 * (placedRect), for the bitmap the other is drawn into. These are the
 * bounds of what is drawn; reportedBounds gives scripts theirs.
 */
export function bounds(d: DisplayObject, lines: boolean, drawn = false): Rect | null {
  return measure(d, lines, drawn, false);
}

/** Extents for an offscreen render, including glyphs painted below a short embedded field. */
export function paintBounds(d: DisplayObject, lines: boolean, drawn = false): Rect | null {
  return measure(d, lines, drawn, true);
}

function measure(d: DisplayObject, lines: boolean, drawn: boolean, paint: boolean): Rect | null {
  if (d.scroll) {
    return sizeOf(d.scroll);
  }

  let r = ownBounds(d, lines);
  if (paint && r && d instanceof TextObject && d.embedFonts && d.model.text) {
    r.yMax = Math.max(r.yMax, d.top + d.textClipBottom(d.scrollV - 1));
  }

  if (d instanceof Container) {
    for (const child of d.children) {
      const b = measure(child, lines, drawn, paint);
      // A 3D child with a corner behind the eye is not drawn, and counts for nothing.
      if (b && !(child.space && behindEye(b, child.placed))) {
        // A scrolled child's rectangle lies where the child does, not where its scroll shifts
        // what it draws to (`placed`): Flash's bounds of the parent hold it there, and it is
        // drawn there.
        const flat = child.scroll && !child.space;
        r = union(r, flat ? transformRect(b, child.matrix) : placedRect(child, b, drawn));
      }
    }
  }

  return r;
}

/**
 * `r`, in the space of `d`, through `d`'s matrix into its parent's space.
 * A 3D object's is the box around what its plane draws in its projector's
 * space, out to whole pixels, taken back to its parent's as a box, as Flash
 * measures it: so under a rotated 2D parent its box there is the box of a
 * box, larger than what is drawn (the `three-d-bounds` case). In a 3D
 * parent, it is its box through its matrix3D's x and y rows, without
 * perspective, as its width is in adl; or, `drawn`, its plane's there,
 * which the parent's bitmap must hold.
 */
export function placedRect(d: DisplayObject, r: Rect, drawn = false): Rect {
  if (!d.space) {
    return transformRect(r, d.placed);
  }

  if (d.parent?.space) {
    return transformRect(r, drawn ? d.placed : d.flatPlaced);
  }

  const { own, back } = d.planes();
  const box = transformRect(r, own);
  return back ? boxThrough(box, back) : box;
}

/** Whether `d` or a 3D object above it has a corner behind the eye, so that none of `d` is drawn. */
export function inHidden3D(d: DisplayObject): boolean {
  for (let p: DisplayObject | null = d; p; p = p.parent) {
    if (p.space && hidden3D(p)) {
      return true;
    }
  }

  return false;
}

/** Whether a 3D object has a corner behind the eye, which Flash draws none of, and hits none of. */
export function hidden3D(d: DisplayObject): boolean {
  const r = bounds(d, true);
  return r !== null && behindEye(r, d.placed);
}
