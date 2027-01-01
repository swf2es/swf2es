// What is in a display object, by a number: what it draws itself, and its children, each with its
// matrix, colour, visibility, blend, filters and clip, in order. Its own matrix and colour, and all
// that stands above it, are left out, so that a clip come round to a frame it showed before, and
// another clip of the same symbol at that frame, have the same number. Pictures are found by it
// (pictures.ts).
//
// The number is made from the bottom up, of what the dirty flags say changed since it was last
// made, and kept on the object: what stands costs nothing. The flags are cleared by the stage's
// walk, so one kept is good only while its object was looked at on every frame drawn; `insideOf`
// tells by the frame it was last looked at, and makes the number of all in it anew after a gap.
//
// Of two halves made apart, 62 bits in all: with a million of them, two alike by chance are one in
// four million.
import type { ColorTransform, Fill, Line, Matrix } from "@swf2es/format";
import { BitmapObject } from "../display/bitmapobject.js";
import { Container } from "../display/container.js";
import { StaticTextObject, TextObject, VideoObject } from "../display/display.js";
import {
  BLEND_MODES,
  BUTTON,
  CONTENT,
  type DisplayObject,
  LOCAL_MATRIX,
  PIXELS,
  TRANSFORM,
} from "../display/displayobject.js";
import type { Filter } from "../display/filters.js";
import { ShapeObject } from "../display/shapeobject.js";
import type { Paint, ShapeLayer } from "../display/shapes.js";
import { scalesEvenly } from "../display/stretch.js";
import { TextLineObject } from "../display/textline.js";
import type { MorphCharacter, ShapeCharacter } from "../display/timeline.js";
import { goesByBox } from "./filters.js";

/** What an object holds, itself or in it (Inside.holds): something no number tells of, or no picture shows. */
export const UNTOLD = 1;
/** A filter, or a drawing, that makes something else of an object turned. */
export const UNTURNED = 2;
/** Text laid out for the pixels it is shown on. */
export const TEXT = 4;
/** Something hidden, which a mask would draw all the same. */
const HIDES = 8;

/** An object's number (`a`, `b`), and what the numbering keeps of it (DisplayObject.inside). */
export class Inside {
  a = 0;
  b = 0;
  holds = 0;
  /** The walk it was last known right in (Pictures.begin); -1 where its flags may have been cleared unseen. */
  at = -1;
  /** The last change seen of what it draws itself, where that is known by its object alone (changes). */
  version = 0;
  /** How many shapes, bitmaps and texts are drawn in it. */
  leaves = 0;
  /** Frames on end what is in it stood, and the last of them (Pictures.findStanding). */
  stood = 0;
  stoodAt = -2;
  /** Where a picture was asked for of it. */
  asked: Asked | null = null;
}

/** An object pictures are asked for of (Pictures.find), and what it asked for last. */
export class Asked {
  /** Its transform to the stage (a b c d tx ty), as last drawn, in frame `seenAt`. */
  readonly at = new Float64Array(6);
  seenAt = -2;
  /** Frames it has asked on end, those since it turned or was scaled, and since it moved at all. */
  frames = 0;
  unturned = 0;
  unmoved = 0;
  /** The key it asked for, the frames it has asked for that, and those it must to stand. */
  a = 0;
  b = 0;
  standing = 0;
  patience = 2;
  /** Whether it stands, whether for an exact picture, and after how many frames it was seen again. */
  stands = false;
  exact = false;
  gap = 0;
  /** The picture it was given as it stood, until it asks for another. */
  last: object | null = null;
}

/** What a list of filters is numbered. */
interface Filtered {
  a: number;
  b: number;
  holds: number;
}

/**
 * The changes seen of all objects, each its own: one put into a container has an Inside anew, and
 * counting from nought it would come by the number it had before it was drawn anew.
 */
let changes = 0;

const filtered = new WeakMap<readonly Filter[], Filtered>();

/** Numbers for characters, morphs and bitmaps' stores, each its own. */
const names = new WeakMap<object, number>();
let named = 0;

