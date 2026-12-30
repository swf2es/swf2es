// A shader stage's constant registers: what a script sets, and what each program was last given of
// them.

import { range } from "./validation.js";

export interface Constants {
  data: Float32Array;
  bits: Uint32Array;
  versions: Float64Array;
  version: number;
  writing: number;
  /** How many, from the first, reach the last one ever set: those past it are still 0. */
  used: number;
}

export function constants(registers: number): Constants {
  const data = new Float32Array(registers * 4);

  return {
    data,
    bits: new Uint32Array(data.buffer),
    versions: new Float64Array(registers),
    version: 0,
    writing: 0,
    used: 0,
  };
}

/** `count` registers from `first` set, for the draws after it to upload. */
export function writeConstants(
  bank: Constants,
  first: number,
  values: ArrayLike<number>,
  count: number,
): void {
  range(first, count, bank.data.length / 4);
  range(0, count * 4, values.length);

  bank.writing++;
  if (count) {
    bank.used = Math.max(bank.used, first + count);
  }
  try {
    for (let i = 0; i < count * 4; i++) {
      bank.data[first * 4 + i] = values[i];
    }
  } finally {
    // Source getters can draw, nest setters or throw after partially writing the bank.
    bank.writing--;
    if (count) {
      bank.versions.fill(++bank.version, first, first + count);
    }
  }
}

export function uploadConstants(
  gl: WebGL2RenderingContext,
  locations: (WebGLUniformLocation | null)[],
  bank: Constants,
  previous: Float64Array,
  values: Uint32Array,
): void {
  let first = -1;
  for (let i = 0; i < locations.length; i++) {
    if (locations[i] && (bank.writing || previous[i] !== bank.versions[i])) {
      const offset = i * 4;
      const a = bank.bits[offset];
      const b = bank.bits[offset + 1];
      const c = bank.bits[offset + 2];
      const d = bank.bits[offset + 3];
      const fresh = previous[i] < 0;
      previous[i] = bank.versions[i];
      // Compare float32 bits so signed zero and NaN payloads keep reaching GL unchanged.
      if (
        fresh ||
        values[offset] !== a ||
        values[offset + 1] !== b ||
        values[offset + 2] !== c ||
        values[offset + 3] !== d
      ) {
        if (first < 0) {
          first = i;
        }
        values[offset] = a;
        values[offset + 1] = b;
        values[offset + 2] = c;
        values[offset + 3] = d;
        continue;
      }
    }

    if (first >= 0) {
      gl.uniform4fv(locations[first], bank.data, first * 4, (i - first) * 4);
      first = -1;
    }
  }
  if (first >= 0) {
    gl.uniform4fv(locations[first], bank.data, first * 4, (locations.length - first) * 4);
  }
}
