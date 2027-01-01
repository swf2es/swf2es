// What is in a display object in words, read anew from all in it whatever the flags say, for views
// that check (RenderViewOptions' `checked`): a kept picture is shown only of an object that reads
// as the one it was drawn of did, so that something its number (insides.ts) leaves out, or a flag
// that was not set, is found rather than drawn wrong.
import { BitmapObject } from "../display/bitmapobject.js";
import { Container } from "../display/container.js";
import { StaticTextObject, TextObject } from "../display/display.js";
import { type DisplayObject, LOCAL_MATRIX } from "../display/displayobject.js";
import type { Drawing } from "../display/drawing.js";
import { ShapeObject } from "../display/shapeobject.js";
import { TextLineObject } from "../display/textline.js";

/** Numbers for the characters, drawings and bitmaps read, each its own. */
const seen = new WeakMap<object, number>();
let count = 0;

function name(o: object | null): string {
  if (!o) {
    return "none";
  }

  let n = seen.get(o);
  if (n === undefined) {
    n = ++count;
    seen.set(o, n);
  }

  return `#${n}`;
}

/** `d`'s bitmaps and the versions of their pixels, a script's among them. */
function bitmaps(d: Drawing): string {
  let out = "";
  for (const layer of d.layers) {
    for (const { fill } of layer.fills) {
      if (fill.type === "image") {
        const image = fill.image as { version?: number };
        out += ` ${name(image)}v${image.version ?? 0}`;
      }
    }
  }

  return out;
}

function own(o: DisplayObject): string {
  if (o.drawing) {
    return `drawing ${name(o.drawing)}v${o.drawing.version}${bitmaps(o.drawing)}`;
  }

  if (o instanceof ShapeObject) {
    return o.morph
      ? `morph ${name(o.morph)} ${o.ratio}`
      : `shape ${name(o.shape)}${o.stale ? " stale" : ""}`;
  }

  if (o instanceof BitmapObject) {
    return `bitmap ${name(o.store)}v${o.store?.version} ${o.smoothing}`;
  }

  if (o instanceof StaticTextObject) {
    const { selected, selectColor } = o.glyphs;
    return `text ${name(o.definition)}${selected ? ` lit ${selected} ${selectColor}` : ""}`;
  }

  if (o instanceof TextObject) {
    const { left, top, width, height } = o;
    return `field ${name(o)} ${o.model.text} ${left} ${top} ${width} ${height} ${o.scrollState()}`;
  }

  return o instanceof TextLineObject ? `line ${name(o.line)}` : "";
}

/** All that a picture of `o` shows, one under another. */
export function told(o: DisplayObject): string {
  let out = own(o);
  if (o.filters.length > 0) {
    out += ` filters ${JSON.stringify(o.filters)}`;
  }

  if (!(o instanceof Container)) {
    return out;
  }

  for (const child of o.children) {
    if (child.maskOf || (!child.visible && child.clipDepth === 0)) {
      continue;
    }

    const { a, b, c, d, tx, ty } = child[LOCAL_MATRIX];
    out += `\n[${a} ${b} ${c} ${d} ${tx} ${ty} ${child.blendMode} ${child.clipDepth}`;
    out += ` ${child.cachedAsBitmap} ${JSON.stringify(child.colorTransform)} ${told(child)}]`;
  }

  return out;
}
