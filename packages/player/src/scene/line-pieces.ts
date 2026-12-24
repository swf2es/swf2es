// A layer's lines taken apart, where one geometry of them all will not do:
// a painted line has a texture of its own, and one that a script draws on
// from frame to frame is not stroked anew from its beginning for each
// segment, but kept in stretches of so many numbers, of which only the last
// changes. Lines of whole alpha are drawn one after another, their overlaps
// unseen. A translucent or painted line is one union however often it
// crosses itself, and libtess2 takes a third of a second over that of 2,000
// crossing segments, and ten seconds over 1,000 chords of a small square, to
// run out of memory: such a line (dear), whether it grows or not, is
// triangles that may overlap, as a mask, and one rectangle around them is
// drawn through it in the line's paint.
import type { Geometries, GeometryData, GeometryHandle } from "@swf2es/render";
import type { Path, ShapeLayer, Stroke } from "../display/shapes.js";
import type { LineBuilder } from "./fills.js";
import { crossOften } from "./line-crossings.js";
import type { LinePiece } from "./lines.js";
import { strokePart, vertexColor } from "./shapes.js";
import {
  commandAfter,
  type LineKey,
  type LinePlace,
  leads,
  overlaps,
  stretchStrokes,
  WHITE,
} from "./strokes.js";

/**
 * How many numbers of its paths a stretch of a line that grows takes, three
 * a segment, and the most a line has whose union is made: libtess2 takes a
 * millisecond over that of one that long that crosses itself now and then,
 * and a line of 2,000 segments is 19 of them. More than 32 paths of two
 * segments have, which end a layer (DRAWN_PIECES).
 */
export const STRETCH = 320;

/**
 * How many numbers go into one geometry of lines that do not grow: 5,000
 * segments or 3,000 curves. The builder has no room for 200,000 segments at
 * once, nor for 10,000 long curves.
 */
const WHOLE = 1 << 14;

/** Some of a layer's lines as one geometry: null for what draws nothing, undefined till it is built. */
interface Stretch {
  from: LinePlace;
  to: LinePlace;
  handle: GeometryHandle | null | undefined;
  vertices: number;
}

/** What is drawn at once: a stretch, or all those of a line drawn through them as a mask. */
interface Run {
  /** The stroke whose paint it has, but for lines of colours, whose vertices have theirs. */
  stroke: Stroke;
  stretches: Stretch[];
  masked: boolean;
  /** Through a mask, the rectangle around it, and its sides. */
  cover: GeometryHandle | null;
  box: [number, number, number, number];
}

/** Whether a stroke's paths are filled as one, and not each over the one before. */
function together(stroke: Stroke): boolean {
  return Boolean(stroke.triangles || stroke.path);
}

/** The numbers `paths` are of, or some past `most`. */
function numbersOf(paths: readonly Path[], most: number): number {
  let numbers = 0;
  for (let i = 0; i < paths.length && numbers <= most; i++) {
    numbers += paths[i].length;
  }

  return numbers;
}

/** Whether `layer` has a stroke long enough to be kept in stretches as it grows. */
export function longLines(layer: ShapeLayer): boolean {
  return layer.strokes.some(({ paths }) => numbersOf(paths, STRETCH) > STRETCH);
}

/** Whether `layer`'s lines are too many for one geometry. */
export function manyLines(layer: ShapeLayer): boolean {
  let left = WHOLE;
  for (let i = 0; i < layer.strokes.length && left >= 0; i++) {
    left -= numbersOf(layer.strokes[i].paths, left);
  }

  return left < 0;
}

/**
 * Whether the union of `stroke`'s path `path`, or of all its paths where
 * they are filled as one, is dear to make: long, or crossing itself often.
 * By its numbers alone, so that a line is drawn one way however it is seen.
 */
function dear(stroke: Stroke, path: number): boolean {
  const { paths } = stroke;
  return together(stroke)
    ? numbersOf(paths, STRETCH) > STRETCH || crossOften(paths, 0, paths.length)
    : paths[path].length > STRETCH || crossOften(paths, path, path + 1);
}

/** Whether `layer` has a line whose union is dear to make. */
export function dearLines(layer: ShapeLayer): boolean {
  return layer.strokes.some((stroke) =>
    together(stroke) ? dear(stroke, 0) : stroke.paths.some((_, path) => dear(stroke, path)),
  );
}

/**
 * The rectangle of `box` in the colour of `stroke`, a pixel past it, so that
 * no sample on a side falls between it and what it is drawn through.
 */
function rectangle([x0, y0, x1, y1]: Run["box"], { line, paint }: Stroke): GeometryData {
  const [left, top, right, bottom] = [x0 - 1, y0 - 1, x1 + 1, y1 + 1];
  const color = paint ? WHITE : vertexColor(line.color);
  return {
    positions: Float32Array.of(left, top, right, top, right, bottom, left, bottom),
    colors: Uint32Array.of(color, color, color, color),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
  };
}

