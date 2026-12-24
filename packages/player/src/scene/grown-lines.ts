// A layer's lines taken apart, so that a line a script draws on from frame
// to frame is not stroked anew from its beginning for each segment: kept in
// stretches of so many numbers, of which only the last changes. Stretches
// of whole alpha are drawn one after another, their overlaps unseen. A
// translucent or painted line is one union however often it crosses itself,
// and libtess2 takes a third of a second over that of 2,000 crossing
// segments: there the stretches, triangles that may overlap, are a mask,
// and one rectangle around them is drawn through it in the line's paint.
import type { Geometries, GeometryData, GeometryHandle } from "@swf2es/render";
import type { Path, ShapeLayer, Stroke } from "../display/shapes.js";
import type { LineBuilder } from "./fills.js";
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
 * How many numbers of its paths a stretch takes, three a segment. libtess2
 * takes a millisecond over the union of a line that long that crosses
 * itself, and a line of 2,000 segments is 19 of them. More than 32 paths of
 * two segments have, which end a layer (DRAWN_PIECES).
 */
export const STRETCH = 320;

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

/** Whether the paths of `stroke` are of more numbers than a stretch takes. */
function long({ paths }: Stroke): boolean {
  let numbers = 0;
  for (let i = 0; i < paths.length && numbers <= STRETCH; i++) {
    numbers += paths[i].length;
  }

  return numbers > STRETCH;
}

/** Whether `layer` has a stroke long enough to be kept in stretches as it grows. */
export function longLines(layer: ShapeLayer): boolean {
  return layer.strokes.some(long);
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
export class GrownLines {
  private readonly runs: Run[] = [];
  /** The layer's version the stretches reach the end of. */
  private version = -1;
  /** What is drawn, in order. */
  pieces: LinePiece[] = [];
  /** The vertices its geometries hold. */
  vertices = 0;

  constructor(
    private readonly geometries: Geometries,
    private readonly builder: LineBuilder,
    private readonly key: LineKey,
  ) {}

  /**
   * The pieces of `layer` as it is now, what it gained since the last call
   * alone stroked, and what the geometries let go of. False where a stretch
   * was not built, which a later frame may try again.
   */
  update(layer: ShapeLayer): boolean {
    const version = layer.version ?? 0;
    if (this.version !== version) {
      this.extend(layer);
      this.version = version;
    }

    this.pieces = [];
    this.vertices = 0;
    for (const run of this.runs) {
      for (const stretch of run.stretches) {
        if (!this.build(layer, run, stretch)) {
          return false;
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
   * path's closing line and its caps are in its last stretch.
   */
  private extend(layer: ShapeLayer): void {
    const { strokes } = layer;
    let from: LinePlace = { stroke: 0, path: 0, at: 0, lead: 0 };
    const last = this.runs[this.runs.length - 1];
    const open = last?.stretches.pop();
    if (last && open) {
      this.remove(open.handle);
      from = open.from;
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

  /** Whether `stretch` is built, now if it was not or the geometries let go of it. */
  private build(layer: ShapeLayer, { stroke, masked }: Run, stretch: Stretch): boolean {
    const { from, to, handle } = stretch;
    if (handle === null || (handle && this.geometries.alive(handle))) {
      return true;
    }

    const data = stretchStrokes(layer, this.key, this.builder, from, to, masked);
    if (data === undefined) {
      return false;
    }

    const geometry = data && !masked ? this.painted(data, stroke) : data;
    stretch.handle = geometry ? this.geometries.add(geometry) : null;
    stretch.vertices = geometry ? geometry.positions.length / 2 : 0;
    return true;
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

  /** The next stretch, from `from`, in the run it goes on or one of its own: where it ends. */
  private stretch(strokes: readonly Stroke[], from: LinePlace): LinePlace {
    const stroke = strokes[from.stroke];
    const one = together(stroke);
    const over = overlaps(stroke, this.key.opaque);
    // Past its start only where its line is drawn through a mask: any other's paths are whole.
    const on = !over && (from.at > 0 || (one && from.path > 0));
    const masked = on || (!over && (one ? long(stroke) : stroke.paths[from.path].length > STRETCH));
    const to =
      over || masked
        ? this.reach(strokes, from, over ? null : one ? "stroke" : "path")
        : this.outlines(strokes, from);
    const stretch: Stretch = { from, to, handle: undefined, vertices: 0 };
    if (on) {
      this.runs[this.runs.length - 1].stretches.push(stretch);
    } else {
      this.runs.push({ stroke, stretches: [stretch], masked, cover: null, box: [0, 0, 0, 0] });
    }

    return to;
  }

  /**
   * Where STRETCH numbers from `from` end, a path longer than that cut:
   * within its path, or its stroke, or, null, while the lines may overlap.
   */
  private reach(
    strokes: readonly Stroke[],
    from: LinePlace,
    within: "path" | "stroke" | null,
  ): LinePlace {
    let { stroke, path, at, lead } = from;
    let left = STRETCH;
    while (stroke < strokes.length && (stroke === from.stroke || !within)) {
      const { paths } = strokes[stroke];
      if (stroke !== from.stroke && !overlaps(strokes[stroke], this.key.opaque)) {
        break;
      }

      for (; path < paths.length; path++) {
        const p = paths[path];
        if (within === "path" && path !== from.path) {
          return { stroke, path, at: 0, lead: 0 };
        }

        if (p.length - at > left) {
          return at === 0 && p.length <= STRETCH
            ? { stroke, path, at: 0, lead: 0 }
            : this.cut(p, { stroke, path, at, lead }, left);
        }

        left -= p.length - at;
        at = 0;
        lead = 0;
      }

      stroke++;
      path = 0;
    }

    return { stroke, path: 0, at: 0, lead: 0 };
  }

  /** The place some `left` numbers on in `path` from `from`, a command at least. */
  private cut(path: Path, from: LinePlace, left: number): LinePlace {
    let { at, lead } = from;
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

  /** Where some STRETCH numbers of lines short enough to be outlined end from `from`, those of one paint. */
  private outlines(strokes: readonly Stroke[], from: LinePlace): LinePlace {
    let { stroke, path } = from;
    let left = STRETCH;
    const first = strokes[stroke];
    for (; stroke < strokes.length; stroke++) {
      const own = strokes[stroke];
      const { paths, paint } = own;
      if (own !== first && (first.paint || paint || overlaps(own, this.key.opaque))) {
        break;
      }

      const one = together(own);
      for (; path < paths.length; path++) {
        if (one ? path === 0 && long(own) : paths[path].length > left) {
          return { stroke, path, at: 0, lead: 0 };
        }

        left -= paths[path].length;
      }

      path = 0;
      if (left <= 0) {
        stroke++;
        break;
      }
    }

    return { stroke, path: 0, at: 0, lead: 0 };
  }
}
