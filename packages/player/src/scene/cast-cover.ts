// What a filtered layer covers where a shadow, a bevel or a gradient filter
// is cast far from its object: what of the object and of its casts the
// target can show, not the filters' padding on every side of it, which is a
// texture of 16384 a side, a gigabyte, for a shadow cast 8000 from a square
// of 10.
import { BEVEL, BLUR, COLOR_MATRIX, GLOW, GRADIENT } from "@swf2es/render";

/** A filter cast further than this, in units of the target, has its layer cover what can show alone. */
const FAR_CAST = 512;

/** As far as a cast is taken to go, past every target: sums of it stay finite. */
const FURTHEST = 2 ** 25;

/** What castCover needs of a filter's pass: its kind and its values (@swf2es/render's filters.ts). */
interface CastPass {
  kind: number;
  values: Float32Array;
}

/**
 * How a pass moves what it reads: cast by x and y, and back by as much
 * too where `both`, blurred as far as blurX and blurY each way, in units.
 */
interface Cast {
  x: number;
  y: number;
  blurX: number;
  blurY: number;
  both: boolean;
}

/** How `pass` casts what it reads; null for one castCover knows nothing of. */
function castOf(pass: CastPass): Cast | null {
  const v = pass.values;
  switch (pass.kind) {
    case COLOR_MATRIX:
      return { x: 0, y: 0, blurX: 0, blurY: 0, both: false };
    case BLUR:
      return cast(v, 0, 0, false);
    case GLOW:
      return cast(v, v[9], v[10], false);
    case BEVEL:
      return cast(v, v[13], v[14], true);
    case GRADIENT:
      return cast(v, v[5], v[6], v[9] === 1);
    default:
      return null;
  }
}

function cast(v: Float32Array, x: number, y: number, both: boolean): Cast {
  // A run more than its quality asks for, as one done coarser reads further (blurShrink).
  const runs = ((v[2] + 1) * v[3]) / 2 || 0;
  return {
    x: within(x),
    y: within(y),
    blurX: within(v[0] * runs),
    blurY: within(v[1] * runs),
    both,
  };
}

function within(n: number): number {
  return Number.isNaN(n) ? 0 : Math.max(-FURTHEST, Math.min(FURTHEST, n));
}

/** Whether one of `passes` is cast so far that their layer covers what can show alone (castCover). */
export function castsFar(passes: readonly CastPass[]): boolean {
  let far = false;
  for (const pass of passes) {
    const c = castOf(pass);
    if (!c) {
      return false;
    }

    far ||= Math.max(Math.abs(c.x), Math.abs(c.y)) > FAR_CAST;
  }

  return far;
}

/** Whether one of `passes` reads where its input lies in the layer (filters.ts, Planned.box). */
export function readsPlace(passes: readonly CastPass[]): boolean {
  return passes.some((p) => p.kind === GRADIENT || p.kind === COLOR_MATRIX);
}

/** Least x and y, greatest x and y; nothing where a least is not under its greatest. */
export type Box = [number, number, number, number];

/** Clear pixels past what is drawn, which a read past the layer finds, clamped to its edge. */
const CLEAR = 2;

/** More parts of a picture than this are taken as one round them all. */
const MOST_PARTS = 16;

const isEmpty = (b: Box) => !(b[2] > b[0] && b[3] > b[1]);

function grown(b: Box, x: number, y: number): Box {
  return [b[0] - x, b[1] - y, b[2] + x, b[3] + y];
}

function moved(b: Box, x: number, y: number): Box {
  return [b[0] + x, b[1] + y, b[2] + x, b[3] + y];
}

function common(a: Box, b: Box): Box {
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

/** The box round `boxes`, those of nothing left out. */
function round(boxes: readonly Box[]): Box {
  const out: Box = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const b of boxes) {
    if (!isEmpty(b)) {
      out[0] = Math.min(out[0], b[0]);
      out[1] = Math.min(out[1], b[1]);
      out[2] = Math.max(out[2], b[2]);
      out[3] = Math.max(out[3], b[3]);
    }
  }

  return out;
}

/** What of a picture drawn in `parts` lies in `read`, CLEAR pixels round it. */
function partsIn(parts: readonly Box[], read: Box): Box {
  return round(parts.map((b) => common(grown(b, CLEAR, CLEAR), grown(read, CLEAR, CLEAR))));
}

/** A picture drawn in `parts`, of which a pass reads what lies in `read`. */
interface Read {
  parts: readonly Box[];
  read: Box;
}

/** A part of the picture that lies in the pixels at `side` of `cover` which reads past it are clamped to. */
function cutAt(cover: Box, side: number, { parts, read }: Read): Box | undefined {
  const edge: Box = [
    Math.min(Math.max(read[0], cover[0]), cover[2] - 1),
    Math.min(Math.max(read[1], cover[1]), cover[3] - 1),
    Math.max(Math.min(read[2], cover[2]), cover[0] + 1),
    Math.max(Math.min(read[3], cover[3]), cover[1] + 1),
  ];
  const across = side % 2;
  edge[across] = side < 2 ? cover[side] : cover[side] - 1;
  edge[across + 2] = edge[across] + 1;

  return parts.find((b) => !isEmpty(b) && !isEmpty(common(grown(b, 1, 1), edge)));
}

