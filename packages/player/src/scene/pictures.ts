// Kept pictures (RenderViewOptions' `keepPictures`, off by default): a filtered or blended object
// whose inside stands is drawn once into a picture of its own, a cell of a page of many, and that
// picture is drawn where the object is from then on, moved, turned, scaled and coloured with it.
//
// Flash draws such an object again each frame, and so does this renderer, through a layer each: in
// a crowd of figures dressed in parts that glow and blend, thousands a frame, nearly all of which
// hold what they held the frame before. A picture is a quad of the fill program, drawn in one run
// with the fills and the other pictures beside it.
//
// It is not what Flash draws to the pixel, so a host asks for it: a picture turned or moved by a
// fraction of a pixel is read between its texels, its edges a little softer; a filter runs at the
// scale the picture was drawn at, a fifth larger at most; and a colour transform colours what the
// parts of a blend make together, not each part before it covers another.
//
// An object is drawn as ever on the frames its inside changes, and until it has stood for a few
// (STANDING_FRAMES); then its picture is drawn after the frame, for the next. The object's flags
// tell when it changes, as they do for a filter's kept output (FilterLayers.keptOutput).
import type { Matrix } from "@swf2es/format";
import type { GeometryHandle, TextureHandle } from "@swf2es/render";
import { drawClock } from "../bitmap/draw-clock.js";
import { paintBounds } from "../display/bounds.js";
import { Container } from "../display/container.js";
import { TextObject, VideoObject } from "../display/display.js";
import { type DisplayObject, TRANSFORM } from "../display/displayobject.js";
import { type Filter, sameFilterRecords } from "../display/filters.js";
import type { Rect } from "../display/geometry.js";
import { ownBounds } from "../display/own-bounds.js";
import { filtersPadding } from "./filters.js";
import { drawAlone, drawOnBackend } from "./snapshots.js";
import type { RenderView } from "./view.js";

/**
 * Frames an object's inside stands before its picture is drawn: the fewest, and the most it grows
 * to, twofold for each picture shown less than SHOWN_LEAST times before its inside changed.
 */
const STANDING_FRAMES = 2;
const STANDING_MOST = 64;
const SHOWN_LEAST = 8;
/** The scales pictures are drawn at, each a fifth over the last. */
const STEP = 1.2;
/** How much larger or smaller a picture may be shown than it was drawn before it is drawn again. */
const GROWN = 1.01;
const SHRUNK = 1 / 1.6;
/**
 * The same for a filtered object's, whose filters do not scale with it, against the step it was
 * drawn at; and how much wider than high it may be stretched.
 */
const FILTER_STRAY = 1.12;
const FILTER_STRETCH = 1.08;
/** How far from a whole number of pixels one drawn as it is on the screen may have moved, unfiltered. */
const WHOLE = 1 / 64;
/** The texels a side of a page of pictures, and the most a picture has. */
const PAGE = 2048;
const LARGEST = 512;
/** Ms drawing pictures may take after a frame, past which the rest wait for the next. */
const MAKE_MS = 8;
/** Frames a picture not drawn is kept. */
const UNUSED_FRAMES = 60;
/** Frames an object whose picture could not be drawn waits before it is tried again. */
const REFUSED_FRAMES = 120;

const WHITE = 0xffffffff;

interface Page {
  handle: TextureHandle;
  shelves: { y: number; height: number; x: number }[];
  top: number;
  /** The cells of it that hold a picture. */
  held: number;
}

export interface Cell {
  page: Page;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Whether it held a picture before, which is cleared for the next. */
  used: boolean;
}

/** An object seen to stand, and its picture where it has one. */
export interface Picture {
  /** Its transform on the last frame (a b c d tx ty), then where its picture lies: see SHOWN. */
  readonly at: Float64Array;
  filters: readonly Filter[];
  generation: number;
  seenAt: number;
  /** Frames its inside has stood, frames it has not turned or been scaled, and not moved either. */
  standing: number;
  unturned: number;
  unmoved: number;
  /** Frames it must stand for a picture (STANDING_FRAMES), and those its last one was shown for. */
  patience: number;
  shown: number;
  /** The frame its picture could not be drawn in, or -1. */
  refusedAt: number;
  usedAt: number;
  /** Whether its picture is of one transform, a texel a pixel of the target, and shown on whole ones. */
  exact: boolean;
  filtered: boolean;
  /** Whether it draws nothing, and needs no picture. */
  empty: boolean;
  cell: Cell | null;
  geometry: GeometryHandle | null;
}

