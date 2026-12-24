// A shape layer's lines as the renderer of swf2es's own keeps them: stroked
// by the tessellator's line builder (strokes.ts) for each transform a layer
// is seen through, found again
// by a hash of the transform's numbers, and kept while the geometries keep
// them, within a budget of vertices for those not drawn lately. A layer
// with a line filled with a paint is kept in pieces (line-pieces.ts), and
// so is one of long lines that a script goes on drawing, of a line that is
// dear to make one shape of, or of too many for one geometry.
import { type Geometries, type GeometryHandle, IDLE_FRAMES } from "@swf2es/render";
import type { ShapeLayer } from "../display/shapes.js";
import { evenWidth, scalesEvenly } from "../display/stretch.js";
import { same } from "../display/value-lists.js";
import type { FillTessellator } from "./fills.js";
import { dearLines, LinePieces, longLines, manyLines } from "./line-pieces.js";
import type { PartPaint } from "./shapes.js";
import { type LineKey, layerStrokes } from "./strokes.js";

/**
 * The vertices kept lines may hold before those drawn neither this frame
 * nor the last go, the least lately drawn first: a layer seen through ever
 * new transforms, as a zoom shows it, would otherwise keep each for the
 * geometries' idle frames. Past it with nothing idle, it grows to half
 * again what is drawn, and comes back down as less is.
 */
const LINE_VERTICES = 1_000_000;

/**
 * How often, in frames, the kept lines are looked over whatever they hold:
 * those the geometries let go of, and those that stroked to nothing, add
 * no vertices that would bring the budget on.
 */
const SWEEP_FRAMES = 60;

/** The bits of a number, read as two ints, for mixHash. */
const hashFloat = new Float64Array(1);
const hashInts = new Int32Array(hashFloat.buffer);

/**
 * `h` mixed with the bits of `x`, zero's two signs alike and every NaN, as
 * same() takes them: in 31 bits, which V8 keeps as a small integer, where
 * half of all 32-bit hashes were boxed on every frame.
 */
function mixHash(h: number, x: number): number {
  hashFloat[0] = x === 0 ? 0 : Number.isNaN(x) ? Number.NaN : x;
  return Math.imul(Math.imul(h ^ hashInts[0], 0x9e3779b1) ^ hashInts[1], 0x85ebca6b) >> 1;
}

/**
 * A layer's lines as of its `version`: whether they all scale
 * both ways (scalesEvenly), what the layer brings to its object's settled
 * stretch (evenWidth), whether any of a colour is of whole alpha, whether
 * any is not, whether any is filled with a paint, whether they are long and
 * changed since they were first drawn, whether they are too many for one
 * geometry, and one of them dear to make (dearLines), null till asked; and
 * their entries by their key's hash.
 */
export interface LayerLines {
  version: number;
  even: boolean;
  width: number;
  whole: boolean;
  faint: boolean;
  painted: boolean;
  growing: boolean;
  many: boolean | null;
  dear: boolean | null;
  byHash: Map<number, LineEntry[]>;
}

/**
 * A part of a layer's lines in pieces, drawn in order: each run of lines of
 * colours, each line of a paint, textured (strokePart), and each stretch of
 * a line. Its paint, not its geometry, whose arrays the registry lets go of
 * once on the GPU.
 */
export interface LinePiece {
  part: PartPaint;
  handle: GeometryHandle;
  /** What the geometry, a rectangle around them, is drawn through as a mask: a dear line's stretches. */
  through: readonly GeometryHandle[] | null;
}

/** A layer's lines as drawn: their geometry, or null and their pieces, or none of either. */
export interface DrawnLines {
  readonly handle: GeometryHandle | null;
  readonly pieces: readonly LinePiece[] | null;
}

