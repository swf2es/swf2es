// Whether a probe is on what one object itself draws, its children apart: its
// fills and lines, a Bitmap's or a Video's rectangle, a static text's
// glyphs, a text field's box.
import { hitsGlyph } from "../text/static.js";
import {
  BitmapObject,
  type DisplayObject,
  ShapeObject,
  StaticTextObject,
  type TextObject,
  VideoObject,
} from "./display.js";
import {
  apply,
  contains,
  halfEven,
  invert,
  isProjective,
  type Rect,
  toStage,
  transformRect,
} from "./geometry.js";
import { ownBounds } from "./own-bounds.js";
import { meshTurns, onStroke, turnsOf } from "./path-hits.js";
import { drawnMatrix } from "./picture.js";
import { intoPicture, type Probe } from "./probe.js";
import { sliceFor, sliceLayers } from "./scale9.js";
import { facing, type ShapeLayer } from "./shapes.js";
import { TagShape } from "./tag-shapes.js";
import { TextLineObject } from "./textline.js";
import type { ShapeCharacter } from "./timeline.js";

/**
 * Whether (x, y), in `d`'s space, is on what `d` itself draws, as drawnAt
 * (pointer-hits.ts) and askedAt (shape-hits.ts) ask it.
 */
export function ownAt(
  d: DisplayObject,
  x: number,
  y: number,
  probe: Probe,
  shape = testedShape(d, probe),
): boolean {
  // A Bitmap is hit, and masks, over its whole rectangle, transparent pixels and all.
  if (d instanceof BitmapObject) {
    const store = d.store;
    return !!store && !store.disposed && x >= 0 && x < store.width && y >= 0 && y < store.height;
  }

  // So is a Video that shows a picture; one that shows none is not hit.
  if (d instanceof VideoObject) {
    return x >= 0 && x < d.boxWidth && y >= 0 && y < d.boxHeight && d.picture !== null;
  }

  if (d instanceof StaticTextObject) {
    return hitsGlyph(d.definition, d.glyphs.glyphs, x, y);
  }

  if (d instanceof TextLineObject && contains(d.line.bounds, x, y)) {
    return true;
  }

  // By how the picture has it, for a script's test of what is in it.
  const pictured = intoPicture(probe);
  const drawing = d.drawing;
  let layers: ShapeLayer[] = drawing
    ? facing(drawing.layers, drawing.culled && turnedOver(d, pictured), drawing.version)
    : (shape?.layers ?? []);
  // A 9-slice is hit where it is drawn, its layers as the renderer moves them, and only within
  // its own bounds as drawn unsliced: adl misses an owner's fill that a wider child stretched
  // past them.
  const own =
    layers.length > 0 && (d.scale9Grid || d.parent?.scale9Grid) ? sliceFor(d, pictured) : null;
  if (own) {
    const r = ownBounds(d, true);
    layers =
      r && contains(r, x, y) ? sliceLayers(layers, own.slice, own.m, d.drawing?.version) : [];
  }

  // A library shape's paths, which it may have let go of (tag-shapes.ts), read only for a point
  // near them: a script's or AVM1's shape test of a container asks every shape in it.
  if (!own && shape instanceof TagShape && shape.outside(x, y)) {
    layers = [];
  }

  for (const layer of layers) {
    for (const { contours, winding } of layer.fills) {
      // Inside by the fill's rule: its contours' turns around the point sum to
      // an odd number for even-odd, to other than 0 for non-zero.
      const turns = turnsOf(contours, x, y);
      if (winding === "nonZero" ? turns !== 0 : turns % 2 !== 0) {
        return true;
      }
    }

    if (layer.meshes?.some((mesh) => meshTurns(mesh.positions, x, y, true) !== 0)) {
      return true;
    }

    for (const stroke of layer.strokes) {
      if (onStroke(stroke, x, y)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * The shape a test meets of `d`: for a script's, the picture's or, of what
 * is in none, its own; for the pointer's, where a MorphShape was placed at
 * another ratio since the last frame passed, its last blend, and otherwise
 * its ratio's, made now where no frame drawn made it.
 */
export function testedShape(d: DisplayObject, probe: Probe): ShapeCharacter | null {
  if (d.drawing !== null || !(d instanceof ShapeObject)) {
    return null;
  }

  if (probe.asked !== null) {
    return d.tested(intoPicture(probe));
  }

  return d.blending ? d.shape : d.drawn();
}

/**
 * Whether `d` is turned over on the stage, which decides the triangles a
 * culled drawTriangles keeps there: as the renderer draws it, within a 3D
 * object's own space, or with `drawn` as it last did.
 */
export function turnedOver(d: DisplayObject, drawn: boolean): boolean {
  let turned = false;
  for (let o: DisplayObject | null = d; o && !o.space; o = o.parent) {
    const m = drawn ? drawnMatrix(o) : o.matrix;
    if (m.a * m.d - m.b * m.c < 0) {
      turned = !turned;
    }
  }

  return turned;
}

/**
 * Whether `probe`'s point is in the field's box, text there or not, and in
 * its scroll. Flash asks it of the point's pixel itself, not of a sample
 * in the pixel as it asks a shape, with the box's edges rounded to the
 * samples, a half to the even one, and in it (the `text-hits` and
 * `avm1-text-hits` cases). A turned field's edges are not rounded: how
 * Flash has them is not measured.
 */
export function inField(d: TextObject, probe: Probe): boolean {
  const box = ownBounds(d, true);
  if (box === null) {
    return false;
  }

  const m = toStage(d, probe.root);
  const { px, py, samples } = probe;
  const { scroll } = d;
  if (!isProjective(m) && ((m.b === 0 && m.c === 0) || (m.a === 0 && m.d === 0))) {
    const covers = (r: Rect): boolean => {
      const on = transformRect(r, m);
      return (
        px >= halfEven(on.xMin * samples) / samples &&
        px <= halfEven(on.xMax * samples) / samples &&
        py >= halfEven(on.yMin * samples) / samples &&
        py <= halfEven(on.yMax * samples) / samples
      );
    };

    return covers(box) && (!scroll || covers(scroll));
  }

  const toLocal = invert(m);
  if (toLocal === null) {
    return false;
  }

  const [x, y] = apply(toLocal, px, py);
  return contains(box, x, y) && (!scroll || contains(scroll, x, y));
}