/**
 * Where in Picture.at: for an exact picture the linear transform it was drawn for, else the inverse
 * of the one it was drawn with, in the target's pixels; where its corner lies from the object's
 * origin, in its pixels; and for an exact one how far into a pixel that origin lay, else how much
 * smaller than drawn it was to be shown.
 */
const MADE = 6;
const ORIGIN = 10;
const SHOWN = 12;

/** How a cell's side is rounded up, so that few sizes of them are asked for: to an eighth or so. */
function cellSide(n: number): number {
  const step = n <= 64 ? 8 : n <= 128 ? 16 : n <= 256 ? 32 : 64;
  return Math.ceil(n / step) * step;
}

/** The step of scale at or above `s`. */
function stepped(s: number): number {
  return STEP ** Math.ceil(Math.log(s) / Math.log(STEP) - 0.02);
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

/** Whether a filter reads another image or its place on the stage, whose changes no flag tells. */
function readsElsewhere(f: Filter): boolean {
  return f.kind === "displacementMap" || f.kind === "shader";
}

/** What an object holds, as its picture is about to be drawn (survey). */
const found = { drawable: true, turnable: true, text: false };
/** The box being measured, in the picture's pixels. */
const box = { left: 0, top: 0, right: 0, bottom: 0 };

export class Pictures {
  private readonly states = new WeakMap<DisplayObject, Picture>();
  /** Those with a cell. */
  private readonly held: Picture[] = [];
  private readonly pages: Page[] = [];
  /** Cells let go of, by their size. */
  private readonly free = new Map<number, Cell[]>();
  /** What waits for its picture, drawn after the frame (make). */
  private readonly waiting: DisplayObject[] = [];
  private readonly waitingFor: Picture[] = [];
  /** How many objects waiting for a picture the walk is in, whose pictures hold what is in them. */
  within = 0;
  /** Whether what lies below what is drawn onto the target is opaque, so far in the frame. */
  opaque = true;
  /** Pictures drawn since the view was made, and shown in the last frame. */
  made = 0;
  shown = 0;

  constructor(
    private readonly view: RenderView,
    readonly budget: number,
  ) {}

  /** The bytes of texture the pages take. */
  get heldBytes(): number {
    return this.pages.length * PAGE * PAGE * 4;
  }

  /** How many pictures are held now. */
  get heldCount(): number {
    return this.held.length;
  }

  /** A frame's walk begun. */
  begin(transparent: boolean): void {
    this.opaque = !transparent;
    this.within = 0;
    this.shown = 0;
    this.waiting.length = 0;
    this.waitingFor.length = 0;
  }

  /**
   * `o`, filtered or blended, met by the stage's walk under the transform at `places[from]`: its
   * picture where it stands for it, else null, to be drawn as ever. One that has stood long enough
   * waits for its picture, `within` counted on, which the caller counts off once it is walked.
   */
  find(o: DisplayObject, places: Float64Array, from: number): Picture | null {
    const view = this.view;
    const frame = view.frames;
    let p = this.states.get(o);
    if (!p) {
      p = {
        at: new Float64Array(14),
        filters: o.filters,
        generation: -1,
        seenAt: -2,
        standing: 0,
        unturned: 0,
        unmoved: 0,
        patience: STANDING_FRAMES,
        shown: 0,
        refusedAt: -1,
        usedAt: -1,
        exact: false,
        filtered: false,
        empty: false,
        cell: null,
        geometry: null,
      };
      this.states.set(o, p);
    }

    const at = p.at;
    const turned =
      at[0] !== places[from] ||
      at[1] !== places[from + 1] ||
      at[2] !== places[from + 2] ||
      at[3] !== places[from + 3];
    const moved = turned || at[4] !== places[from + 4] || at[5] !== places[from + 5];
    for (let k = 0; k < 6; k++) {
      at[k] = places[from + k];
    }

    const stands =
      p.seenAt === frame - 1 &&
      p.generation === view.keptGeneration &&
      (o.dirty & ~TRANSFORM) === 0 &&
      !(o instanceof Container && o.descendantsDirty) &&
      (p.filters === o.filters || sameFilterRecords(p.filters, o.filters));
    p.seenAt = frame;
    p.unturned = turned ? 0 : p.unturned + 1;
    p.unmoved = moved ? 0 : p.unmoved + 1;
    if (!stands) {
      p.standing = 0;
      p.refusedAt = -1;
      p.filters = o.filters;
      p.generation = view.keptGeneration;
      p.empty = false;
      if (p.cell) {
        p.patience =
          p.shown < SHOWN_LEAST ? Math.min(p.patience * 2, STANDING_MOST) : STANDING_FRAMES;
        this.drop(p);
      }

      return null;
    }

    p.filters = o.filters;
    p.standing++;
    if (p.empty || (p.cell && this.fits(p))) {
      p.usedAt = frame;
      p.shown++;
      return p;
    }

    if (
      p.standing >= p.patience &&
      this.within === 0 &&
      (p.refusedAt < 0 || frame - p.refusedAt > REFUSED_FRAMES)
    ) {
      this.waiting.push(o);
      this.waitingFor.push(p);
      this.within++;
    }

    return null;
  }

  /** Whether `p`'s picture, drawn for another transform perhaps, shows its object under this one. */
  private fits(p: Picture): boolean {
    const at = p.at;
    const scale = this.view.target.scale;
    if (p.exact) {
      const x = at[4] * scale - at[SHOWN];
      const y = at[5] * scale - at[SHOWN + 1];
      return (
        at[0] === at[MADE] &&
        at[1] === at[MADE + 1] &&
        at[2] === at[MADE + 2] &&
        at[3] === at[MADE + 3] &&
        (p.filtered || (Math.abs(x - Math.round(x)) < WHOLE && Math.abs(y - Math.round(y)) < WHOLE))
      );
    }

    // How much it is stretched, most and least, from what it was drawn with to this one.
    const a = at[0] * at[MADE] + at[2] * at[MADE + 1];
    const b = at[1] * at[MADE] + at[3] * at[MADE + 1];
    const c = at[0] * at[MADE + 2] + at[2] * at[MADE + 3];
    const d = at[1] * at[MADE + 2] + at[3] * at[MADE + 3];
    const sum = (a * a + b * b + c * c + d * d) * scale * scale * 0.5;
    const area = (a * d - b * c) * scale * scale;
    const spread = Math.sqrt(Math.max(0, sum * sum - area * area));
    const most = Math.sqrt(sum + spread);
    const least = Math.sqrt(Math.max(0, sum - spread));
    if (!p.filtered) {
      return most <= GROWN && least >= SHRUNK;
    }

    const shown = at[SHOWN];
    return (
      most <= shown * FILTER_STRAY &&
      least >= shown / FILTER_STRAY &&
      most <= least * FILTER_STRETCH
    );
  }

  /** The transform `p`'s picture is drawn under, into `moved`. */
  place(p: Picture, moved: Float64Array): void {
    const at = p.at;
    const ox = at[ORIGIN];
    const oy = at[ORIGIN + 1];
    if (p.exact) {
      const scale = this.view.target.scale;
      moved[0] = 1 / scale;
      moved[1] = 0;
      moved[2] = 0;
      moved[3] = 1 / scale;
      // Moved by whole pixels, the nearest: unsoftened, as a filter's kept output is moved.
      moved[4] = (Math.round(at[4] * scale - at[SHOWN]) + ox) / scale;
      moved[5] = (Math.round(at[5] * scale - at[SHOWN + 1]) + oy) / scale;
      return;
    }

    moved[0] = at[0] * at[MADE] + at[2] * at[MADE + 1];
    moved[1] = at[1] * at[MADE] + at[3] * at[MADE + 1];
    moved[2] = at[0] * at[MADE + 2] + at[2] * at[MADE + 3];
    moved[3] = at[1] * at[MADE + 2] + at[3] * at[MADE + 3];
    moved[4] = at[4] + moved[0] * ox + moved[2] * oy;
    moved[5] = at[5] + moved[1] * ox + moved[3] * oy;
  }

  /** After a frame is drawn: the pictures it asked for, as many as there is time for. */
  make(): void {
    const { waiting, waitingFor } = this;
    if (waiting.length > 0) {
      const start = drawClock();
      for (let i = 0; i < waiting.length; i++) {
        if (i > 0 && drawClock() - start > MAKE_MS) {
          break;
        }

        const p = waitingFor[i];
        this.drop(p);
        if (!this.draw(waiting[i], p)) {
          p.refusedAt = this.view.frames;
        }
      }

      waiting.length = 0;
      waitingFor.length = 0;
    }

    if (this.view.frames % 16 === 0) {
      this.dropUnused(this.view.frames - UNUSED_FRAMES);
    }
  }

  /** Every picture and page let go of: with a lost context, whose textures went with it. */
  clear(): void {
    const held = this.held;
    for (let i = 0; i < held.length; i++) {
      held[i].cell = null;
      this.forget(held[i]);
    }

    for (let i = 0; i < this.pages.length; i++) {
      this.view.textures.remove(this.pages[i].handle.id);
    }

    held.length = 0;
    this.pages.length = 0;
    this.free.clear();
  }

  /** `o`'s picture drawn as `p`'s, whose object it is; whether it was. */
  private draw(o: DisplayObject, p: Picture): boolean {
    const view = this.view;
    const at = p.at;
    const scale = view.target.scale;
    const filtered = o.filters.length > 0;
    const area = Math.abs(at[0] * at[3] - at[1] * at[2]);
    found.drawable = true;
    found.turnable = true;
    found.text = false;
    survey(o, true);
    if (!found.drawable || !(area * scale * scale > 1e-6)) {
      return false;
    }

    // One that stands still is drawn as it is on the screen, as is a filtered one that does not turn,
    // which is moved by whole pixels, as Flash moves the bitmap it keeps of it. Any other is drawn as it is but not turned: its
    // transform's stretch alone, the root of its square, a step of scale larger, for its filters,
    // which look the same turned, to look so however it is slanted.
    const exact = filtered ? p.unturned > 0 : p.unmoved > 0;
    if (!exact && ((filtered && !found.turnable) || found.text)) {
      return false;
    }

    let a: number;
    let b: number;
    let c: number;
    let d: number;
    let fx = 0;
    let fy = 0;
    let larger = 1;
    if (exact) {
      a = at[0] * scale;
      b = at[1] * scale;
      c = at[2] * scale;
      d = at[3] * scale;
      fx = at[4] * scale - Math.floor(at[4] * scale);
      fy = at[5] * scale - Math.floor(at[5] * scale);
    } else {
      const aa = at[0] * at[0] + at[1] * at[1];
      const dd = at[2] * at[2] + at[3] * at[3];
      const root = Math.sqrt(aa + dd + 2 * area);
      const size = Math.sqrt(area) * scale;
      larger = stepped(size) / size;
      const k = (scale * larger) / root;
      a = (aa + area) * k;
      b = (at[0] * at[2] + at[1] * at[3]) * k;
      c = b;
      d = (dd + area) * k;
    }

    // The filters' units, in the picture's pixels, so that shown they reach as far as on the screen.
    const units = scale * larger;
    box.left = Number.POSITIVE_INFINITY;
    box.top = Number.POSITIVE_INFINITY;
    box.right = Number.NEGATIVE_INFINITY;
    box.bottom = Number.NEGATIVE_INFINITY;
    reach(o, a, b, c, d, fx, fy, units);
    if (!(box.right > box.left && box.bottom > box.top)) {
      p.empty = true;
      return true;
    }

    const pad = filtersPadding(o.filters, units) + 2;
    const left = Math.floor(box.left - pad);
    const top = Math.floor(box.top - pad);
    const width = Math.ceil(box.right + pad) - left;
    const height = Math.ceil(box.bottom + pad) - top;
    if (width > LARGEST || height > LARGEST) {
      return false;
    }

    const cell = this.take(width, height);
    if (!cell) {
      return false;
    }

    const id = cell.page.handle.id;
    if (cell.used) {
      view.backend.fillTexture(view.textures, id, cell.x, cell.y, cell.width, cell.height, 0);
    }

    cell.used = true;
    const samples = view.samples <= 1 ? 1 : width * height <= LARGEST * (LARGEST / 2) ? 4 : 2;
    const m = { a, b, c, d, tx: fx - left, ty: fy - top };
    const drawn = drawAlone(
      view,
      o,
      m,
      width,
      height,
      samples,
      (n) => drawOnBackend(view, width, height, n, id, cell.x, cell.y, false),
      1,
      units,
    );
    p.cell = cell;
    p.filtered = filtered;
    p.exact = exact;
    this.held.push(p);
    if (!drawn) {
      this.drop(p);
      return false;
    }

    if (exact) {
      for (let k = 0; k < 4; k++) {
        at[MADE + k] = at[k];
      }

      at[SHOWN] = fx;
      at[SHOWN + 1] = fy;
    } else {
      const inverse = 1 / (a * d - b * c);
      at[MADE] = d * inverse;
      at[MADE + 1] = -b * inverse;
      at[MADE + 2] = -c * inverse;
      at[MADE + 3] = a * inverse;
      at[SHOWN] = 1 / larger;
      at[SHOWN + 1] = 1 / larger;
    }

    at[ORIGIN] = left;
    at[ORIGIN + 1] = top;
    const u0 = cell.x;
    const v0 = cell.y;
    const u1 = u0 + width;
    const v1 = v0 + height;
    p.geometry = view.geometries.add({
      positions: Float32Array.of(0, 0, width, 0, width, height, 0, height),
      colors: Uint32Array.of(WHITE, WHITE, WHITE, WHITE),
      texels: Float32Array.of(u0, v0, u1, v0, u1, v1, u0, v1),
      indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
      flat: true,
    });
    p.usedAt = view.frames;
    p.shown = 0;
    this.made++;
    return true;
  }

  /** A clear cell of at least `width` by `height`: one let go of, or a new one; null for no room. */
  private take(width: number, height: number): Cell | null {
    const w = cellSide(width);
    const h = cellSide(height);
    const cell = this.room(w, h);
    if (cell) {
      return cell;
    }

    // The least lately drawn go first, a quarter of those the last frame did not draw at a time.
    const unused = this.held.filter((p) => p.usedAt < this.view.frames - 1);
    if (unused.length === 0) {
      return null;
    }

    unused.sort((a, b) => a.usedAt - b.usedAt);
    this.dropUnused(unused[unused.length >> 2].usedAt + 1);
    return this.room(w, h);
  }

  private room(w: number, h: number): Cell | null {
    const key = w * 4096 + h;
    const cell = this.free.get(key)?.pop();
    if (cell) {
      cell.page.held++;
      return cell;
    }

    for (let i = 0; i < this.pages.length; i++) {
      const page = this.pages[i];
      for (let j = 0; j < page.shelves.length; j++) {
        const shelf = page.shelves[j];
        if (shelf.height === h && shelf.x + w <= PAGE) {
          return this.cellOn(page, shelf, w);
        }
      }

      if (page.top + h <= PAGE) {
        const shelf = { y: page.top, height: h, x: 0 };
        page.shelves.push(shelf);
        page.top += h;
        return this.cellOn(page, shelf, w);
      }
    }

    if (this.heldBytes + PAGE * PAGE * 4 > this.budget) {
      return null;
    }

    const handle = this.view.textures.addFilled(PAGE, PAGE, 0, Number.POSITIVE_INFINITY);
    const page = { handle, shelves: [{ y: 0, height: h, x: 0 }], top: h, held: 0 };
    this.pages.push(page);
    return this.cellOn(page, page.shelves[0], w);
  }

  private cellOn(page: Page, shelf: Page["shelves"][0], width: number): Cell {
    const cell = { page, x: shelf.x, y: shelf.y, width, height: shelf.height, used: false };
    shelf.x += width;
    page.held++;
    return cell;
  }

  /** The pictures last drawn before frame `before` let go of, and the pages that leaves empty. */
  private dropUnused(before: number): void {
    const held = this.held;
    let kept = 0;
    for (let i = 0; i < held.length; i++) {
      const p = held[i];
      if (p.cell && p.usedAt < before) {
        this.release(p);
      }

      if (p.cell) {
        held[kept++] = p;
      }
    }

    held.length = kept;
    for (let i = this.pages.length - 1; i >= 0; i--) {
      const page = this.pages[i];
      if (page.held === 0) {
        this.pages.splice(i, 1);
        this.view.textures.remove(page.handle.id);
        for (const [key, cells] of this.free) {
          this.free.set(
            key,
            cells.filter((cell) => cell.page !== page),
          );
        }
      }
    }
  }

  /** `p`'s picture let go of, if it has one. */
  private drop(p: Picture): void {
    if (p.cell) {
      this.release(p);
      const i = this.held.indexOf(p);
      this.held[i] = this.held[this.held.length - 1];
      this.held.length--;
    }
  }

  private release(p: Picture): void {
    const cell = p.cell;
    if (cell) {
      const key = cell.width * 4096 + cell.height;
      const cells = this.free.get(key);
      if (cells) {
        cells.push(cell);
      } else {
        this.free.set(key, [cell]);
      }

      cell.page.held--;
      p.cell = null;
      this.forget(p);
    }
  }

  private forget(p: Picture): void {
    if (p.geometry && this.view.geometries.alive(p.geometry)) {
      this.view.geometries.remove(p.geometry.id);
    }

    p.geometry = null;
  }
}

/** Whether a picture may be drawn of `o` and all in it, and turned, told into `found`. */
function survey(o: DisplayObject, top: boolean): void {
  if (!top && !o.visible) {
    return;
  }

  if (
    o.space !== null ||
    o.scroll !== null ||
    o.mask !== null ||
    o.scale9Grid ||
    o.opaqueBackground !== null ||
    o.blendMode === "shader" ||
    o instanceof VideoObject
  ) {
    found.drawable = false;
    return;
  }

  found.text ||= o instanceof TextObject;
  for (let i = 0; i < o.filters.length; i++) {
    found.drawable &&= !readsElsewhere(o.filters[i]);
    found.turnable &&= turns(o.filters[i]);
  }

  if (o instanceof Container) {
    for (let i = 0; i < o.children.length && found.drawable; i++) {
      survey(o.children[i], false);
    }
  }
}

/** `box` grown by what `o` draws through a b c d tx ty, its own filters left out, those in it in. */
function reach(
  o: DisplayObject,
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
  units: number,
): void {
  const container = o instanceof Container;
  const own = container ? ownBounds(o, true) : paintBounds(o, true, true);
  if (own) {
    grow(own, a, b, c, d, tx, ty);
  }

  if (!container) {
    return;
  }

  const children = (o as Container).children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child.visible || child.clipDepth > 0 || child.maskOf) {
      continue;
    }

    const m: Matrix = child.placed;
    const pad = child.filters.length > 0 ? filtersPadding(child.filters, units) : 0;
    const { left, top, right, bottom } = box;
    if (pad > 0) {
      box.left = Number.POSITIVE_INFINITY;
      box.top = Number.POSITIVE_INFINITY;
      box.right = Number.NEGATIVE_INFINITY;
      box.bottom = Number.NEGATIVE_INFINITY;
    }

    reach(
      child,
      a * m.a + c * m.b,
      b * m.a + d * m.b,
      a * m.c + c * m.d,
      b * m.c + d * m.d,
      a * m.tx + c * m.ty + tx,
      b * m.tx + d * m.ty + ty,
      units,
    );
    if (pad > 0) {
      box.left = Math.min(left, box.left - pad);
      box.top = Math.min(top, box.top - pad);
      box.right = Math.max(right, box.right + pad);
      box.bottom = Math.max(bottom, box.bottom + pad);
    }
  }
}

function grow(r: Rect, a: number, b: number, c: number, d: number, tx: number, ty: number): void {
  for (let i = 0; i < 4; i++) {
    const x = i & 1 ? r.xMax : r.xMin;
    const y = i & 2 ? r.yMax : r.yMin;
    const px = a * x + c * y + tx;
    const py = b * x + d * y + ty;
    box.left = Math.min(box.left, px);
    box.top = Math.min(box.top, py);
    box.right = Math.max(box.right, px);
    box.bottom = Math.max(box.bottom, py);
  }
}