/**
 * `cover`, which holds what each of `reads` finds, grown so that what they
 * read past it, clamped to its edge, is clear as it is there: where a part
 * of the picture is cut by the edge they come to, the edge goes past it.
 * A read wholly past several sides needs one of them clear, the cheapest.
 */
function clearEdged(cover: Box, reads: readonly Read[]): Box {
  let out = cover;
  // Each turn moves a side past one of the parts, so there is a last.
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of reads) {
      const past = [r.read[0] < out[0], r.read[1] < out[1], r.read[2] > out[2], r.read[3] > out[3]];
      const wholly = [
        r.read[2] <= out[0],
        r.read[3] <= out[1],
        r.read[0] >= out[2],
        r.read[1] >= out[3],
      ];
      const beyond = wholly.includes(true);
      let best: Box | null = null;
      for (let side = 0; side < 4; side++) {
        if (!(beyond ? wholly : past)[side]) {
          continue;
        }

        const part = cutAt(out, side, r);
        if (!part) {
          if (beyond) {
            best = null;
            break;
          }

          continue;
        }

        const next: Box = [...out];
        next[side] = side < 2 ? part[side] - CLEAR : part[side] + CLEAR;
        best = best && sizeOf(best) <= sizeOf(next) ? best : next;
      }

      if (best) {
        out = best;
        grew = true;
      }
    }
  }

  return out;
}

const sizeOf = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);

/**
 * The box a layer of an object drawn over `area` covers for `passes`
 * (castsFar's) to draw what `shown` holds of what they make, all in the
 * pixels they run at, `resolution` of them a unit: null where none of it
 * lies there. `slack` is how far past `area`, and past its blurs and casts,
 * the filters may draw, as adl's whole pixels have them.
 *
 * Back from `shown`, each pass's reads say what of every picture on the
 * way matters; on from the object, where each pass draws says what of it
 * there is. The layer, one size for every picture, covers all that is both,
 * with clear edges where a pass reads past it (clearEdged).
 */
export function castCover(
  passes: readonly CastPass[],
  area: Box,
  shown: Box,
  resolution: number,
  slack: number,
): Box | null {
  const casts = passes.map((pass) => {
    const c = castOf(pass) as Cast;
    return {
      kind: pass.kind,
      x: c.x * resolution,
      y: c.y * resolution,
      blurX: c.blurX * resolution,
      blurY: c.blurY * resolution,
      both: c.both,
    };
  });
  type Step = (typeof casts)[number];
  // Where in its blurred input a pass reads what it draws in `out`.
  const castReads = (c: Step, out: Box) =>
    c.kind === COLOR_MATRIX
      ? []
      : c.both
        ? [moved(out, -c.x, -c.y), moved(out, c.x, c.y)]
        : [moved(out, -c.x, -c.y)];

  // What is read of the object, then of what each pass makes: at last, what shows.
  const reads: Box[] = [shown];
  for (let i = casts.length - 1; i >= 0; i--) {
    const c = casts[i];
    const blurs = castReads(c, reads[0]).map((b) => grown(b, c.blurX, c.blurY));
    reads.unshift(round([reads[0], ...blurs]));
  }

  let parts: Box[] = [grown(area, slack, slack)];
  const found: Read[] = [];
  for (let i = 0; i < casts.length; i++) {
    const c = casts[i];
    found.push({ parts, read: reads[i] });
    const blurred = parts.map((b) => grown(b, c.blurX, c.blurY));
    for (const read of castReads(c, reads[i + 1])) {
      found.push({ parts: blurred, read });
    }

    const cast = blurred.map((b) => grown(moved(b, c.x, c.y), slack, slack));
    if (c.both) {
      cast.push(...blurred.map((b) => grown(moved(b, -c.x, -c.y), slack, slack)));
    }

    parts = c.kind === COLOR_MATRIX ? parts : [...parts, ...cast];
    // A gradient's colour at 0 and a matrix's of a clear pixel fill the box round it all.
    if (c.kind === GRADIENT || c.kind === COLOR_MATRIX || parts.length > MOST_PARTS) {
      parts = [round(parts)];
    }
  }

  if (isEmpty(round(parts.map((b) => common(b, shown))))) {
    return null;
  }

  const held = round([partsIn(parts, shown), ...found.map((r) => partsIn(r.parts, r.read))]);
  const cover = clearEdged(held, found);
  return [Math.floor(cover[0]), Math.floor(cover[1]), Math.ceil(cover[2]), Math.ceil(cover[3])];
}
