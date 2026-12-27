// How finely a shape's curves are flattened (scene/fills.ts), by how large it
// is drawn: in steps, so that one that grows from frame to frame is
// tessellated again a few times on its whole way, not on every frame.
import type { Matrix } from "@swf2es/format";
import { FLATNESS } from "@swf2es/native/render";
import { CUBIC, CURVE, pointsOf, type ShapeLayer } from "../display/shapes.js";

/** How many times its size on the canvas a shape is drawn at with the chords of its own size. */
const OWN = 4;

/**
 * How many times larger again it is drawn with those of each step. Its
 * curves then stray at most OWN * FLATNESS from their place, a twelfth of a
 * pixel, where Flash's own stray up to a quarter. Steps of twice the size,
 * each with some 1.4 times the chords, take fewer triangles than half as
 * many steps of four times.
 */
const STEP = 2;

/** The finest step, for a shape drawn some 260,000 times its size: past it no more chords are made. */
export const FINEST = 16;

/** The most chords one curve is given, whatever it asks for (@swf2es/native, flatten.zig). */
const CURVE_CHORDS = 256;

/**
 * The chords past which a layer takes no finer step: 20 ms or so to
 * tessellate, once, where a drawing of thousands of curves shown at 100
 * times its size, most of it off the stage, would take seconds.
 */
const MOST_CHORDS = 16_384;

/**
 * The step for a shape placed by the linear transform (a b c d) where a
 * pixel of the canvas is `least` wide (RenderView.leastWidth): 0 up to
 * OWN canvas pixels to each of the shape's, whichever way it is stretched
 * the most, which is most of what is drawn.
 */
export function finenessOf(a: number, b: number, c: number, d: number, least: number): number {
  const along = a * a + b * b;
  const down = c * c + d * d;
  let limit = OWN * OWN * least * least;
  // No stretch squared is past the two axes' together. False for a NaN too.
  if (!(along + down > limit)) {
    return 0;
  }

  // The transform's larger singular value, squared.
  const half = (along - down) / 2;
  const slant = a * c + b * d;
  const most = (along + down) / 2 + Math.sqrt(half * half + slant * slant);
  let fine = 0;
  while (most > limit && fine < FINEST) {
    fine++;
    limit *= STEP * STEP;
  }

  return fine;
}

/** finenessOf for what `m` places within (a b c d), as a glyph is within its text. */
export function placedFineness(
  a: number,
  b: number,
  c: number,
  d: number,
  m: Matrix,
  least: number,
): number {
  return finenessOf(
    a * m.a + c * m.b,
    b * m.a + d * m.b,
    a * m.c + c * m.d,
    b * m.c + d * m.d,
    least,
  );
}

/** How far the chords of step `fine` may stray from their curve, in the shape's own pixels. */
export function flatnessOf(fine: number): number {
  return FLATNESS / STEP ** fine;
}

/**
 * The step `layer`'s curves are flattened at where `fine` is asked for: 0
 * where no edge is curved, as no step then changes anything, and a coarser
 * one where its chords would be more than MOST_CHORDS.
 */
export function stepOf(layer: ShapeLayer, fine: number): number {
  let step = fine;
  while (step > 0) {
    const chords = chordsOf(layer, flatnessOf(step));
    if (chords === 0) {
      return 0;
    }

    if (chords <= MOST_CHORDS) {
      break;
    }

    step--;
  }

  return step;
}

/** The chords the curves of `layer`'s fills take, as @swf2es/native flattens them. */
function chordsOf(layer: ShapeLayer, flatness: number): number {
  let chords = 0;
  for (const { contours } of layer.fills) {
    for (const path of contours) {
      let x = 0;
      let y = 0;
      for (let i = 0; i < path.length; ) {
        const command = path[i];
        const end = i + 2 * pointsOf(command);
        const [ax, ay] = [path[end - 1], path[end]];
        if (command === CURVE) {
          const bend = Math.hypot(x - 2 * path[i + 1] + ax, y - 2 * path[i + 2] + ay);
          chords += chordsFor(bend, flatness);
        } else if (command === CUBIC) {
          const bend = Math.max(
            Math.hypot(x - 2 * path[i + 1] + path[i + 3], y - 2 * path[i + 2] + path[i + 4]),
            Math.hypot(path[i + 1] - 2 * path[i + 3] + ax, path[i + 2] - 2 * path[i + 4] + ay),
          );
          chords += chordsFor(3 * bend, flatness);
        }

        x = ax;
        y = ay;
        i = end + 1;
      }
    }
  }

  return chords;
}

/** A curve's chords, which stray `bend` / 4n² from it at most. */
function chordsFor(bend: number, flatness: number): number {
  return Math.min(CURVE_CHORDS, Math.max(1, Math.ceil(Math.sqrt(bend / (4 * flatness)))));
}
