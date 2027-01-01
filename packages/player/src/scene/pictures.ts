// Kept pictures (RenderViewOptions' `keepPictures`, off by default): what a filtered or blended
// object holds is drawn once into a picture of its own, a cell of a page of many, and that picture
// is drawn wherever an object holds the same from then on, moved, turned, scaled and coloured with
// it.
//
// Flash draws such an object again each frame, and so does this renderer, through a layer each: in
// a crowd of figures dressed in parts that glow and blend, thousands a frame, nearly all of which
// hold what they or their likes held before. A picture is a quad of the fill program, drawn in one
// run with the fills and the other pictures beside it.
//
// It is not what Flash draws to the pixel, so a host asks for it: a picture turned or moved by a
// fraction of a pixel is read between its texels, its edges a little softer; a filter runs at the
// scale the picture was drawn at, a fifth larger at most; and a colour transform colours what the
// parts of a blend make together, not each part before it covers another.
//
// Pictures are found by what is in the object, numbered (insides.ts), so that a clip that plays
// round is drawn from those of its last round, and one figure from another's. The first time
// something is seen it is only noted, and drawn as ever: what a script moves anew each frame costs
// its number and a note. Seen again, or stood for a few frames, its picture is drawn after the
// frame, for the next.
import type { GeometryHandle } from "@swf2es/render";
import { drawClock } from "../bitmap/draw-clock.js";
import { BitmapObject } from "../display/bitmapobject.js";
import { Container } from "../display/container.js";
import { type DisplayObject, TRANSFORM } from "../display/displayobject.js";
import type { DisplayBitmaps } from "./display-bitmaps.js";
import { filtersPadding } from "./filters.js";
import { syncHidden } from "./hidden.js";
import { told } from "./inside-check.js";
import {
  Asked,
  beyond,
  Inside,
  insideOf,
  keyOf,
  keyWith,
  TEXT,
  UNTOLD,
  UNTURNED,
} from "./insides.js";
import { drawPlanned, EMPTY, planned, planPicture, REFUSED } from "./picture-draw.js";
import { type Cell, PicturePages } from "./picture-pages.js";
import type { RenderView } from "./view.js";

/**
 * Frames an object stands before its picture is drawn, though nothing like it was seen before: the
 * fewest, and the most it grows to, twofold for each such picture shown less than SHOWN_LEAST times.
 */
const STANDING_FRAMES = 2;
const STANDING_MOST = 64;
const SHOWN_LEAST = 8;
/**
 * Frames an object that turned, or, unfiltered, moved, has not since, before a picture is drawn of
 * it as it is on the screen: fewer, and a figure at rest between two steps would take one each time.
 */
const STILL_FRAMES = 12;
/** How much larger or smaller a picture may be shown than it was drawn before another is drawn. */
const GROWN = 1.01;
const SHRUNK = 1 / 1.6;
/**
 * The same for a filtered object's, whose filters do not scale with it, against the step it was
 * drawn at; and how much wider than high it may be stretched.
 */
const FILTER_STRAY = 1.12;
const FILTER_STRETCH = 1.08;
/**
 * Frames a filtered object stands, unturned and blended in no mode, before its picture is asked for,
 * unless its like was seen before: what its filters made last is shown again meanwhile
 * (FilterLayers.keptOutput), and one that does not stay as long as this would be drawn for little.
 */
const KEPT_FRAMES = 32;
/** Frames what is in a plain container stands, and the draws in it, before a picture is asked for. */
const PLAIN_FRAMES = 3;
const PLAIN_LEAVES = 4;
/**
 * What drawing one costs in pictures shown, each of which spares a layer; the most that is saved up
 * of those; and what a frame is given for nothing. Of what is seen twice and never again, as two
 * figures' moves that a script makes up may be, a few pictures a frame are drawn, not all there is
 * time for.
 */
const MAKE_COST = 2;
const CREDIT_MOST = 4000;
const CREDIT_FRAME = 8;
/** Frames a picture not drawn is kept, at the most. */
const UNUSED_FRAMES = 600;
/** Frames a picture goes undrawn, at the least, before another may take its room. */
const IDLE_FRAMES = 8;
/**
 * Frames before what no picture was had of is tried again: of what there was no room for, as soon as
 * others may have gone idle, as when one scene gives way to another.
 */
const REFUSED_FRAMES = 120;
const ROOM_FRAMES = IDLE_FRAMES;
/** How often one that stands is taken to be seen again, once it changes, if it was not before. */
const STANDING_GAP = 30;