/** A layer's lines through one transform in stretches, those before the last kept as it grows. */
export class LinePieces {
  private readonly runs: Run[] = [];
  /** The layer's version the stretches reach the end of. */
  private version = -1;
  /** The most numbers a stretch takes. */
  private most = WHOLE;
  /** What is drawn, in order. */
  pieces: LinePiece[] = [];
  /** The vertices its geometries hold. */
  vertices = 0;

  /** `refused` where the builder refused the lines whole (update). */
  constructor(
    private readonly geometries: Geometries,
    private readonly builder: LineBuilder,
    private readonly key: LineKey,
    private refused = false,
  ) {}

  /**
   * The pieces of `layer` as it is now, `growing` or not, what it gained
   * since the last call alone stroked, and what the geometries let go of.
   * Where the builder refuses a stretch, all again as it needs the least
   * room: in short ones, no union made. False where one was not built,
   * which a later frame may try again.
   */
  update(layer: ShapeLayer, growing: boolean): boolean {
    const version = layer.version ?? 0;
    if (this.version !== version) {
      this.most = growing || this.refused ? STRETCH : WHOLE;
      this.extend(layer);
      this.version = version;
    }

    this.pieces = [];
    this.vertices = 0;
    for (const run of this.runs) {
      for (const stretch of run.stretches) {
        const built = this.build(layer, run, stretch);
        if (built === undefined) {
          return false;
        }

        if (built === "refused" && !this.refused) {
          this.release();
          this.runs.length = 0;
          this.refused = true;
          this.version = -1;
          return this.update(layer, growing);
        }

        this.vertices += stretch.vertices;
      }

      if (run.masked) {
        this.cover(run);
      } else if (run.stretches[0].handle) {
        const paint = run.stroke.paint ?? null;
        const { handle } = run.stretches[0];
        this.pieces.push({ part: { paint, mesh: null }, handle, through: null });
      }
    }

    return true;
  }

  /** Its geometries let go of, those still kept. */
  release(): void {
    for (const run of this.runs) {
      this.releaseRun(run);
    }
  }

  private releaseRun(run: Run): void {
    this.remove(run.cover);
    for (const { handle } of run.stretches) {
      this.remove(handle);
    }
  }

  private remove(handle: GeometryHandle | null | undefined): void {
    if (handle && this.geometries.alive(handle)) {
      this.geometries.remove(handle.id);
    }
  }

  /**
   * The stretches brought to the end of `layer`, whose last alone may have
   * changed: a layer's strokes and paths are only ever added to, and a
   * path's closing line and its caps are in its last stretch. But a stroke
   * nothing was drawn with yet is put aside for the next, which may go with
   * those before it: their last stretch is then made again too.
   */
  private extend(layer: ShapeLayer): void {
    const { strokes } = layer;
    let from: LinePlace = { stroke: 0, path: 0, at: 0, lead: 0 };
    for (let aside = true; aside && this.runs.length > 0; ) {
      const last = this.runs[this.runs.length - 1];
      const open = last.stretches.pop() as Stretch;
      this.remove(open.handle);
      from = open.from;
      aside = strokes[from.stroke] !== last.stroke;
      if (last.stretches.length === 0) {
        this.releaseRun(last);
        this.runs.pop();
      }
    }

    while (from.stroke < strokes.length) {
      const stroke = strokes[from.stroke];
      if (from.path >= stroke.paths.length) {
        from = { stroke: from.stroke + 1, path: 0, at: 0, lead: 0 };
        continue;
      }

      from = this.stretch(strokes, from);
    }
  }

  /**
   * `stretch` built, if it was not or the geometries let go of it: true, or
   * "refused", which leaves it with no lines, or undefined as the builder
   * says (stretchStrokes).
   */
  private build(
    layer: ShapeLayer,
    { stroke, masked }: Run,
    stretch: Stretch,
  ): true | "refused" | undefined {
    const { from, to, handle } = stretch;
    if (handle === null || (handle && this.geometries.alive(handle))) {
      return true;
    }

    const data = stretchStrokes(layer, this.key, this.builder, from, to, masked);
    if (data === undefined) {
      return undefined;
    }

    const lines = data === "refused" ? null : data;
    const geometry = lines && !masked ? this.painted(lines, stroke) : lines;
    stretch.handle = geometry ? this.geometries.add(geometry) : null;
    stretch.vertices = geometry ? geometry.positions.length / 2 : 0;
    return data === "refused" ? data : true;
  }

  /** `data` textured by the paint of `stroke`, if it has one. */
  private painted(data: GeometryData, { paint }: Stroke): GeometryData | null {
    const { a, b, c, d } = this.key;
    return paint ? (strokePart(data, a, b, c, d, paint)?.geometry ?? null) : data;
  }

