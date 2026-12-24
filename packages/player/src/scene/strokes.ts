// A shape layer's lines as a geometry of the renderer's, stroked as Flash
// strokes them, by @swf2es/native's line builder (strokes.zig) in one call:
// in the stage's axes, at one width all along, never under a pixel of the
// screen (strokeWidth), each line's path outlined and its outline filled
// non-zero, so that where it overlaps itself it is drawn once. A line drawn
// at whole alpha, where an overlap shows nothing, is triangles along its
// path instead, with no tessellator. Here the layer is packed as
// strokes.zig reads it. A line filled with a paint is built white, to be
// textured (scene/shapes.ts, strokePart). A line a script goes on drawing
// is built a stretch at a time (stretchStrokes, scene/line-pieces.ts).
import type { Line } from "@swf2es/format";
import type { GeometryData } from "@swf2es/render";
import {
  type Close,
  LINE,
  MOVE,
  type Path,
  pointsOf,
  type ShapeLayer,
  type Stroke,
} from "../display/shapes.js";
import type { LineBuilder } from "./fills.js";
import { vertexColor } from "./shapes.js";

/**
 * How far, in pixels of the screen, a line's flattened curves and its
 * round joins' and caps' chords may stray from the curve: a tenth of one,
 * where the fills' finer flatness made strokes several times the
 * triangles, which a software rasteriser pays for; a
 * quarter shows on the references' curved lines. A 9-slice's lines take
 * half that, as its small rounded corners, which Flash draws as exact
 * curves, show a tenth.
 */
const STROKE_FLATNESS = 0.1;

/** The colour a painted line is built in, for its paint to texture. */
export const WHITE = 0xffffffff;

/**
 * A line's width on the stage through the linear transform (a b c d): its
 * own width scaled as its scale mode allows, never under `least`, a pixel
 * of the screen, which is also a hairline's.
 */
export function strokeWidth(
  line: Line,
  a: number,
  b: number,
  c: number,
  d: number,
  least: number,
): number {
  const sx = Math.abs(a + c);
  const sy = Math.abs(b + d);
  const scale = line.noHScale
    ? line.noVScale
      ? 1
      : sy
    : line.noVScale
      ? sx
      : Math.sqrt((sx * sx + sy * sy) / 2);
  return Math.max(least, (line.width / 20) * scale);
}

/** The cap of none, of Flash's three. */
const BUTT = 1;

/**
 * A line's flags in the input: drawn as triangles that may overlap; its
 * paths' outlines filled as one; and its path a stretch of a longer one,
 * which does not close where it comes back to its first point.
 */
const OVERLAPS = 1;
const TOGETHER = 2;
const STRETCH = 4;

/**
 * The transform a layer's lines are stroked through (a b c d); the least
 * they are wide; what makes them as wide as they are in its stead, a
 * 9-slice's line space, or null; and whether those of whole alpha may
 * overlap themselves.
 */
export interface LineKey {
  a: number;
  b: number;
  c: number;
  d: number;
  least: number;
  by: readonly number[] | null;
  opaque: boolean;
}

/**
 * A place in a layer's lines: before command `at` of path `path` of stroke
 * `stroke`, by its index in the path, 0 for all of it. A line on from there
 * joins command `lead` (its index too), the last before it that leads
 * anywhere, or 0 where none does.
 */
export interface LinePlace {
  stroke: number;
  path: number;
  at: number;
  lead: number;
}

/**
 * What the builder made of lines: their geometry, or null for lines that
 * draw nothing; "refused" where it could not, past its memory or for a
 * position not a number; undefined where it had no instance, or unwound
 * again, which a later frame may try again.
 */
export type BuiltLines = GeometryData | null | "refused" | undefined;

/** Whether a stroke is drawn as triangles that may overlap: unseen, at whole alpha. */
export function overlaps({ line, paint }: Stroke, opaque: boolean): boolean {
  return opaque && !paint && line.color >>> 24 === 255;
}

/**
 * `layer`'s lines, those from `from` to before `to`, through the linear
 * transform (a b c d), at least `least` wide, as wide as `by` makes them (a
 * 9-slice's line space) or null, built by `builder`; those of whole alpha as
 * triangles that may overlap where `opaque`.
 */
export function layerStrokes(
  layer: ShapeLayer,
  a: number,
  b: number,
  c: number,
  d: number,
  least: number,
  builder: LineBuilder,
  by: readonly number[] | null = null,
  opaque = false,
  from = 0,
  to = layer.strokes.length,
): BuiltLines {
  return stretchStrokes(
    layer,
    { a, b, c, d, least, by, opaque },
    builder,
    { stroke: from, path: 0, at: 0, lead: 0 },
    { stroke: to, path: 0, at: 0, lead: 0 },
  );
}

