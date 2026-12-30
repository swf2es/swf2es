// A colour matrix filter (COLOR_MATRIX) as the whole numbers Flash maps by,
// for the GPU's pass: what pixels.zig's Matrix works out for the CPU's.

/** The ints a pass takes: four rows of coefficients, the offsets, a clear pixel's channels, then how it maps. */
export const MATRIX_INTS = 28;

/** How a pass maps: in whole numbers, by the floats, past what those hold, or not at all. */
export const FIXED = 0;
export const BY_FLOATS = 1;
export const IDENTITY = 2;

/** The nearest whole number, a tie to the even one, as an int. */
function nearestInt(v: number): number {
  if (!(v >= -2147483648 && v < 2147483647.5)) {
    return -2147483648;
  }

  const n = Math.round(v);
  return v === n - 0.5 && n % 2 !== 0 ? n - 1 : n;
}

/** An offset as a byte. */
function offsetByte(v: number): number {
  return v > 0 && v < 2147483648 ? Math.min(255, nearestInt(v)) : 0;
}

/** A straight ARGB colour premultiplied, as a transparent store premultiplies one (the player's premultiply). */
function premultiply(argb: number): number {
  const a = argb >>> 24;
  if (a === 255) {
    return argb >>> 0;
  }

  const rb = (Math.imul(argb & 0xff00ff, a) + 0x800080) | 0;
  const g = ((argb >>> 8) & 0xff) * a + 0x80;
  return (
    ((a << 24) |
      (((rb + ((rb >>> 8) & 0xff00ff)) >>> 8) & 0xff00ff) |
      ((g + (g >>> 8)) & 0xff00)) >>>
    0
  );
}

/**
 * The matrix at `at` of `v`, five floats a row, written to `out`: its
 * coefficients in 2048ths and its offsets in quarters with half a byte
 * added, then what a clear pixel becomes, premultiplied (adl adds the
 * green offset to red there, leaving green zero), then how to map
 * (FIXED...), and where what it maps starts and how wide that is.
 */
export function matrixInts(
  v: Float32Array,
  at: number,
  column: number,
  columns: number,
  out: Int32Array,
): void {
  let mode = IDENTITY;
  for (let row = 0; row < 4; row++) {
    let high = 0;
    let low = 0;
    for (let col = 0; col < 5; col++) {
      const m = v[at + row * 5 + col];
      const value = Math.fround(m * (col === 4 ? 4 : 2048));
      high = Math.fround(high + Math.max(0, value));
      low = Math.fround(low + Math.min(0, value));
      if (mode === IDENTITY && m !== (row === col ? 1 : 0)) {
        mode = FIXED;
      }

      if (col === 4) {
        out[16 + row] = nearestInt(value) + 2;
      } else {
        out[row * 4 + col] = nearestInt(value);
      }
    }

    // adl tests the positive and the negative sums apart.
    if (high > 32000 || low < -32000) {
      mode = BY_FLOATS;
    }
  }

  const red = (offsetByte(v[at + 4]) + offsetByte(v[at + 9])) & 255;
  const clear = premultiply(
    ((offsetByte(v[at + 19]) << 24) | (red << 16) | offsetByte(v[at + 14])) >>> 0,
  );
  out[20] = (clear >>> 16) & 255;
  out[21] = (clear >>> 8) & 255;
  out[22] = clear & 255;
  out[23] = clear >>> 24;
  out[24] = mode;
  out[25] = column;
  out[26] = columns;
  out[27] = 0;
}