function nameOf(o: object): number {
  let n = names.get(o);
  if (n === undefined) {
    n = ++named;
    names.set(o, n);
  }

  return n;
}

/** What of shapes' layers holds (heldBy), of those of a SWF's characters, which stay as they are. */
const held = new WeakMap<object, number>();

/**
 * UNTOLD for `layers` with a line that keeps its width, or takes it along one axis of the stage,
 * however it is turned or scaled; or with a bitmap that repeats from the stage's corner.
 */
function heldBy(layers: readonly ShapeLayer[]): number {
  for (let i = 0; i < layers.length; i++) {
    const { fills, strokes } = layers[i];
    if (!scalesEvenly(layers[i])) {
      return UNTOLD;
    }

    for (let k = 0; k < fills.length; k++) {
      if (onStage(fills[k].fill)) {
        return UNTOLD;
      }
    }

    for (let k = 0; k < strokes.length; k++) {
      const paint = strokes[k].paint;
      if (paint && onStage(paint)) {
        return UNTOLD;
      }
    }
  }

  return 0;
}

/** Whether `paint` is a bitmap its matrix has read the stage's pixels' places (shapes.ts, ON_STAGE). */
function onStage(paint: Paint): boolean {
  return paint.type === "image" && paint.repeat && flattens(paint.matrix);
}

function flattens(m: Matrix): boolean {
  return m.a * m.d - m.b * m.c === 0;
}

function shapeHolds(shape: ShapeCharacter): number {
  let holds = held.get(shape);
  if (holds === undefined) {
    holds = heldBy(shape.layers);
    held.set(shape, holds);
  }

  return holds;
}

/** The same of a morph's blends, where either end's bitmap may come to it on the way. */
function morphHolds(morph: MorphCharacter): number {
  let holds = held.get(morph);
  if (holds === undefined) {
    const { fills, lines } = morph.morph;
    const on = (f: Fill | null) => f?.type === "bitmap" && f.repeat && flattens(f.matrix);
    const uneven = (l: Line) => l.noHScale || l.noVScale || on(l.fill);
    holds =
      fills.some((f) => on(f.start) || on(f.end)) ||
      lines.some((l) => uneven(l.start) || uneven(l.end))
        ? UNTOLD
        : 0;
    held.set(morph, holds);
  }

  return holds;
}

/** The halves being made, and numbers read as words. */
const halves = new Int32Array(2);
const real = new Float64Array(1);
const words = new Int32Array(real.buffer);

/** A whole number mixed into the halves, by the rounds of MurmurHash3, other factors in each. */
function whole(n: number): void {
  let k = Math.imul(n, 0xcc9e2d51);
  k = Math.imul((k << 15) | (k >>> 17), 0x1b873593);
  let h = halves[0] ^ k;
  h = (h << 13) | (h >>> 19);
  halves[0] = Math.imul(h, 5) + 0xe6546b64;

  k = Math.imul(n, 0xab0e9789);
  k = Math.imul((k << 16) | (k >>> 16), 0x38b34ae5);
  h = halves[1] ^ k;
  h = (h << 17) | (h >>> 15);
  halves[1] = Math.imul(h, 5) + 0x0bcaa747;
}

function number(n: number): void {
  real[0] = n;
  whole(words[0]);
  whole(words[1]);
}

function begin(): void {
  halves[0] = 0x2f0b4c47;
  halves[1] = 0x41c64e6d;
}

/** A half as made, its bits spread and one let go, which keeps it a small integer to V8. */
function half(i: number): number {
  let h = halves[i];
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >> 1;
}

function colour(c: ColorTransform | null): void {
  if (!c) {
    whole(0);
    return;
  }

  whole(1);
  number(c.rMul);
  number(c.gMul);
  number(c.bMul);
  number(c.aMul);
  number(c.rAdd);
  number(c.gAdd);
  number(c.bAdd);
  number(c.aAdd);
}

