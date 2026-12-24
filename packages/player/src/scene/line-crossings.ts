// How often a line crosses itself, for whether one shape is made of it
// (line-pieces.ts): libtess2's time over a line's outline grows with the
// square of its crossings, not with its length. Told from the path alone,
// so that a line is drawn the same way through every transform.
import { MOVE, type Path, pointsOf } from "../display/shapes.js";

/**
 * More crossings than this are many: libtess2 takes under a millisecond
 * over that many of straight lines and up to three of curves. The lines of
 * 782,000 SWF shapes measured, 8.7 million paths, cross themselves 32 times
 * at most, and nearly all of them never.
 */
const MANY = 32;

/** The fewest legs that may cross each other so often, each but the ones beside it. */
const LEAST_LEGS = 10;

/** The legs looked at, four numbers each: from where to where. */
let legs = new Float64Array(1024);

/**
 * Whether `paths` from `first` to before `end`, together, cross each other
 * and themselves many times, a curve taken as the legs of its control
 * points. Compares every two legs: for paths of a few hundred numbers.
 */
export function crossOften(paths: readonly Path[], first: number, end: number): boolean {
  const length = unpack(paths, first, end);
  if (length < LEAST_LEGS * 4) {
    return false;
  }

  let crossed = 0;
  for (let i = 0; i < length; i += 4) {
    const ax = legs[i];
    const ay = legs[i + 1];
    const bx = legs[i + 2];
    const by = legs[i + 3];
    const left = Math.min(ax, bx);
    const right = Math.max(ax, bx);
    const top = Math.min(ay, by);
    const bottom = Math.max(ay, by);
    for (let j = i + 4; j < length; j += 4) {
      const cx = legs[j];
      const cy = legs[j + 1];
      const dx = legs[j + 2];
      const dy = legs[j + 3];
      if (
        (cx <= left && dx <= left) ||
        (cx >= right && dx >= right) ||
        (cy <= top && dy <= top) ||
        (cy >= bottom && dy >= bottom)
      ) {
        continue;
      }

      // Each one's ends on either side of the other: two that meet at a point do not cross.
      const c = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const d = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
      const a = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
      const b = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
      if (c * d < 0 && a * b < 0 && ++crossed > MANY) {
        return true;
      }
    }
  }

  return false;
}

/** The legs of `paths` from `first` to before `end` put in `legs`: how many numbers they take. */
function unpack(paths: readonly Path[], first: number, end: number): number {
  let at = 0;
  for (let k = first; k < end; k++) {
    const path = paths[k];
    // Four a point at most, of two numbers each.
    if (at + 2 * path.length > legs.length) {
      const grown = new Float64Array(Math.max(at + 2 * path.length, 2 * legs.length));
      grown.set(legs);
      legs = grown;
    }

    let x = 0;
    let y = 0;
    for (let i = 0; i < path.length; ) {
      const command = path[i++];
      for (let points = pointsOf(command); points > 0; points--, i += 2) {
        const nx = path[i];
        const ny = path[i + 1];
        if (command !== MOVE) {
          legs[at++] = x;
          legs[at++] = y;
          legs[at++] = nx;
          legs[at++] = ny;
        }

        x = nx;
        y = ny;
      }
    }
  }

  return at;
}
