// What clips a hit test: whether a mask, a scroll or a timeline's mask layer
// on an object or above it leaves the probe out. A mask is hit by a sum of
// its own, of how often the edges of all in it run around the probe
// (mask-shapes.ts).
import type { Matrix } from "@swf2es/format";
import { glyphTurns } from "../text/static.js";
import { hidden3D } from "./bounds.js";
import {
  BitmapObject,
  Clips,
  Container,
  type DisplayObject,
  StaticTextObject,
  VideoObject,
} from "./display.js";
import { apply, invert } from "./geometry.js";
import { ownAt, testedShape, turnedOver } from "./own-hits.js";
import { meshTurns, onStroke, turnsOf } from "./path-hits.js";
import { drawnPlace } from "./picture.js";
import { intoPicture, locally, type Probe, probeFor, toProbed } from "./probe.js";
import { facing } from "./shapes.js";
import { TagShape } from "./tag-shapes.js";

/**
 * Whether a mask or a scroll on `d` or above it, or for the pointer's own
 * pick (`clips`) a timeline's mask layer over it, leaves the probe out:
 * what clips a button clips its hit test state, tested as its child, which
 * a state that holds the button does not meet on its own way up.
 */
export function clippedAt(d: DisplayObject, probe: Probe, clips = false): boolean {
  return clippedFrom(d, probe) || (clips && clippedByLayers(d, probe));
}

/** Whether a mask, with `masks`, or a scroll above `d` leaves the probe out. */
export function clippedAbove(d: DisplayObject, probe: Probe, masks = true): boolean {
  return clippedFrom(d.parent, probe, masks);
}

/** Whether a mask, with `masks`, or a scroll on `first` or above it leaves the probe out. */
export function clippedFrom(first: DisplayObject | null, probe: Probe, masks = true): boolean {
  for (let p = first; p; p = p.parent) {
    if (masks && maskedOut(p, probe)) {
      return true;
    }

    const at = p.scroll && locally(p, probe);
    if (at && scrolledOut(p, at[0], at[1])) {
      return true;
    }

    if (p === probe.asked?.top) {
      break;
    }
  }

  return false;
}

/** Whether `d`'s own scroll leaves out (x, y), in its space: a pixel at its right or bottom edge is out. */
export function scrolledOut(d: DisplayObject, x: number, y: number): boolean {
  const { scroll } = d;
  return (
    scroll !== null && !(x >= scroll.xMin && x < scroll.xMax && y >= scroll.yMin && y < scroll.yMax)
  );
}

/** Whether `d`'s own mask leaves the probe out; one that `d` is in clips nothing of it. */
export function maskedOut(d: DisplayObject, probe: Probe): boolean {
  return d.mask !== null && !d.mask.encloses(d) && !inMask(d.mask, probe);
}

/** Whether any of the first `n` clip layers open leaves the probe out. */
export function outsideLayers(clips: Clips, n: number, probe: Probe): boolean {
  for (let i = 0; i < n; i++) {
    if (!inMask(clips.masks[i], probe)) {
      return true;
    }
  }

  return false;
}

/** Whether a timeline's mask over `d` or over a container above it leaves the probe out. */
export function clippedByLayers(d: DisplayObject, probe: Probe): boolean {
  for (let o = d; o.parent; o = o.parent) {
    const clips = new Clips();
    for (const child of o.parent.children) {
      const n = clips.enter(child);
      if (child !== o) {
        continue;
      }

      if (outsideLayers(clips, n, probe)) {
        return true;
      }

      break;
    }
  }

  return false;
}

/**
 * Whether the probe is in what `mask` covers, where it is, as Flash finds
 * it: by how often the edges of all in the mask run around it, summed. A 3D
 * mask covers all.
 */
export function inMask(mask: DisplayObject, probe: Probe): boolean {
  // A 3D mask clips nothing, as Flash draws it.
  if (mask.space) {
    return true;
  }

  // A script's, the mask as it was drawn too, whatever is in its box by now.
  const from = probeFor(mask, probe);
  const m = toProbed(mask, from);
  const toLocal = invert(m);
  if (toLocal === null) {
    return false;
  }

  const [x, y] = apply(toLocal, from.x, from.y);
  return turnsIn(mask, x, y, from, flips(m) ? -1 : 1) !== 0;
}

/** Whether `m` turns what it is applied to over. */
function flips(m: Matrix): boolean {
  return m.a * m.d - m.b * m.c < 0;
}

/**
 * How often the edges of all in a mask, `d` and what is in it, run around
 * (x, y) in `d`'s space, one way on the screen against one the other
 * (display/mask-shapes.ts); `way` is -1 where `d` is turned over there.
 * What of it is hidden, masks or is scrolled out counts as the rest does.
 */
function turnsIn(d: DisplayObject, x: number, y: number, probe: Probe, way: number): number {
  let turns = ownTurns(d, x, y, probe, way);
  if (d instanceof Container) {
    const pictured = intoPicture(probe);
    for (const child of d.children) {
      const place = pictured ? drawnPlace(child) : child.placed;
      const toChild = invert(place);
      if (toChild && !(child.space && hidden3D(child))) {
        const [cx, cy] = apply(toChild, x, y);
        turns += turnsIn(child, cx, cy, probe, flips(place) ? -way : way);
      }
    }
  }

  return turns;
}

/** turnsIn's, of what `d` itself draws. */
function ownTurns(d: DisplayObject, x: number, y: number, probe: Probe, way: number): number {
  if (d instanceof BitmapObject || d instanceof VideoObject) {
    return ownAt(d, x, y, probe) ? way : 0;
  }

  if (d instanceof StaticTextObject) {
    return way * glyphTurns(d.definition, d.glyphs.glyphs, x, y);
  }

  const { drawing } = d;
  if (!drawing) {
    const shape = testedShape(d, probe);
    // Paths let go of are read again only for a point near them (ownAt).
    if (!shape || (shape instanceof TagShape && shape.mask.bounded && shape.outside(x, y))) {
      return 0;
    }

    const contours = shape.mask.hits(() => toProbed(d, probe));
    return way * turnsOf(contours, x, y);
  }

  const culled = drawing.culled && turnedOver(d, intoPicture(probe));
  let turns = 0;
  let lines = 0;
  for (const layer of facing(drawing.layers, culled, drawing.version)) {
    for (const { contours } of layer.fills) {
      turns += turnsOf(contours, x, y);
    }

    for (const mesh of layer.meshes ?? []) {
      turns += meshTurns(mesh.positions, x, y);
    }

    // drawPath's and drawTriangles' alone cover, wound one way on the screen however they are drawn.
    for (const stroke of layer.strokes) {
      if ((stroke.path || stroke.triangles) && onStroke(stroke, x, y)) {
        lines++;
      }
    }
  }

  return way * turns - lines;
}
