// Masks as the view draws them (RenderView): a mask's draws begun, used
// for what it masks and popped, as stencil markers in the scene list; a
// rectangle, a scroll's or a text's gutter, as the unit quad; and an
// object drawn whole as a mask, fills alone.
import { IDENTITY } from "@swf2es/format";
import {
  type Geometries,
  MASK_BEGIN,
  MASK_POP,
  MASK_USE,
  NORMAL,
  type Rows,
  type SceneList,
  SNAP,
  STENCIL_MOST,
} from "@swf2es/render";
import { BitmapObject } from "../display/bitmapobject.js";
import { Container } from "../display/container.js";
import { CLEAN, type DisplayObject } from "../display/displayobject.js";
import { ShapeObject } from "../display/shapeobject.js";
import { facing } from "../display/shapes.js";
import { StaticTextObject, TextObject } from "../display/textobjects.js";
import { VideoObject } from "../display/videoobject.js";
import { finenessOf, placedFineness } from "./fineness.js";
import { maskLayers } from "./mask-fills.js";
import type { Parts } from "./parts.js";
import { unsupported } from "./shapes.js";
import { fieldItems, staticItems, type TextOmissions } from "./text.js";
import { placedRow, placedRowAt } from "./text-items.js";

/** The target itself, as a place. */
const UNIT = Float64Array.of(1, 0, 0, 1, 0, 0);

export class Masks {
  /** The masks pushed and not yet popped, as each one's first draw and count. */
  private readonly stack: number[] = [];
  /** How often there was no room for one more, since the view was made. */
  past = 0;
  /** A rectangle's place in its object, rewritten for each (rectMask). */
  private readonly rectPlace = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  /** What a shape is seen through, rewritten for each (walkMask). */
  private readonly seen = { a: 1, b: 0, c: 0, d: 1 };

  constructor(
    private readonly geometries: Geometries,
    private readonly parts: Parts,
  ) {}

  /** Whether a backend has no room to count one more mask, and would draw what it masks whole. */
  get full(): boolean {
    return this.stack.length >= 2 * STENCIL_MOST;
  }

  /** A mask begun: its draws follow, till it is used (maskUse); its first entry's index. */
  maskBegin(scene: SceneList): number {
    scene.marker(MASK_BEGIN);
    return scene.length;
  }

  /**
   * The mask begun at entry `first` (maskBegin) used from here, its draws
   * those since. Begun and used around the mask's draws, with no closure:
   * one in the walk kept every number it took in a context made on each
   * call, boxed, though no mask was drawn.
   */
  maskUse(scene: SceneList, first: number): void {
    const count = scene.length - first;
    this.past += this.full ? 1 : 0;
    scene.marker(MASK_USE, first, count);
    this.stack.push(first, count);
  }

  /** The mask pushed last taken out: its draws named again. */
  popMask(scene: SceneList): void {
    const count = this.stack.pop() as number;
    const first = this.stack.pop() as number;
    scene.marker(MASK_POP, first, count);
  }

  /**
   * A rectangle of `o`'s space, x y width height, under its transform (a b
   * c d tx ty, read from `places[at]` so that none is boxed passing it), as
   * a mask's draw.
   */
  rectMask(
    scene: SceneList,
    rows: Rows,
    places: Float64Array,
    at: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    const quad = this.parts.unitQuad();
    const m = this.rectPlace;
    m.a = width;
    m.d = height;
    m.tx = x;
    m.ty = y;
    const row = placedRowAt(rows, places, at, m, null);
    this.geometries.use(quad.id);
    scene.draw(quad.id, row, NORMAL);
  }

  /** The rectangle left, top, right, bottom of the target, in the pixels objects are placed in, as a mask. */
  boxMask(scene: SceneList, rows: Rows, box: Float64Array): void {
    const first = this.maskBegin(scene);
    this.rectMask(scene, rows, UNIT, 0, box[0], box[1], box[2] - box[0], box[3] - box[1]);
    this.maskUse(scene, first);
  }