const BUCKETS = 4096;
/** How many of what was seen once are noted, the later in the place of the earlier. */
const NOTED = 1 << 17;
const WHITE = 0xffffffff;

/** What was seen again, by its key (`a`, `b`), and its picture, if one was had. */
export interface Picture {
  readonly a: number;
  readonly b: number;
  /** The next of the same bucket. */
  next: Picture | null;
  /** Where its picture lies: see SHOWN. */
  readonly at: Float64Array;
  /** Whether it is of one linear transform, a texel a pixel of the target, and shown on whole ones. */
  readonly exact: boolean;
  readonly filtered: boolean;
  /** How far its filters reach past what they run on, in the target's pixels. */
  readonly padding: number;
  /** Whether it draws nothing, and needs no picture. */
  empty: boolean;
  /** The frame none was had in, or -1, and the frames before it is tried again. */
  refusedAt: number;
  refusedFor: number;
  usedAt: number;
  /**
   * The most frames between two it was shown in, or seen in before it was drawn; of one there was no
   * room for, those it was taken to come round in.
   */
  gap: number;
  /** Frames and objects it was shown for. */
  shown: number;
  cell: Cell | null;
  /** Its place among those with a cell. */
  index: number;
  geometry: GeometryHandle | null;
  /** What it holds in words, where views check (RenderViewOptions' `checked`). */
  told: string | null;
}

/**
 * Where in Picture.at: the inverse of the transform it was drawn with, in the target's pixels, if
 * it is not exact; where its corner lies from the object's origin, in its pixels; and for an exact
 * one how far into a pixel that origin lay, else how much smaller than drawn it was to be shown.
 */
const MADE = 0;
const ORIGIN = 4;
const SHOWN = 6;

/**
 * The walks of all views that keep pictures, each its own number. Two views' frames may count alike,
 * and a part given from one's stage to the other's would be taken to have been read there already.
 */
let walks = 0;

export class Pictures {
  private readonly buckets: (Picture | null)[] = new Array(BUCKETS).fill(null);
  private readonly pages: PicturePages;
  /** Those with a cell. */
  private readonly held: Picture[] = [];
  /** What waits for its picture, drawn after the frame (make). */
  private readonly waiting: DisplayObject[] = [];
  /** What was seen once, a half of its key at the place of the other, and the frame it was last seen. */
  private readonly notes = new Int32Array(NOTED);
  private readonly notedAt = new Int32Array(NOTED);
  /** Those another may take the room of, the first to go last, as of the frame they were sorted in. */
  private unused: Picture[] = [];
  private unusedAt = -1;
  private generation = -1;
  /** This frame's walk, and the one before. */
  private walk = 0;
  private walkBefore = 0;
  /** Whether another view walked the list since, clearing flags its numbers follow (Inside.at). */
  private anew = false;
  /** What pictures may be drawn for yet: see MAKE_COST. */
  private credit = CREDIT_MOST;
  private readonly key = new Int32Array(2);
  /** Where in a pixel an object lies, for its key. */
  private readonly part = new Float64Array(2);
  /** How many objects waiting for a picture the walk is in, whose pictures hold what is in them. */
  within = 0;
  /** Whether the walk is in an object filtered by the box of what it holds (byBox). */
  inBox = false;
  /** Whether what lies below what is drawn onto the target is opaque, so far in the frame. */
  opaque = true;
  /** Since the view was made: pictures drawn, and let go of for room. In the last frame: shown, and asked for. */
  made = 0;
  evicted = 0;
  shown = 0;
  asked = 0;

  /** In pages of `budget` bytes, drawing them for `time` ms after a frame, or as long as the last begun takes. */
  constructor(
    private readonly view: RenderView,
    budget: number,
    private readonly time: number,
  ) {
    this.pages = new PicturePages(view, budget);
  }

  /** The bytes of texture the pages take. */
  get heldBytes(): number {
    return this.pages.bytes;
  }

  /** How many pictures are held now. */
  get heldCount(): number {
    return this.held.length;
  }

  /** A frame's walk begun. */
  begin(transparent: boolean): void {
    this.opaque = !transparent;
    this.within = 0;
    this.inBox = false;
    this.shown = 0;
    this.asked = 0;
    this.waiting.length = 0;
    this.walkBefore = this.walk;
    this.walk = ++walks;
    this.anew = this.generation !== this.view.keptGeneration;
    if (this.anew) {
      this.generation = this.view.keptGeneration;
      this.clear();
    }
  }