  /** A run drawn through its stretches as a mask: the rectangle around them, the same while they lie in it. */
  private cover(run: Run): void {
    const { stroke, stretches } = run;
    const through: GeometryHandle[] = [];
    const [x0, y0, x1, y1] = run.box;
    const box: Run["box"] = [
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const { handle } of stretches) {
      if (!handle) {
        continue;
      }

      through.push(handle);
      const at = handle.id * 4;
      const boxes = this.geometries.box;
      box[0] = Math.min(box[0], boxes[at]);
      box[1] = Math.min(box[1], boxes[at + 1]);
      box[2] = Math.max(box[2], boxes[at + 2]);
      box[3] = Math.max(box[3], boxes[at + 3]);
    }

    if (through.length === 0) {
      return;
    }

    const same = box[0] === x0 && box[1] === y0 && box[2] === x1 && box[3] === y1;
    if (!same || !run.cover || !this.geometries.alive(run.cover)) {
      this.remove(run.cover);
      run.box = box;
      const data = this.painted(rectangle(box, stroke), stroke);
      run.cover = data && this.geometries.add(data);
    }

    if (run.cover) {
      const part = { paint: stroke.paint ?? null, mesh: null };
      this.pieces.push({ part, handle: run.cover, through });
      this.vertices += 4;
    }
  }

  /** Whether path `path` of `stroke`, or all of them as one, is drawn through a mask. */
  private masked(stroke: Stroke, path: number): boolean {
    return !overlaps(stroke, this.key.opaque) && (this.refused || dear(stroke, path));
  }

  /** The next stretch, from `from`, in the run it goes on or one of its own: where it ends. */
  private stretch(strokes: readonly Stroke[], from: LinePlace): LinePlace {
    const stroke = strokes[from.stroke];
    // Past the start of what is a union only where it is drawn through a mask: any other is whole.
    const on =
      !overlaps(stroke, this.key.opaque) && (from.at > 0 || (together(stroke) && from.path > 0));
    const masked = on || this.masked(stroke, from.path);
    const to = masked ? this.along(stroke, from) : this.over(strokes, from);
    const stretch: Stretch = { from, to, handle: undefined, vertices: 0 };
    if (on) {
      this.runs[this.runs.length - 1].stretches.push(stretch);
    } else {
      this.runs.push({ stroke, stretches: [stretch], masked, cover: null, box: [0, 0, 0, 0] });
    }

    return to;
  }

  /** Where a stretch of a mask from `from` ends, within `stroke`, or its path where each is a union. */
  private along(stroke: Stroke, from: LinePlace): LinePlace {
    const { paths } = stroke;
    const end = together(stroke) ? paths.length : from.path + 1;
    let place = from;
    let left = this.most;
    while (place.path < end) {
      const path = paths[place.path];
      if (path.length - place.at > left) {
        return this.cut(path, place, left);
      }

      left -= path.length - place.at;
      place = { stroke: from.stroke, path: place.path + 1, at: 0, lead: 0 };
    }

    return place;
  }

  /**
   * Where a stretch from `from` ends of lines drawn one over another, those
   * of one paint, or of colours: before a line drawn through a mask, and cut
   * within none but one that may overlap itself.
   */
  private over(strokes: readonly Stroke[], from: LinePlace): LinePlace {
    const first = strokes[from.stroke];
    let place = from;
    let left = this.most;
    for (let k = from.stroke; k < strokes.length; k++) {
      const stroke = strokes[k];
      const { paths } = stroke;
      if (stroke !== first && (first.paint || stroke.paint)) {
        break;
      }

      const loose = overlaps(stroke, this.key.opaque);
      const one = !loose && together(stroke);
      while (place.path < paths.length) {
        const path = paths[place.path];
        const numbers = one ? numbersOf(paths, left) : path.length - place.at;
        if (!loose && this.masked(stroke, place.path)) {
          return place;
        }

        if (numbers > left) {
          return loose ? this.cut(path, place, left) : place;
        }

        left -= numbers;
        place = { stroke: k, path: one ? paths.length : place.path + 1, at: 0, lead: 0 };
      }

      place = { stroke: k + 1, path: 0, at: 0, lead: 0 };
    }

    return place;
  }

  /**
   * The place some `left` numbers on in `path` from `from`, a command at
   * least; `from` itself for a path not begun that fits in a stretch whole.
   */
  private cut(path: Path, from: LinePlace, left: number): LinePlace {
    let { at, lead } = from;
    if (at === 0 && path.length <= this.most) {
      return from;
    }

    const end = Math.min(path.length, at + Math.max(left, 1));
    while (at < end) {
      const next = commandAfter(path, at);
      if (at > 0 && leads(path, at, next, this.key)) {
        lead = at;
      }

      at = next;
    }

    return at < path.length
      ? { ...from, at, lead }
      : { stroke: from.stroke, path: from.path + 1, at: 0, lead: 0 };
  }
}