/**
 * As layerStrokes, `layer`'s lines from one place to before another,
 * `overlapping` all as triangles that may overlap, for a mask. What a path
 * cut at a place covers is what its stretches do: each begins with the
 * command before it, for the join between them, and none has a cap where it
 * is cut. The last has the path's ends, both of them, or the join where it
 * closes, so that no stretch but the last changes as the path goes on.
 */
export function stretchStrokes(
  layer: ShapeLayer,
  key: LineKey,
  builder: LineBuilder,
  from: LinePlace,
  to: LinePlace,
  overlapping = false,
): BuiltLines {
  // Seen through a transform that collapses the plane, lines cover nothing.
  if (key.a * key.d - key.b * key.c === 0) {
    return null;
  }

  const built = build(layer, key, builder, from, to, overlapping);
  // Once more where libtess2 trapped: the builder's next instance fills the outlines by the bands.
  return built === undefined && builder.unwound
    ? build(layer, key, builder, from, to, overlapping)
    : built;
}

/** Whether the command of `path` at `at`, up to `next`, leads anywhere through `key`, as the builder tells. */
export function leads(path: Path, at: number, next: number, { a, b, c, d }: LineKey): boolean {
  const x = a * path[at - 2] + c * path[at - 1];
  const y = b * path[at - 2] + d * path[at - 1];
  for (let i = at + 1; i < next; i += 2) {
    if (a * path[i] + c * path[i + 1] !== x || b * path[i] + d * path[i + 1] !== y) {
      return true;
    }
  }

  return false;
}

/** The index after the command of `path` at `at`. */
export function commandAfter(path: Path, at: number): number {
  return at + 1 + 2 * pointsOf(path[at]);
}

/** The index after the first command of `path` that leads anywhere through `key`, or its length. */
function firstLead(path: Path, key: LineKey): number {
  let at = commandAfter(path, 0);
  while (at < path.length) {
    const next = commandAfter(path, at);
    if (leads(path, at, next, key)) {
      return next;
    }

    at = next;
  }

  return path.length;
}

/** The numbers a line has in the input before its paths, and a path before its commands. */
const LINE_HEAD = 7;
const PATH_HEAD = 2;

/** Lines packed into the builder's input, as strokes.zig reads them. */
class Packed {
  /** Where the next number goes, after the transform and what is said of them all. */
  private at = 6;
  private lines = 0;
  /** Where the line paths go in begins, and whether whole ones may, as it has the stroke's own caps. */
  private head = 0;
  private open = false;

  constructor(
    private readonly input: Float64Array,
    private readonly key: LineKey,
    private readonly overlapping: boolean,
  ) {}

  /** The next stroke: a line of its own, though it be as the last. */
  stroke(): void {
    this.open = false;
  }

  /** A line as `stroke`'s, no paths in it yet, `stretch` where one is to be cut; its caps `stroke`'s or butt. */
  private line(stroke: Stroke, startCap: boolean, endCap: boolean, stretch: boolean): void {
    const { line, triangles, path: joined, paint } = stroke;
    const { input, at } = this;
    const { a, b, c, d, least, by, opaque } = this.key;
    // Codes a SWF reserves draw round.
    const cap = line.startCap <= 2 ? line.startCap : 0;
    this.head = at;
    this.open = !stretch;
    input[at] = by
      ? strokeWidth(line, by[0], by[1], by[2], by[3], least) / 2
      : strokeWidth(line, a, b, c, d, least) / 2;
    input[at + 1] = (startCap ? cap : BUTT) + 3 * (endCap ? cap : BUTT);
    input[at + 2] = line.join <= 2 ? line.join : 0;
    input[at + 3] = Math.max(1, line.miterLimit);
    // A painted line white, for its paint to texture, and drawn once where it overlaps, as its
    // paint may be translucent.
    input[at + 4] = paint ? WHITE : vertexColor(line.color);
    input[at + 5] =
      (this.overlapping || overlaps(stroke, opaque) ? OVERLAPS : 0) |
      (triangles || joined ? TOGETHER : 0) |
      (stretch ? STRETCH : 0);
    input[at + 6] = 0;
    this.at += LINE_HEAD;
    this.lines++;
  }

  /** A path of the last line's, `length` numbers to follow. */
  private path(home: boolean, length: number): void {
    this.input[this.head + 6]++;
    this.input[this.at] = home ? 1 : 0;
    this.input[this.at + 1] = length;
    this.at += PATH_HEAD;
  }

  private point(command: number, x: number, y: number): void {
    this.input[this.at] = command;
    this.input[this.at + 1] = x;
    this.input[this.at + 2] = y;
    this.at += 3;
  }

  private commands(path: Path, from: number, to: number): void {
    const { input } = this;
    let { at } = this;
    for (let i = from; i < to; i++) {
      input[at++] = path[i];
    }

    this.at = at;
  }