  /**
   * `o`, filtered or blended, met by the stage's walk under the transform at `places[from]`: a
   * picture of what is in it where there is one, else null, to be drawn as ever. One seen before
   * waits for its picture, `within` counted on, which the caller counts off once it is walked.
   */
  find(o: DisplayObject, places: Float64Array, from: number): Picture | null {
    const { view, key } = this;
    const frame = view.frames;
    const kept = o.inside as Inside | null;
    const n = insideOf(o, this.walk, kept !== null && this.known(kept));
    const holds = n.holds | beyond(o) | keyOf(n, o.filters, key);
    if ((holds & UNTOLD) !== 0 || (view.displayBitmaps !== null && followed(view, o))) {
      return null;
    }

    let asked = n.asked;
    if (asked === null) {
      asked = new Asked();
      n.asked = asked;
    }

    const at = asked.at;
    const since = asked.seenAt === frame - 1;
    const turned =
      at[0] !== places[from] ||
      at[1] !== places[from + 1] ||
      at[2] !== places[from + 2] ||
      at[3] !== places[from + 3];
    const moved = turned || at[4] !== places[from + 4] || at[5] !== places[from + 5];
    asked.frames = since ? asked.frames + 1 : 0;
    asked.unturned = turned || !since ? 0 : asked.unturned + 1;
    asked.unmoved = moved || !since ? 0 : asked.unmoved + 1;
    asked.seenAt = frame;
    for (let k = 0; k < 6; k++) {
      at[k] = places[from + k];
    }

    this.asked++;
    const filtered = o.filters.length > 0;
    const turns = (holds & (UNTURNED | TEXT)) === 0;
    let a = key[0];
    let b = key[1];
    const free = turns ? this.picture(a, b, at) : null;
    const still = filtered ? asked.unturned : asked.unmoved;
    // One never seen to turn, or first seen, is taken to be still.
    const exact = !turns || still >= STILL_FRAMES || still === asked.frames;
    let p: Picture | null = null;
    if (exact) {
      // Of its linear transform alone, and, unfiltered, of where in a pixel it lies.
      keyWith(key, at, 4);
      if (!filtered) {
        const scale = view.target.scale;
        const part = this.part;
        part[0] = fraction(at[4] * scale);
        part[1] = fraction(at[5] * scale);
        keyWith(key, part, 2);
      }

      a = key[0];
      b = key[1];
      p = this.picture(a, b, null);
    }

    // One of the art as it is on the screen first, then one turned.
    if (free !== null && (!exact || (free.refusedAt < 0 && (p === null || p.refusedAt >= 0)))) {
      p = free;
    }

    const same = since && asked.a === a && asked.b === b;
    asked.standing = same ? asked.standing + 1 : 0;
    if (!same) {
      this.changed(asked, a, b);
    }

    const served = filtered && asked.unturned >= asked.standing && !blends(o);
    const patience = served ? Math.max(asked.patience, KEPT_FRAMES) : asked.patience;
    const stands = asked.standing >= patience;
    asked.exact = exact;
    if (p !== null && p.refusedAt < 0) {
      this.show(p, o);
      // Seen as it is on the screen for long, from a picture of it turned: for one that is not.
      if (exact && !p.exact && !p.empty && stands && this.within === 0) {
        this.wait(o, asked, true);
      }

      return p;
    }

    // One in an object that waits is in that one's picture.
    if (this.within > 0 || (!stands && (same || !this.noted(a, b, asked)))) {
      return null;
    }

    if (this.wait(o, asked, stands)) {
      this.within++;
    }

    return null;
  }

  /** `asked` asks for another picture, of the key a b, than on the frame before. */
  private changed(asked: Asked, a: number, b: number): void {
    asked.a = a;
    asked.b = b;
    asked.gap = 0;
    const last = asked.last as Picture | null;
    if (last) {
      asked.patience =
        last.shown < SHOWN_LEAST ? Math.min(asked.patience * 2, STANDING_MOST) : STANDING_FRAMES;
      asked.last = null;
    }
  }