/** A layer's lines as stroked through its key, and the layer's version they were made for. */
interface LineEntry extends LineKey, DrawnLines {
  handle: GeometryHandle | null;
  pieces: LinePiece[] | null;
  /** What made the pieces, and keeps them for what the layer gains. */
  apart: LinePieces | null;
  version: number;
  /**
   * Its layer's lines and its key's hash there, which hold no layer; its
   * vertices, -1 once forgotten; and the frame it was last drawn.
   */
  within: LayerLines;
  hash: number;
  vertices: number;
  usedAt: number;
}

/** Each shape layer's lines, by the transform they are stroked through (take). */
export class LineCache {
  /**
   * Lines stroked anew and lines found stroked already, which the bench and the draw counts read.
   */
  readonly counts = { strokeContexts: 0, strokeReuses: 0 };
  private readonly byLayer = new WeakMap<ShapeLayer, LayerLines>();
  /** Every entry, and the vertices they hold. */
  private readonly entries: LineEntry[] = [];
  private vertices = 0;
  private limit: number;
  /** The frame the entries were last looked over. */
  private swept = 0;

  constructor(
    private readonly geometries: Geometries,
    private readonly tessellator: FillTessellator,
    private readonly budget = LINE_VERTICES,
  ) {
    this.limit = budget;
  }

  /** How many transforms' lines are kept, of every layer. */
  get kept(): number {
    return this.entries.length;
  }

  /** `layer`'s lines, what is known of them worked out again as the layer changes. */
  of(layer: ShapeLayer): LayerLines {
    const version = layer.version ?? 0;
    let lines = this.byLayer.get(layer);
    if (!lines) {
      lines = {
        version: -1,
        even: false,
        width: 0,
        whole: false,
        faint: false,
        painted: false,
        growing: false,
        many: null,
        dear: null,
        byHash: new Map(),
      };
      this.byLayer.set(layer, lines);
    }

    if (lines.version !== version) {
      lines.growing = lines.version >= 0 && longLines(layer);
      lines.version = version;
      lines.even = scalesEvenly(layer);
      lines.width = evenWidth(layer);
      lines.whole = false;
      lines.faint = false;
      lines.painted = false;
      lines.many = null;
      lines.dear = null;
      for (let i = 0; i < layer.strokes.length; i++) {
        const stroke = layer.strokes[i];
        if (stroke.paint) {
          lines.painted = true;
        } else if (stroke.line.color >>> 24 === 255) {
          lines.whole = true;
        } else {
          lines.faint = true;
        }
      }
    }

    return lines;
  }