  /**
   * `o` and all in it drawn as a mask, under its parent's transform: fills
   * alone, a drawing's as one and with drawPath's lines (maskLayers),
   * glyphs, and bitmaps' and videos' rectangles, whatever their visibility, as Flash
   * masks by them. `least` is a pixel of the screen, the least a line is
   * wide. `own` says (a b c d tx ty) is already `o`'s own place, as a mask
   * elsewhere on the list is found; else its own matrix is applied. `alone`
   * says it is a timeline's mask layer, whose shape, where it is one and no
   * sprite, Flash fills by another rule (mask-shapes.ts). Flags are cleared
   * as the walk clears them.
   */
  walkMask(
    scene: SceneList,
    rows: Rows,
    snapshotting: boolean,
    least: number,
    o: DisplayObject,
    pa: number,
    pb: number,
    pc: number,
    pd: number,
    ptx: number,
    pty: number,
    own: boolean,
    alone: boolean,
  ): void {
    const m = own ? IDENTITY : o.flatPlaced;
    // What would clip a mask's own coverage needs a stencil within the stencil: drawn whole, and counted.
    if (o.mask || o.scroll || o.clipDepth > 0) {
      unsupported.masks++;
    }

    const a = pa * m.a + pc * m.b;
    const b = pb * m.a + pd * m.b;
    const c = pa * m.c + pc * m.d;
    const d = pb * m.c + pd * m.d;
    const tx = pa * m.tx + pc * m.ty + ptx;
    const ty = pb * m.tx + pd * m.ty + pty;
    // Its row made as its first draw needs it, in place: a closure here kept every number it took
    // in a context made on each call, boxed, as the walk's did.
    let row = -1;
    const mask = o.drawing === null && o instanceof ShapeObject ? o.drawn()?.mask : null;
    const fine = mask || o.drawing ? finenessOf(a, b, c, d, least) : 0;
    if (mask) {
      this.seen.a = a;
      this.seen.b = b;
      this.seen.c = c;
      this.seen.d = d;
      const layer = alone ? mask.alone() : mask.summed(this.seen);
      for (const part of this.parts.partsOf(layer, !alone, fine)) {
        this.geometries.use(part.handle.id);
        if (row < 0) {
          row = rows.add(a, b, c, d, tx, ty, null);
        }

        scene.draw(part.handle.id, row, NORMAL);
      }
    }

    if (o.drawing) {
      const { version } = o.drawing;
      const drawn = facing(o.drawing.layers, a * d - b * c < 0, version);
      const layers = maskLayers(drawn, version, a, b, c, d, least);
      // A mask's drawing drawn again lets go of its old layers too.
      this.parts.dropUndrawn(o, layers, version);
      for (let i = 0; i < layers.length; i++) {
        for (const part of this.parts.partsOf(layers[i], true, fine)) {
          // A mesh of a bitmap disposed of draws nothing, as it is drawn, and so masks nothing.
          if (part.mesh?.image.disposed) {
            continue;
          }

          this.geometries.use(part.handle.id);
          if (row < 0) {
            row = rows.add(a, b, c, d, tx, ty, null);
          }

          scene.draw(part.handle.id, row, NORMAL);
        }
      }
    }

    if (o instanceof TextObject || o instanceof StaticTextObject) {
      const omitted: TextOmissions = { advanced: false, clip: null, clipFrom: 0, clipTo: 0 };
      for (const item of o instanceof TextObject
        ? fieldItems(o, omitted)
        : staticItems(o, omitted)) {
        if (item.kind !== "glyph" && item.kind !== "highlight") {
          continue;
        }

        const geometry =
          item.kind === "glyph"
            ? this.parts.glyphGeometry(item.glyph, placedFineness(a, b, c, d, item.m, least))
            : this.parts.unitQuad();
        if (geometry) {
          const row = placedRow(rows, a, b, c, d, tx, ty, item.m, null);
          this.geometries.use(geometry.id);
          scene.draw(geometry.id, row, NORMAL, -1, item.kind === "glyph" ? SNAP : 0);
        }
      }
    }

    // Bitmaps' rectangles, and videos' boxes once they show a picture.
    let width = 0;
    let height = 0;
    if (o instanceof BitmapObject && o.store && !o.store.disposed) {
      ({ width, height } = o.store);
    } else if (o instanceof VideoObject && o.picture) {
      width = o.boxWidth;
      height = o.boxHeight;
    }

    if (width > 0 && height > 0) {
      const quad = this.parts.quad(width, height);
      this.geometries.use(quad.id);
      if (row < 0) {
        row = rows.add(a, b, c, d, tx, ty, null);
      }

      scene.draw(quad.id, row, NORMAL);
    }

    if (o instanceof Container) {
      for (const child of o.children) {
        this.walkMask(scene, rows, snapshotting, least, child, a, b, c, d, tx, ty, false, false);
      }

      if (!snapshotting) {
        o.descendantsDirty = false;
      }
    }

    // A draw for BitmapData leaves them for the stage's.
    if (!snapshotting) {
      o.dirty = CLEAN;
    }
  }
}