  /** `p` shown in place of `o` and all in it, which is as good as walked. */
  private show(p: Picture, o: DisplayObject): void {
    const frame = this.view.frames;
    if (this.view.checked && p.told !== told(o)) {
      throw new Error(`A kept picture shown of what it does not hold: ${p.told} for ${told(o)}`);
    }

    p.gap = Math.max(p.gap, frame - p.usedAt);
    p.usedAt = frame;
    p.shown++;
    if ((o.dirty & ~TRANSFORM) !== 0 || (o instanceof Container && o.descendantsDirty)) {
      syncHidden(o, false);
    }
  }

  /** `o` to have the picture it asked for drawn after the frame, unless none was had of late. */
  private wait(o: DisplayObject, asked: Asked, stands: boolean): boolean {
    const refused = this.picture(asked.a, asked.b, asked.exact ? null : asked.at);
    if (refused !== null && this.view.frames - refused.refusedAt < refused.refusedFor) {
      return false;
    }

    asked.stands = stands;
    if (asked.gap === 0) {
      asked.gap = STANDING_GAP;
    }

    this.waiting.push(o);
    return true;
  }

  /**
   * The same for a container that nothing filters or blends, and whose picture spares no layer but
   * only the walk of what is in it: asked for once that stood a few frames, if it is of several draws.
   */
  findStanding(o: Container, places: Float64Array, from: number): Picture | null {
    // At a sample a pixel, where the canvas's edges through a pixel's centre fall on the other side
    // of it than a texture's, which is not turned over as the canvas is.
    if (this.view.backend.samples <= 1) {
      return null;
    }

    const frame = this.view.frames;
    let n = o.inside as Inside | null;
    if (n === null) {
      n = new Inside();
      o.inside = n;
    }

    n.stood = n.stoodAt === frame - 1 ? n.stood + 1 : 0;
    n.stoodAt = frame;
    if (n.stood < PLAIN_FRAMES || insideOf(o, this.walk, this.known(n)).leaves < PLAIN_LEAVES) {
      return null;
    }

    return this.find(o, places, from);
  }

  /** Whether the flags tell all that changed in what `n` is of since it was made. */
  private known(n: Inside): boolean {
    return n.at === this.walkBefore && !this.anew;
  }

  /** Whether a key was seen before, noted as seen now, and how many frames ago, into `asked`. */
  private noted(a: number, b: number, asked: Asked): boolean {
    const i = a & (NOTED - 1);
    const frame = this.view.frames;
    const before = this.notes[i] === b;
    // In this very frame, by another object: how soon again nothing tells yet.
    asked.gap = before ? frame - this.notedAt[i] || STANDING_GAP : 0;
    this.notes[i] = b;
    this.notedAt[i] = frame;
    return before;
  }

  /** The picture of the key a b, one that shows it under `at` unless that is null. */
  private picture(a: number, b: number, at: Float64Array | null): Picture | null {
    for (let p = this.buckets[a & (BUCKETS - 1)]; p !== null; p = p.next) {
      if (
        p.a === a &&
        p.b === b &&
        (at === null || p.empty || p.refusedAt >= 0 || this.fits(p, at))
      ) {
        return p;
      }
    }

    return null;
  }

  /** Whether `p`'s picture, not an exact one, shows its object under `at`. */
  private fits(p: Picture, at: Float64Array): boolean {
    // How much it is stretched, most and least, from what it was drawn with to this one.
    const made = p.at;
    const scale = this.view.target.scale;
    const a = at[0] * made[MADE] + at[2] * made[MADE + 1];
    const b = at[1] * made[MADE] + at[3] * made[MADE + 1];
    const c = at[0] * made[MADE + 2] + at[2] * made[MADE + 3];
    const d = at[1] * made[MADE + 2] + at[3] * made[MADE + 3];
    const sum = (a * a + b * b + c * c + d * d) * scale * scale * 0.5;
    const area = (a * d - b * c) * scale * scale;
    const spread = Math.sqrt(Math.max(0, sum * sum - area * area));
    const most = Math.sqrt(sum + spread);
    const least = Math.sqrt(Math.max(0, sum - spread));
    if (!p.filtered) {
      return most <= GROWN && least >= SHRUNK;
    }

    const shown = made[SHOWN];
    return (
      most <= shown * FILTER_STRAY &&
      least >= shown / FILTER_STRAY &&
      most <= least * FILTER_STRETCH
    );
  }

