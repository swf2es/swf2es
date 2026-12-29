// The pointer's hit tests of what is drawn, which find things where they are,
// for the picks of input/hit-test.ts, input/drag.ts and avm1/pointer.ts.
// A script's, by the picture last drawn, are in shape-hits.ts.
import { hidden3D, inHidden3D } from "./bounds.js";
import { Clips, Container, type DisplayObject, TextObject } from "./display.js";
import { apply, invert, isProjective, toStage } from "./geometry.js";
import { clippedAbove, clippedByLayers, inMask, outsideLayers } from "./mask-hits.js";
import { inField, ownAt } from "./own-hits.js";
import { NOWHERE, type Probe, probeAt, standing, underRoot } from "./probe.js";

/**
 * Whether the pointer, at (x, y) of `root`'s space, is on what `d` or its
 * children draw, where they are. Its place is a pixel's already, or finer on
 * a stage shown larger. It is asked of what `d` shows, or, for a button's
 * hit test state or a hitArea ("area"), of all it holds, hidden or not. A
 * hitArea is within its own mask and the scrolls above it, but not the
 * masks there: those over its owner count, which the caller asks (Flash
 * Player 32).
 */
export function pointerHits(
  d: DisplayObject,
  x: number,
  y: number,
  root: DisplayObject | null,
  quality: string,
  what: "shown" | "all" | "area",
): boolean {
  const up = toStage(d, root);
  const toLocal = isProjective(up) && inHidden3D(d) ? null : invert(up);
  if (!toLocal) {
    return false;
  }

  // Nothing of a mask nor of a root on no list is hit, as in a script's test (hitsPoint), but a
  // text field that is a mask is a hitArea all the same (Flash Player 32).
  const field = what !== "shown" && d instanceof TextObject;
  if (
    standing((field && d.parent) || d, root) === NOWHERE ||
    (d.parent === null && d.loaderInfo !== null)
  ) {
    return false;
  }

  const probe = probeAt(x, y, root, quality);
  const [lx, ly] = apply(toLocal, probe.x, probe.y);
  const children = what === "shown" ? "shown" : "all";
  return drawnAt(d, lx, ly, probe, children) && !clippedAbove(d, probe, what !== "area");
}

/**
 * What this object itself draws under the pointer, without asking its
 * children. The timeline's masks above it clip it too, as Flash picks (the
 * corpus's `mouse_pick_masking`): a list scrolled under a mask layer takes
 * no click where it is hidden.
 */
export function hitsOwnPoint(
  d: DisplayObject,
  x: number,
  y: number,
  root: DisplayObject,
  quality: string,
): boolean {
  if (!underRoot(d) || d.maskOf) {
    return false;
  }

  const toLocal = invert(toStage(d, root));
  if (!toLocal) {
    return false;
  }

  const probe = probeAt(x, y, root, quality);
  const [lx, ly] = apply(toLocal, probe.x, probe.y);
  return hitsOwnLocal(d, lx, ly, probe);
}

/**
 * hitsOwnPoint with the probe already in `d`'s own space, at (`lx`, `ly`):
 * the pointer's pick carries it down the list, making no matrix per object.
 */
export function hitsOwnLocal(d: DisplayObject, lx: number, ly: number, probe: Probe): boolean {
  if (!underRoot(d) || d.maskOf) {
    return false;
  }

  const hit =
    d instanceof TextObject
      ? inField(d, probe) && (!d.mask || inMask(d.mask, probe))
      : drawnAt(d, lx, ly, probe, null);

  // What clips it is asked only of a hit: a pick tests every object under its
  // containers, and finding the mask layers over one walks its siblings.
  return hit && !clippedAbove(d, probe) && !clippedByLayers(d, probe);
}

/**
 * Whether (x, y), in `d`'s space, is on a fill or a line of `d` or of a
 * child, or in the box of a text field, within the scroll and the masks
 * that clip it: of the children shown, of all of them, or of none.
 */
function drawnAt(
  d: DisplayObject,
  x: number,
  y: number,
  probe: Probe,
  children: "shown" | "all" | null,
): boolean {
  const scroll = d.scroll;
  if (scroll && !(x >= scroll.xMin && x < scroll.xMax && y >= scroll.yMin && y < scroll.yMax)) {
    return false;
  }

  if (d.mask && !d.mask.encloses(d) && !inMask(d.mask, probe)) {
    return false;
  }

  if (d instanceof TextObject ? inField(d, probe) : ownAt(d, x, y, probe)) {
    return true;
  }

  if (children !== null && d instanceof Container) {
    // Masks are not drawn; a timeline's clip no hit test, as Flash's do not. What a clip
    // layer clips is hit only where the layer covers the probe: a clip that plays its mask
    // to an empty frame hides a part from a shape test too (adl, avm1-hit-test-under-mask).
    let clips: Clips | null = null;
    for (const child of d.children) {
      if (child.clipDepth > 0) {
        clips ??= new Clips();
      }

      const n = clips ? clips.enter(child) : 0;
      if (
        child.clipDepth !== 0 ||
        child.maskOf !== null ||
        (children === "shown" && !child.visible)
      ) {
        continue;
      }

      const toChild = invert(child.placed);
      if (
        toChild &&
        !(child.space && hidden3D(child)) &&
        !(clips && outsideLayers(clips, n, probe)) &&
        drawnAt(child, ...apply(toChild, x, y), probe, children)
      ) {
        return true;
      }
    }
  }

  return false;
}