/** A filter's value of any kind, by its fields in their order. */
function value(v: unknown): void {
  switch (typeof v) {
    case "number":
      number(v);
      break;
    case "boolean":
      whole(v ? 3 : 2);
      break;
    case "string":
      whole(v.length);
      for (let i = 0; i < v.length; i++) {
        whole(v.charCodeAt(i));
      }

      break;
    case "object":
      whole(5);
      if (v !== null) {
        for (const key in v) {
          value((v as Record<string, unknown>)[key]);
        }
      }

      whole(6);
      break;
    default:
      whole(4);
  }
}

/**
 * goesByBox of `filters`, kept with the list. A picture's box is not the stage's, which is of whole
 * stage pixels, and what holds a picture has another than without it, as a picture is larger than
 * what is drawn in it: neither what has such a filter nor what is in that is drawn from one.
 */
export function byBox(filters: readonly Filter[]): boolean {
  return (filtersOf(filters).holds & UNTOLD) !== 0;
}

/** Whether `f` makes the same of an object however it is turned. */
function turns(f: Filter): boolean {
  switch (f.kind) {
    case "colorMatrix":
      return true;
    case "blur":
    case "glow":
      return f.blurX === f.blurY;
    case "dropShadow":
    case "gradientGlow":
      return f.distance === 0 && f.blurX === f.blurY;
    default:
      return false;
  }
}

/** The number of a list of filters, kept with the list, as nothing changes one in place. */
function filtersOf(filters: readonly Filter[]): Filtered {
  let made = filtered.get(filters);
  if (!made) {
    // A displacement's map, and a shader's images, change besides with no flag to tell.
    const untold = goesByBox(filters);
    let holds = untold ? UNTOLD : 0;
    begin();
    for (let i = 0; i < filters.length; i++) {
      const f = filters[i];
      if (!untold) {
        value(f);
      }

      if (!turns(f)) {
        holds |= UNTURNED;
      }
    }

    made = { a: half(0), b: half(1), holds };
    filtered.set(filters, made);
  }

  return made;
}

/**
 * What `o` is drawn through itself that no picture is drawn with, as UNTOLD, else 0. Blended ALPHA,
 * it clears its box of what lies below where it is clear itself, and a picture's box is another.
 */
export function beyond(o: DisplayObject): number {
  return o.space !== null ||
    o.scroll !== null ||
    o.mask !== null ||
    o.scale9Grid !== null ||
    o.opaqueBackground !== null ||
    o.blendMode === "alpha" ||
    o.blendMode === "shader"
    ? UNTOLD
    : 0;
}

/** What `o` draws itself, mixed in; what of it holds. */
function drawn(o: DisplayObject, n: Inside): number {
  // A script's drawing by its object and the changes seen in it: no other draws it.
  if (o.drawing !== null) {
    whole(1);
    whole(o.serial);
    whole(n.version);
    // Its triangles left out as they turn away on the stage, and its gradients that collapse, by
    // the axes of the stage (walk.ts, facing and settleGradients).
    const { culled, collapsed, layers } = o.drawing;
    return heldBy(layers) | (culled || collapsed ? UNTURNED : 0);
  }

  if (o instanceof ShapeObject) {
    let holds = o.stale ? UNTOLD : 0;
    if (o.morph) {
      whole(2);
      whole(nameOf(o.morph));
      whole(o.ratio);
      holds |= morphHolds(o.morph);
    } else if (o.shape) {
      whole(3);
      whole(nameOf(o.shape));
      holds |= shapeHolds(o.shape);
    }

    return holds;
  }

  if (o instanceof BitmapObject) {
    const store = o.store;
    whole(4);
    whole(store ? nameOf(store) : 0);
    whole(store ? store.version : 0);
    whole(o.smoothing ? 1 : 0);
    return 0;
  }

  if (o instanceof StaticTextObject) {
    whole(5);
    whole(nameOf(o.definition));
    // Flash lights what a TextSnapshot selects in its own colour, whatever tints the text.
    return o.selected || o.definition.csm?.useFlashType ? UNTOLD : 0;
  }

  if (o instanceof VideoObject) {
    return UNTOLD;
  }

  const text = o instanceof TextObject || o instanceof TextLineObject;
  if (text || !(o instanceof Container)) {
    whole(6);
    whole(o.serial);
    whole(n.version);
  }

  // Device text is rasterized for the pixels it is shown on, and advanced text's edges found for
  // each: drawn at several samples a pixel, as a picture is, and averaged, either looks otherwise.
  if (text && !(o instanceof TextObject && o.embedFonts && o.antiAliasType !== "advanced")) {
    return UNTOLD;
  }

  return text ? TEXT : 0;
}