  /** All of `path` of `stroke`, closed `home`, or by a line to where `close` says. */
  whole(stroke: Stroke, path: Path, home: boolean, close: Close | null): void {
    if (!this.open) {
      this.line(stroke, true, true, false);
    }

    this.path(home, path.length + (close ? 3 : 0));
    this.input.set(path, this.at);
    this.at += path.length;
    if (close) {
      this.point(LINE, close.x, close.y);
    }
  }

  /** `path` of `stroke` from command `lead` to before command `to`, both ends of it cut. */
  cut(stroke: Stroke, path: Path, lead: number, to: number): void {
    this.line(stroke, false, false, true);
    const from = Math.max(lead, 3);
    this.path(false, 3 + to - from);
    this.point(MOVE, path[from - 2], path[from - 1]);
    this.commands(path, from, to);
  }

  /**
   * `path` of `stroke` on from command `lead` to its end, closed as whole
   * says: over its start then, for the join there, else with its caps, the
   * one at its start on its first command that leads anywhere.
   */
  tail(stroke: Stroke, path: Path, lead: number, home: boolean, close: Close | null): void {
    const { a, b, c, d } = this.key;
    const first = firstLead(path, this.key);
    const [x, y] = [path[1], path[2]];
    const [ex, ey] = close ? [close.x, close.y] : [path[path.length - 2], path[path.length - 1]];
    const closed = home || (a * ex + c * ey === a * x + c * y && b * ex + d * ey === b * x + d * y);
    const length = path.length - lead + (close ? 3 : 0);
    this.line(stroke, false, !closed, true);
    this.path(false, 3 + length + (closed ? first : 0));
    this.point(MOVE, path[lead - 2], path[lead - 1]);
    this.commands(path, lead, path.length);
    if (close) {
      this.point(LINE, close.x, close.y);
    }

    if (closed) {
      this.point(LINE, x, y);
      this.commands(path, 3, first);
      return;
    }

    this.line(stroke, true, false, true);
    this.path(false, first);
    this.commands(path, 0, first);
  }

  /** What is packed, built by `builder`. */
  build(builder: LineBuilder): GeometryData | null | undefined {
    const { input, key } = this;
    input[0] = key.a;
    input[1] = key.b;
    input[2] = key.c;
    input[3] = key.d;
    // `least` is a pixel of the screen, in the stage's pixels the lines are drawn in.
    input[4] = (key.by ? STROKE_FLATNESS / 2 : STROKE_FLATNESS) * key.least;
    input[5] = this.lines;
    return builder.build(this.at);
  }
}

/** The lines packed into the builder's input and built, undefined where it unwound this once. */
function build(
  layer: ShapeLayer,
  key: LineKey,
  builder: LineBuilder,
  from: LinePlace,
  to: LinePlace,
  overlapping: boolean,
): BuiltLines {
  const strokes = layer.strokes;
  const end = to.path > 0 || to.at > 0 ? to.stroke + 1 : to.stroke;
  let size = 6;
  for (let s = from.stroke; s < end; s++) {
    const { paths } = strokes[s];
    const last = s === to.stroke ? to.path : paths.length;
    size += LINE_HEAD;
    for (let i = s === from.stroke ? from.path : 0; i < last; i++) {
      size += PATH_HEAD + paths[i].length + 3;
    }
  }

  const begun = from.lead > 0 ? strokes[from.stroke].paths[from.path] : null;
  const cutIn = begun !== null && from.stroke === to.stroke && from.path === to.path;
  if (begun && !cutIn) {
    // Counted as whole: without what is before its lead, and with its start again (tail).
    size += 2 * LINE_HEAD + PATH_HEAD + 6 + firstLead(begun, key) - from.lead;
  }

  if (to.at > 0) {
    size += LINE_HEAD + PATH_HEAD + 3 + to.at - (cutIn ? from.lead : 0);
  }

  const input = builder.input(size);
  if (!input) {
    return undefined;
  }

  const packed = new Packed(input, key, overlapping);
  for (let s = from.stroke; s < end; s++) {
    const stroke = strokes[s];
    const { paths, closes, triangles } = stroke;
    packed.stroke();
    // Each path as strokePaths gives it.
    const first = s === from.stroke ? from.path : 0;
    const last = s === to.stroke ? to.path : paths.length;
    let next = 0;
    while (closes && next < closes.length && closes[next].at < first) {
      next++;
    }

    for (let i = first; i < last; i++) {
      const path = paths[i];
      const close = closes?.[next]?.at === i ? closes[next++] : null;
      const home = Boolean(triangles) || (close?.x === path[1] && close.y === path[2]);
      const extra = home ? null : close;
      if (path === begun) {
        packed.tail(stroke, path, from.lead, home, extra);
      } else {
        packed.whole(stroke, path, home, extra);
      }
    }

    if (s === to.stroke && to.at > 0) {
      packed.cut(stroke, paths[last], cutIn ? from.lead : 0, to.at);
    }
  }

  const built = packed.build(builder);
  return built === undefined && !builder.unwound ? "refused" : built;
}
