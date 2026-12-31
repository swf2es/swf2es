// Whether a point is in or on paths, as hit tests ask it: how often a fill's
// contours or a mesh's triangles run around it, and whether it is on a line.
// Each path keeps its box, and its flattening once a point was near it.
import type { Line } from "@swf2es/format";
import { flatten, type Path, pointsOf, type Stroke, windingAt } from "./shapes.js";

const TWIPS = 20;

/** How often `contours` run around (x, y), summed. */
export function turnsOf(contours: readonly Path[], x: number, y: number): number {
  let turns = 0;
  for (const contour of contours) {
    const box = boxOf(contour);
    if (near(box, x, y, 0)) {
      turns += windingAt(flatOf(contour, box).points, x, y);
    }
  }

  return turns;
}

/** Whether (x, y) is on the line as `stroke` draws it. */
export function onStroke({ line, paths }: Stroke, x: number, y: number): boolean {
  const half = Math.max(line.width / TWIPS, 1) / 2;
  for (const path of paths) {
    const box = boxOf(path);
    if (near(box, x, y, half) && nearPolyline(flatOf(path, box).points, x, y, half, line)) {
      return true;
    }
  }

  return false;
}

/**
 * How often the triangles, three points of `positions` each, run around
 * (x, y), summed; with `any` those of the first that does.
 */
export function meshTurns(positions: Float32Array, x: number, y: number, any = false): number {
  let turns = 0;
  const triangle = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < positions.length; i += 6) {
    for (let k = 0; k < 6; k++) {
      triangle[k] = positions[i + k];
    }

    turns += windingAt(triangle, x, y);
    if (any && turns !== 0) {
      break;
    }
  }

  return turns;
}

/** The box around a path, as of its length: a drawing's paths grow as lineTo adds to them. */
interface Box {
  length: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

/** A path as hit tests read it: its polygon, and the box around it. */
interface Flat extends Box {
  points: number[];
}

/**
 * Each path's box, kept as every hit test asks it of every shape under the
 * point's ancestors: its points' and control points', which hold its curves,
 * until a point is near it, then its flattening. A drawing redrawn on every
 * frame has new paths each time, most of them far from the pointer, which
 * were flattened for their box alone. One map for both: the look-up is a good
 * part of what a test of one thing standing still costs.
 */
const boxes = new WeakMap<Path, Box>();

/** The path's box: its flattening's where that was made, else its points' and control points'. */
function boxOf(path: Path): Box {
  const kept = boxes.get(path);
  if (kept && kept.length === path.length) {
    return kept;
  }

  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (let i = 0; i < path.length; ) {
    const end = i + 1 + pointsOf(path[i]) * 2;
    for (let k = i + 1; k < end; k += 2) {
      xMin = Math.min(xMin, path[k]);
      xMax = Math.max(xMax, path[k]);
      yMin = Math.min(yMin, path[k + 1]);
      yMax = Math.max(yMax, path[k + 1]);
    }

    i = end;
  }

  const box = { length: path.length, xMin, yMin, xMax, yMax };
  boxes.set(path, box);

  return box;
}

/** The path flattened: `box` itself where boxOf gave its flattening. */
function flatOf(path: Path, box: Box): Flat {
  return "points" in box ? (box as Flat) : flattened(path);
}

/** Whether (x, y) is within `half` of the box, as it must be to be in or on its path. */
function near(box: Box, x: number, y: number, half: number): boolean {
  // Negated, so a box made NaN by a drawing's NaN point rules nothing out:
  // the full test then skips only the NaN edges, as it did.
  return !(
    x < box.xMin - half ||
    x > box.xMax + half ||
    y < box.yMin - half ||
    y > box.yMax + half
  );
}

/** The path flattened, which its box is from then on. */
function flattened(path: Path): Flat {
  const points = flatten(path);
  let [xMin, yMin, xMax, yMax] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 2) {
    xMin = Math.min(xMin, points[i]);
    xMax = Math.max(xMax, points[i]);
    yMin = Math.min(yMin, points[i + 1]);
    yMax = Math.max(yMax, points[i + 1]);
  }

  const flat = {
    length: path.length,
    points,
    xMin,
    yMin,
    xMax,
    yMax,
  };
  boxes.set(path, flat);
  return flat;
}

/**
 * Whether (px, py) is within `half` of any segment of the polyline, as `line`
 * strokes it: its joints taken as round, and, where the polyline does not
 * close, a cap of its own past an end, none or square, in place of a round one.
 */
function nearPolyline(points: number[], px: number, py: number, half: number, line: Line): boolean {
  const last = points.length - 2;
  // Where a cap is other than round, the only one the plain distance gives.
  const capped =
    (line.startCap !== 0 || line.endCap !== 0) &&
    (points[0] !== points[last] || points[1] !== points[last + 1]);
  for (let i = 2; i <= last; i += 2) {
    const ax = points[i - 2];
    const ay = points[i - 1];
    const dx = points[i] - ax;
    const dy = points[i + 1] - ay;
    const length2 = dx * dx + dy * dy;
    const along = length2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / length2;
    let t = Math.max(0, Math.min(1, along));
    if (capped && t !== along) {
      const cap = along < 0 ? (i === 2 ? line.startCap : 0) : i === last ? line.endCap : 0;
      if (cap === 1) {
        continue;
      }

      // Square: the segment itself, on by half the width.
      if (cap === 2) {
        const past = half / Math.sqrt(length2);
        t = Math.max(-past, Math.min(1 + past, along));
      }
    }

    if (Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= half) {
      return true;
    }
  }

  return false;
}