  /**
   * `layer`'s lines through the linear transform `key[0]` to `key[3]` (a b
   * c d), at least `key[4]` (least) wide, drawn opaque or not: stroked
   * again for another transform, screen or version of the layer, the old
   * ones kept while drawn as the geometries keep them; null where they were
   * not built, which a later frame may try again. `layerLines`, where given,
   * is what `of` gave for the layer. The key's numbers come in a typed
   * array: passed one by one, each would be boxed on every frame of every
   * line.
   */
  take(
    layer: ShapeLayer,
    key: Float64Array,
    by: readonly number[] | null,
    drawnOpaque: boolean,
    layerLines?: LayerLines,
  ): DrawnLines | null {
    const a = key[0];
    const b = key[1];
    const c = key[2];
    const d = key[3];
    const least = key[4];
    const frame = this.geometries.frame;
    if (frame - this.swept >= SWEEP_FRAMES) {
      this.trim(frame);
    }

    const version = layer.version ?? 0;
    const lines = layerLines ?? this.of(layer);
    // Only a line of whole alpha draws otherwise when opaque (layerStrokes): a layer of none keeps
    // one geometry through a fade.
    const opaque = drawnOpaque && lines.whole;
    // Found by a hash of the key's numbers, compared as numbers: a layer seen by many instances
    // keeps a transform for each, and a key formatted on every frame cost more than drawing it.
    let hash = mixHash(mixHash(mixHash(mixHash(mixHash(opaque ? 1 : 0, a), b), c), d), least);
    if (by) {
      hash = mixHash(mixHash(mixHash(mixHash(hash, by[0]), by[1]), by[2]), by[3]);
    }

    let bucket = lines.byHash.get(hash);
    let known: LineEntry | null = null;
    for (let i = 0; bucket && i < bucket.length; i++) {
      const e = bucket[i];
      if (
        same(e.a, a) &&
        same(e.b, b) &&
        same(e.c, c) &&
        same(e.d, d) &&
        same(e.least, least) &&
        e.opaque === opaque &&
        (e.by === null
          ? by === null
          : by !== null &&
            same(e.by[0], by[0]) &&
            same(e.by[1], by[1]) &&
            same(e.by[2], by[2]) &&
            same(e.by[3], by[3]))
      ) {
        known = e;
        break;
      }
    }

    if (known && known.version === version && this.alive(known)) {
      known.usedAt = frame;
      this.counts.strokeReuses++;
      return known;
    }

    // What is kept of a layer in pieces stays, but for its last.
    let apart = this.inPieces(layer, lines, opaque)
      ? (known?.apart ?? this.pieces(key, by, opaque))
      : null;
    if (known && (!apart || known.apart !== apart)) {
      this.release(known);
    }

    this.counts.strokeContexts++;
    let handle: GeometryHandle | null = null;
    let vertices = 0;
    if (!apart) {
      const data = layerStrokes(layer, a, b, c, d, least, this.tessellator.lines, by, opaque);
      // Not built, as where no instance could be made: none kept, so that a later frame asks again.
      if (data === undefined) {
        return null;
      }

      if (data === "refused") {
        apart = this.pieces(key, by, opaque, true);
      } else if (data) {
        handle = this.geometries.add(data);
        vertices = data.positions.length / 2;
      }
    }

    if (apart) {
      // As for one geometry.
      if (!apart.update(layer, lines.growing)) {
        apart.release();
        return null;
      }

      vertices = apart.vertices;
    }

    const pieces = apart ? apart.pieces : null;
    if (known) {
      this.vertices += vertices - known.vertices;
      known.handle = handle;
      known.pieces = pieces;
      known.apart = apart;
      known.version = version;
      known.vertices = vertices;
      known.usedAt = frame;
    } else {
      if (!bucket) {
        bucket = [];
        lines.byHash.set(hash, bucket);
      }

      const entry: LineEntry = {
        a,
        b,
        c,
        d,
        least,
        by: by ? [by[0], by[1], by[2], by[3]] : null,
        opaque,
        handle,
        pieces,
        apart,
        version,
        within: lines,
        hash,
        vertices,
        usedAt: frame,
      };
      bucket.push(entry);
      this.entries.push(entry);
      this.vertices += vertices;
      known = entry;
    }

    if (this.vertices > this.limit) {
      this.trim(frame);
    }

    return known;
  }

  /**
   * Whether `layer`'s lines are kept in pieces, and not as one geometry:
   * painted, growing, too many, or one of them dear to make one shape of
   * where it may not overlap itself, not drawn `opaque` at whole alpha.
   */
  private inPieces(layer: ShapeLayer, lines: LayerLines, opaque: boolean): boolean {
    if (lines.painted || lines.growing) {
      return true;
    }

    lines.many ??= manyLines(layer);
    if (lines.many || (opaque && !lines.faint)) {
      return lines.many;
    }

    lines.dear ??= dearLines(layer);
    return lines.dear;
  }

  /** What makes the pieces of a layer through a key as take has it, `refused` as one geometry or not. */
  private pieces(
    key: Float64Array,
    by: readonly number[] | null,
    opaque: boolean,
    refused = false,
  ): LinePieces {
    const [a, b, c, d, least] = key;
    const own = { a, b, c, d, least, by: by ? by.slice(0, 4) : null, opaque };
    return new LinePieces(this.geometries, this.tessellator.lines, own, refused);
  }

