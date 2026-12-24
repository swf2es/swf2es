// AS3's Math.sin and Math.cos for the engines whose own always give the
// nearest double and are slow at it: Chrome 159's take 27 to 30 ns a call
// whatever the angle, against 13 to 14 here, and were over half the frame of a
// script that turns 20,000 sprites. A result here is within 0.52 of a unit in
// its last place: the nearest double but for one in 500 or so. AIR's miss it
// once in 30, as do those of Firefox and node 24, which are kept: they are
// quicker than these, or about as quick, at the angles of a turn or two.
//
// An angle is k steps of pi / 64 and what is left, r, at most half a step.
// The step's sine and cosine are in a table, r's are short polynomials, and
// sin(a + r) = sin a cos r + cos a sin r gives the angle's, without a branch
// for a processor to guess wrong.

import type { Value } from "../descriptors.js";
import type { Natives } from "./define.js";

/**
 * Angles and their nearest sines, all but half way between two doubles, to
 * 1 / 40,000 of a unit in the last place. The quick engines give the other
 * double for each, and one that rounds only nearly right would for half.
 */
const SINES = [
  [40.6061, 0.23245833464837692],
  [60.7367, -0.8656461703459793],
  [13.8614, 0.9622166540788136],
  [93.6421, -0.5693209236234839],
  [13.0576, 0.4717102595953599],
  [37.0194, -0.6285689349542015],
  [10.8774, -0.9930255411707344],
  [98.7669, -0.9813816885848553],
];

/** The same for cosines. */
const COSINES = [
  [91.6783, -0.8407588291972538],
  [81.2291, 0.8994403703826642],
  [71.1425, -0.4409575726620332],
  [71.6911, -0.8443041581173448],
  [8.9781, -0.9018871036255692],
  [36.3683, 0.23768755484397955],
  [55.7285, 0.6820985372880725],
  [20.9434, -0.49952272339414133],
];

/** sin(k pi / 64) for k from 0 to 32, each as its nearest double and what that leaves. */
// biome-ignore format: a row for each step
const QUARTER = [
  0, 0,
  0.049067674327418015, -6.79610372051828e-19,
  0.0980171403295606, -1.634582362244256e-18,
  0.14673047445536175, 3.726947147046568e-18,
  0.19509032201612828, -7.991079068461731e-18,
  0.2429801799032639, -8.751431529719663e-18,
  0.2902846772544624, -1.892797870777425e-17,
  0.33688985339222005, -4.200094003347509e-19,
  0.3826834323650898, -1.0050772696461588e-17,
  0.4275550934302821, 9.411189816295473e-18,
  0.47139673682599764, 6.516678136069013e-18,
  0.5141027441932218, -4.5712707523615624e-17,
  0.5555702330196022, 4.709410940561677e-17,
  0.5956993044924334, -1.3438641936579467e-17,
  0.6343932841636455, 1.0420901929280035e-17,
  0.6715589548470184, -4.048903774929669e-17,
  Math.SQRT1_2, -4.833646656726457e-17,
  0.7409511253549591, -1.4708616952297345e-17,
  0.773010453362737, -3.256590703364977e-17,
  0.8032075314806449, -3.306060980481491e-17,
  0.8314696123025452, 1.4073856984728024e-18,
  0.8577286100002721, -4.818344793633662e-17,
  0.881921264348355, -1.9843248405890562e-17,
  0.9039892931234433, -6.609754468748431e-18,
  0.9238795325112867, 1.7645047084336677e-17,
  0.9415440651830208, -2.789637954769834e-17,
  0.9569403357322088, 4.05538698618757e-17,
  0.970031253194544, 1.8365300348428844e-17,
  0.9807852804032304, 1.8546939997825006e-17,
  0.989176509964781, -4.098730993704711e-17,
  0.9951847266721969, -4.248691367830441e-17,
  0.9987954562051724, -1.2291693337075465e-17,
  1, 0,
];

/**
 * A row for each of a turn's 128 steps: its sine, what the double leaves of
 * it, its cosine to the nearest half, whose product with r is exact, and the
 * rest of the cosine.
 */
const STEPS = new Float64Array(128 * 4);
for (let k = 0; k < 128; k++) {
  const [cosine, cosineRest] = sineOfStep(k + 32);
  const half = Math.round(cosine * 2) / 2;
  STEPS.set([...sineOfStep(k), half, cosine - half + cosineRest], k * 4);
}

function sineOfStep(k: number): [number, number] {
  const along = k & 63;
  const at = 2 * (along <= 32 ? along : 64 - along);
  const sign = k & 64 ? -1 : 1;

  return [sign * QUARTER[at], sign * QUARTER[at + 1]];
}

/**
 * The sine of `x` radians and `ahead` steps, 32 for its cosine; within 50,000
 * of 0, as n times the step's first two parts must be exact. The constants
 * are written where they are used, which Firefox runs faster than names.
 */
function sine(x: number, ahead: number): number {
  // To the nearest whole step: past 2 ** 52 a double has no fraction.
  const n = x * 20.371832715762604 + 6755399441055744 - 6755399441055744;
  const row = ((n + ahead) & 127) << 2;

  // The step in three parts, the first two of 33 bits. r and its own rest.
  const near = x - n * 0.049087385210441425;
  const second = n * 1.8990939082199894e-12;
  const less = near - second;
  const third = near - less - second - n * 6.319582027487346e-23;
  const r = less + third;
  const rest = less - r + third;

  // sin r - r, and cos r - 1, whose last factor makes up for the term after it.
  const z = r * r;
  const odd = r * z * (-1 / 6 + z * (1 / 120 - z * (1 / 5040))) + rest;
  const even = z * (-0.5 + z * (1 / 24 - z * 0.001388875096));

  // The two largest terms' sum, what it rounds off, and the small terms.
  const s = STEPS[row];
  const half = STEPS[row + 2];
  const cosineRest = STEPS[row + 3];
  const large = half * r;
  const sum = s + large;

  return (
    sum +
    (s - sum + large + (STEPS[row + 1] + cosineRest * r + s * even + (half + cosineRest) * odd))
  );
}

function sin(x: number): number {
  // -0's sine is -0, which the sums would lose.
  return x > -50000 && x < 50000 && x !== 0 ? sine(x, 0) : Math.sin(x);
}

function cos(x: number): number {
  return x > -50000 && x < 50000 ? sine(x, 32) : Math.cos(x);
}

/** Math's and Number's sin and cos from here where `engine`'s own are the slow kind, else none. */
export function sineNatives(engine: Pick<Math, "cos" | "sin">): Natives {
  const natives: Natives = {};
  if (
    SINES.every(([x, nearest]) => engine.sin(x) === nearest) &&
    COSINES.every(([x, nearest]) => engine.cos(x) === nearest)
  ) {
    for (const prefix of ["Math", "Number"]) {
      natives[`${prefix}.sin`] = (rt) => (x: Value) => sin(rt.toNumber(x));
      natives[`${prefix}.cos`] = (rt) => (x: Value) => cos(rt.toNumber(x));
    }
  }

  return natives;
}