  /** The transform `p`'s picture is drawn under, for an object under that at `places[at]`, into `moved`. */
  place(p: Picture, places: Float64Array, at: number, moved: Float64Array): void {
    const made = p.at;
    const ox = made[ORIGIN];
    const oy = made[ORIGIN + 1];
    const x = places[at + 4];
    const y = places[at + 5];
    if (p.exact) {
      const scale = this.view.target.scale;
      moved[0] = 1 / scale;
      moved[1] = 0;
      moved[2] = 0;
      moved[3] = 1 / scale;
      // Moved by whole pixels, the nearest: unsoftened, as a filter's kept output is moved.
      moved[4] = (Math.round(x * scale - made[SHOWN]) + ox) / scale;
      moved[5] = (Math.round(y * scale - made[SHOWN + 1]) + oy) / scale;
      return;
    }

    const a = places[at];
    const b = places[at + 1];
    const c = places[at + 2];
    const d = places[at + 3];
    moved[0] = a * made[MADE] + c * made[MADE + 1];
    moved[1] = b * made[MADE] + d * made[MADE + 1];
    moved[2] = a * made[MADE + 2] + c * made[MADE + 3];
    moved[3] = b * made[MADE + 2] + d * made[MADE + 3];
    moved[4] = x + moved[0] * ox + moved[2] * oy;
    moved[5] = y + moved[1] * ox + moved[3] * oy;
  }

  /** After a frame is drawn: the pictures it asked for, as many as there is time for. */
  make(): void {
    const waiting = this.waiting;
    this.credit = Math.min(CREDIT_MOST, this.credit + this.shown + CREDIT_FRAME);
    if (waiting.length > 0) {
      const start = drawClock();
      for (let i = 0; i < waiting.length && this.credit >= MAKE_COST; i++) {
        if (i > 0 && drawClock() - start > this.time) {
          break;
        }

        this.draw(waiting[i]);
      }

      waiting.length = 0;
    }

    if (this.view.frames % 64 === 0) {
      this.dropUnused();
    }
  }

  /** Every picture let go of, and the pages: for another scale or quality, or with a lost context. */
  clear(): void {
    for (let i = 0; i < this.held.length; i++) {
      this.forget(this.held[i]);
    }

    this.held.length = 0;
    this.unused.length = 0;
    this.unusedAt = -1;
    this.buckets.fill(null);
    this.pages.clear();
  }

  /** A picture of what is in `o` drawn, as it asked for one, unless one like it was meanwhile. */
  private draw(o: DisplayObject): void {
    const { view } = this;
    const frame = view.frames;
    const asked = (o.inside as Inside).asked as Asked;
    const { a, b, at, exact } = asked;
    const before = this.picture(a, b, exact ? null : at);
    if (before !== null) {
      if (before.refusedAt < 0) {
        return;
      }

      this.remove(before);
    }

    const p: Picture = {
      a,
      b,
      next: null,
      at: new Float64Array(8),
      exact,
      filtered: o.filters.length > 0,
      padding: filtersPadding(o.filters, view.target.scale),
      empty: false,
      refusedAt: -1,
      refusedFor: REFUSED_FRAMES,
      usedAt: frame,
      gap: asked.gap,
      shown: 0,
      cell: null,
      index: -1,
      geometry: null,
      told: view.checked ? told(o) : null,
    };
    const bucket = a & (BUCKETS - 1);
    p.next = this.buckets[bucket];
    this.buckets[bucket] = p;

    const found = planPicture(o, at, view.target.scale, exact);
    if (found === EMPTY) {
      p.empty = true;
      return;
    }

    if (found === REFUSED) {
      p.refusedAt = frame;
      return;
    }

    // The longer it has been there, the longer it is taken to stay, shown in every frame: what comes
    // round more seldom has no claim on the room of others until it has stayed for as long.
    const claimed = before === null ? 0 : before.gap - (frame - before.refusedAt);
    const gap = Math.max(1, asked.gap - asked.standing, claimed);
    const cell = this.take(planned.width, planned.height, gap);
    if (!cell) {
      p.gap = gap;
      p.refusedAt = frame;
      p.refusedFor = ROOM_FRAMES;
      return;
    }

    if (!drawPlanned(view, o, cell)) {
      this.pages.release(cell);
      p.refusedAt = frame;
      return;
    }

    this.made++;
    this.credit -= MAKE_COST;
    if (asked.stands) {
      asked.last = p;
    }

    p.cell = cell;
    p.index = this.held.length;
    this.held.push(p);
    const made = p.at;
    if (exact) {
      made[SHOWN] = planned.fx;
      made[SHOWN + 1] = planned.fy;
    } else {
      const inverse = 1 / (planned.a * planned.d - planned.b * planned.c);
      made[MADE] = planned.d * inverse;
      made[MADE + 1] = -planned.b * inverse;
      made[MADE + 2] = -planned.c * inverse;
      made[MADE + 3] = planned.a * inverse;
      made[SHOWN] = 1 / planned.larger;
    }

    const { left, top, width, height } = planned;
    made[ORIGIN] = left;
    made[ORIGIN + 1] = top;
    const u = cell.x;
    const v = cell.y;
    p.geometry = view.geometries.add({
      positions: Float32Array.of(0, 0, width, 0, width, height, 0, height),
      colors: Uint32Array.of(WHITE, WHITE, WHITE, WHITE),
      texels: Float32Array.of(u, v, u + width, v, u + width, v + height, u, v + height),
      indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
      flat: true,
    });
    // As long as its picture, which is shown again after any while (forget).
    view.geometries.idleFor(p.geometry.id, Number.POSITIVE_INFINITY);
  }