  /** Whether `e` holds geometries. */
  private holds(e: LineEntry): boolean {
    return e.handle !== null || (e.pieces !== null && e.pieces.length > 0);
  }

  /** Whether every geometry `e` holds is kept still. */
  private alive(e: LineEntry): boolean {
    if (e.handle) {
      return this.geometries.alive(e.handle);
    }

    for (let i = 0; e.pieces && i < e.pieces.length; i++) {
      const { handle, through } = e.pieces[i];
      if (!this.geometries.alive(handle)) {
        return false;
      }

      for (let j = 0; through && j < through.length; j++) {
        if (!this.geometries.alive(through[j])) {
          return false;
        }
      }
    }

    return true;
  }

  /** The last frame `e` was drawn in: its geometries' last use, or its own for one of none. */
  private drawnIn(e: LineEntry): number {
    let drawn = e.usedAt;
    if (e.handle) {
      drawn = Math.max(drawn, this.geometries.usedIn(e.handle.id));
    }

    for (let i = 0; e.pieces && i < e.pieces.length; i++) {
      drawn = Math.max(drawn, this.geometries.usedIn(e.pieces[i].handle.id));
    }

    return drawn;
  }

  /** The geometries `e` holds let go of, those still kept. */
  private release(e: LineEntry): void {
    e.apart?.release();
    if (e.handle && this.geometries.alive(e.handle)) {
      this.geometries.remove(e.handle.id);
    }
  }

  /**
   * The kept lines looked over: those the geometries let go of, or that
   * stroked to nothing and went undrawn for their idle frames, forgotten;
   * then, past three quarters of the budget, those drawn neither in this
   * `frame` nor the last let go of, the least lately drawn first; the limit
   * set to half again what is left, the budget at least.
   */
  private trim(frame: number): void {
    this.swept = frame;
    const entries = this.entries;
    const most = (this.budget * 3) / 4;
    let kept = 0;
    for (const e of entries) {
      if (this.holds(e) ? this.alive(e) : frame - e.usedAt <= IDLE_FRAMES) {
        entries[kept++] = e;
      } else {
        // A piece of a painted layer's may be kept still where another was let go of.
        this.release(e);
        this.forget(e);
      }
    }

    entries.length = kept;
    if (this.vertices > most) {
      // Mid-walk, those drawn last frame may yet be drawn in this one. Drawn as the geometries
      // say, which a span taken from the frame before uses without taking its lines here.
      const idle: LineEntry[] = [];
      for (const e of entries) {
        e.usedAt = this.drawnIn(e);
        if (e.usedAt < frame - 1) {
          idle.push(e);
        }
      }

      idle.sort((x, y) => x.usedAt - y.usedAt);
      for (let i = 0; i < idle.length && this.vertices > most; i++) {
        this.release(idle[i]);
        this.forget(idle[i]);
      }

      kept = 0;
      for (const e of entries) {
        if (e.vertices >= 0) {
          entries[kept++] = e;
        }
      }

      entries.length = kept;
    }

    this.limit = Math.max(this.budget, this.vertices * 1.5);
  }

  /** `layer`'s lines let go of, as its drawing draws it no more: the next sweep forgets them. */
  drop(layer: ShapeLayer): void {
    for (const bucket of this.byLayer.get(layer)?.byHash.values() ?? []) {
      for (const e of bucket) {
        this.release(e);
      }
    }
  }

  /** Line entry `e` taken out of its layer's lines, its vertices no longer counted. */
  private forget(e: LineEntry): void {
    const bucket = e.within.byHash.get(e.hash);
    const at = bucket ? bucket.indexOf(e) : -1;
    if (bucket && at >= 0) {
      bucket.splice(at, 1);
      if (bucket.length === 0) {
        e.within.byHash.delete(e.hash);
      }
    }

    this.vertices -= e.vertices;
    e.vertices = -1;
  }
}