/**
 * The number of what is in `o` as of `walk`, the one being made. `known` says that every object
 * above it up to one looked at in the walk before was then too, so that the flags tell all that changed.
 */
export function insideOf(o: DisplayObject, walk: number, known: boolean): Inside {
  let n = o.inside as Inside | null;
  if (n === null) {
    n = new Inside();
    o.inside = n;
    known = false;
  } else if (n.at === walk) {
    return n;
  } else if (n.at < 0) {
    known = false;
  }

  n.at = walk;
  const children = o instanceof Container ? o : null;
  if (known && (o.dirty & ~TRANSFORM) === 0 && !children?.descendantsDirty) {
    return n;
  }

  if (!known || (o.dirty & (CONTENT | PIXELS)) !== 0) {
    n.version = ++changes;
  }

  // Its children's first, as the halves are being made of one object at a time. A button's take
  // the places of others unseen.
  let holds = 0;
  let leaves = o.drawing !== null || !children ? 1 : 0;
  if (children) {
    const list = children.children;
    const each = known && o.kind !== BUTTON;
    for (let i = 0; i < list.length; i++) {
      const child = list[i];
      if (child.maskOf !== null || (!child.visible && child.clipDepth === 0)) {
        holds |= HIDES;
        if (child.inside !== null) {
          (child.inside as Inside).at = -1;
        }

        continue;
      }

      const c = insideOf(child, walk, each);
      holds |= c.holds | beyond(child);
      leaves += c.leaves;
      if (child.clipDepth > 0 && (c.holds & HIDES) !== 0) {
        holds |= UNTOLD;
      }

      if (child.filters.length > 0) {
        holds |= filtersOf(child.filters).holds;
      }
    }
  }

  begin();
  holds |= drawn(o, n);
  if (children) {
    const list = children.children;
    for (let i = 0; i < list.length; i++) {
      const child = list[i];
      if (child.maskOf !== null || (!child.visible && child.clipDepth === 0)) {
        continue;
      }

      const c = child.inside as Inside;
      const m = child[LOCAL_MATRIX];
      whole(c.a);
      whole(c.b);
      number(m.a);
      number(m.b);
      number(m.c);
      number(m.d);
      number(m.tx);
      number(m.ty);
      colour(child.colorTransform);
      whole(child.clipDepth);
      whole(child.cachedAsBitmap ? 1 : 0);
      whole(child.blendMode === "normal" ? 0 : BLEND_MODES.indexOf(child.blendMode));
      if (child.filters.length > 0) {
        // Made already, above.
        const f = filtersOf(child.filters);
        whole(f.a);
        whole(f.b);
      }
    }
  }

  n.a = half(0);
  n.b = half(1);
  n.holds = holds;
  n.leaves = leaves;
  return n;
}

/** A number of `n` and `filters` together, into `into`; what the filters hold. */
export function keyOf(n: Inside, filters: readonly Filter[], into: Int32Array): number {
  // Made before the halves are begun, which making it takes.
  const f = filters.length > 0 ? filtersOf(filters) : null;
  begin();
  whole(n.a);
  whole(n.b);
  if (f) {
    whole(f.a);
    whole(f.b);
  }

  into[0] = half(0);
  into[1] = half(1);
  return f ? f.holds : 0;
}

/** `into`'s number and the first `count` of `from` together, into it. */
export function keyWith(into: Int32Array, from: Float64Array, count: number): void {
  begin();
  whole(into[0]);
  whole(into[1]);
  for (let i = 0; i < count; i++) {
    number(from[i]);
  }

  into[0] = half(0);
  into[1] = half(1);
}