  /**
   * A cell of `width` by `height` for what comes round every `gap` frames: with no room left, in the
   * place of pictures that spare half the layers for their room or less, as they come round more
   * seldom or are larger. Not of any other: of a round of more than there is room for, each would
   * else be let go of just before it is shown again.
   */
  private take(width: number, height: number, gap: number): Cell | null {
    let cell = this.pages.take(width, height);
    if (cell) {
      return cell;
    }

    const frame = this.view.frames;
    if (this.unusedAt !== frame) {
      this.unusedAt = frame;
      this.unused = this.held.filter((p) => frame - p.usedAt > IDLE_FRAMES);
      this.unused.sort((p, q) => cost(p, frame) - cost(q, frame));
    }

    const most = Math.max(gap, IDLE_FRAMES) * width * height * 2;
    const unused = this.unused;
    while (!cell && unused.length > 0 && cost(unused[unused.length - 1], frame) > most) {
      this.remove(unused.pop() as Picture);
      this.evicted++;
      cell = this.pages.take(width, height);
    }

    return cell;
  }

  /** What was not shown for long let go of. */
  private dropUnused(): void {
    const before = this.view.frames - UNUSED_FRAMES;
    for (let i = 0; i < BUCKETS; i++) {
      let p = this.buckets[i];
      while (p !== null) {
        const next: Picture | null = p.next;
        if (p.usedAt < before) {
          this.remove(p);
        }

        p = next;
      }
    }
  }

  /** `p` let go of, with its cell. */
  private remove(p: Picture): void {
    const bucket = p.a & (BUCKETS - 1);
    let q = this.buckets[bucket];
    if (q === p) {
      this.buckets[bucket] = p.next;
    } else {
      while (q !== null && q.next !== p) {
        q = q.next;
      }

      if (q !== null) {
        q.next = p.next;
      }
    }

    if (p.cell) {
      this.pages.release(p.cell);
      this.forget(p);
      const last = this.held.pop() as Picture;
      if (last !== p) {
        last.index = p.index;
        this.held[p.index] = last;
      }
    }
  }

  private forget(p: Picture): void {
    if (p.geometry && this.view.geometries.alive(p.geometry)) {
      this.view.geometries.remove(p.geometry.id);
    }

    p.geometry = null;
    p.cell = null;
  }
}

/**
 * Whether a Bitmap in `o` shows a store that is drawn again at the display's resolution
 * (DisplayBitmaps), as only the stage draws it.
 */
function followed(view: RenderView, o: DisplayObject): boolean {
  if (o instanceof BitmapObject) {
    return o.store !== null && (view.displayBitmaps as DisplayBitmaps).follows(o.store);
  }

  const children = o instanceof Container ? o.children : [];
  for (let i = 0; i < children.length; i++) {
    if (followed(view, children[i])) {
      return true;
    }
  }

  return false;
}

/** Whether `o` is drawn onto what is below it by more than covering it. */
function blends(o: DisplayObject): boolean {
  return o.blendMode !== "normal" && o.blendMode !== "layer";
}

/** What keeping `p` costs for each time it is shown: its texels, for the frames between two. */
function cost(p: Picture, frame: number): number {
  const { width, height } = p.cell as Cell;
  return Math.max(p.gap, frame - p.usedAt) * width * height;
}

/** How far `n` is past a whole number, to the nearest 64th. */
function fraction(n: number): number {
  return (Math.round(n * 64) & 63) / 64;
}
