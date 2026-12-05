// Gradient ramps built from their stops (Textures.addRamp): a record of a
// ramp's stops, from which the backend builds its 256 entries on the GPU,
// a line of the lines' texture, and rampOf, which builds the same entries
// on the CPU, entry for entry. The arithmetic is Flash's, as adl's ramps
// read back entry by entry show: each channel spanned between two stops in
// integers, c0 + floor((c1 - c0) * (k - r0) / (r1 - r0)); a span taking
// one entry at least, as Flash's loop does, so that a span of no width or
// going back takes its first stop's colour, and one ending behind where
// the ramp has got to is carried on past its end, wrapped into its byte;
// in linear RGB, the colour channels spanned in 8-bit linear light and
// taken back to sRGB by table. Each entry is then premultiplied as
// c * (a + 1) >> 8.

/** The most stops a record holds: as many as a gradient may have. */
export const RAMP_STOPS = 16;

/**
 * Bytes of a record, a line of the stops' texture, RGBA: the count of its
 * stops and whether they are spanned in linear light; their ratios, four a
 * texel; then their colours, straight red, green, blue and alpha, a texel
 * each, the colour channels in linear light already where they are spanned
 * there (TO_LINEAR).
 */
export const RAMP_BYTES = 128;
export const RAMP_COUNT = 0;
export const RAMP_LINEAR = 1;
export const RAMP_RATIOS = 4;
export const RAMP_COLORS = 32;

function toLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function toSrgb(l: number): number {
  return l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055;
}

/**
 * Each sRGB byte in 8-bit linear light, and each such back in sRGB, both
 * floored: Flash's, as every byte a ramp's ends come out as shows (255 to
 * 254, 13 to 12).
 */
export const TO_LINEAR = Uint8Array.from({ length: 256 }, (_, c) =>
  Math.floor(255 * toLinear(c / 255)),
);
export const TO_SRGB = Uint8Array.from({ length: 256 }, (_, l) =>
  Math.min(255, Math.floor(255 * toSrgb(l / 255))),
);

/** Each byte as it is: what an RGB ramp's colours come back as. */
const BYTES = Uint8Array.from({ length: 256 }, (_, c) => c);

/**
 * The 256 entries of the ramp `record` holds, premultiplied ARGB, into
 * `out`: the first stop's colour up to its ratio, a span from each stop to
 * the next, the last stop's colour on to the end. With `swapped`, each
 * entry's red and blue swapped, the word a little-endian machine keeps a
 * texel's red, green, blue and alpha bytes in. From `offset` in `out`, so
 * that a line of a larger texture's words needs no view of its own.
 */
export function rampOf(
  record: Uint8Array,
  out: Uint32Array,
  swapped = false,
  offset = 0,
): Uint32Array {
  const count = record[RAMP_COUNT];
  const back = record[RAMP_LINEAR] ? TO_SRGB : BYTES;
  const red = swapped ? 0 : 16;
  const blue = swapped ? 16 : 0;

  let at = 0;
  const firstRatio = record[RAMP_RATIOS];
  const first = entryAt(record, 0, back, red, blue);
  for (; at <= firstRatio; at++) {
    out[offset + at] = first;
  }

  for (let i = 1; i < count && at < 256; i++) {
    at = span(record, i - 1, at, back, out, offset, red, blue);
  }

  const last = entryAt(record, count - 1, back, red, blue);
  for (; at < 256; at++) {
    out[offset + at] = last;
  }

  return out;
}

/**
 * Stop `from`'s span to the next, from entry `at`, into `out` from `offset`: each channel
 * c0 + floor(d * j / w) for the entry j past the stop, stepped on by
 * floor(d / w) and the remainder carried (STEPS), the same integers as
 * dividing for each. The entry after the last written.
 */
function span(
  record: Uint8Array,
  from: number,
  at: number,
  back: Uint8Array,
  out: Uint32Array,
  offset: number,
  red: number,
  blue: number,
): number {
  const r0 = record[RAMP_RATIOS + from];
  const width = record[RAMP_RATIOS + from + 1] - r0;
  if (width <= 0) {
    out[offset + at] = entryAt(record, from, back, red, blue);
    return at + 1;
  }

  const x = RAMP_COLORS + from * 4;
  const end = Math.max(at, Math.min(r0 + width, 255));
  const j = at - r0;
  for (let c = 0; c < 4; c++) {
    start(c * 4, record[x + c], record[x + 4 + c], j, width);
  }

  const s = STEPS;
  for (; at <= end; at++) {
    out[offset + at] = packed(
      s[12] & 0xff,
      back[s[0] & 0xff],
      back[s[4] & 0xff],
      back[s[8] & 0xff],
      red,
      blue,
    );
    for (let c = 0; c < 16; c += 4) {
      s[c] += s[c + 2];
      s[c + 1] += s[c + 3];
      if (s[c + 1] >= width) {
        s[c + 1] -= width;
        s[c]++;
      }
    }
  }

  return at;
}

/**
 * Each channel of a span, red, green, blue and alpha, four numbers each:
 * its value, the remainder over the span's width, and the whole and the
 * remainder a step adds.
 */
const STEPS = new Int32Array(16);

/** Channel `c` of STEPS from c0 to c1 over `width` entries, at entry j: c0 + floor((c1 - c0) * j / width). */
function start(c: number, c0: number, c1: number, j: number, width: number): void {
  const d = c1 - c0;
  const n = d * j;
  const q = Math.floor(n / width);
  const whole = Math.floor(d / width);
  STEPS[c] = c0 + q;
  STEPS[c + 1] = n - q * width;
  STEPS[c + 2] = whole;
  STEPS[c + 3] = d - whole * width;
}

/** Stop `i`'s colour as an entry, its colour channels back from the span's bytes, premultiplied. */
function entryAt(
  record: Uint8Array,
  i: number,
  back: Uint8Array,
  red: number,
  blue: number,
): number {
  const x = RAMP_COLORS + i * 4;
  return packed(
    record[x + 3],
    back[record[x]],
    back[record[x + 1]],
    back[record[x + 2]],
    red,
    blue,
  );
}

/** Straight channels premultiplied, each times alpha + 1 over 256, red and blue at their shifts. */
function packed(a: number, r: number, g: number, b: number, red: number, blue: number): number {
  const k = a + 1;
  return (
    ((a << 24) | (((r * k) >> 8) << red) | (((g * k) >> 8) << 8) | (((b * k) >> 8) << blue)) >>> 0
  );
}
