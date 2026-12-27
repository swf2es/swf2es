// PNGs of every colour type, bit depth and interlacing, written here from
// seeded random samples with every row filter, and the straight RGBA
// @swf2es/native/image decodes from them: samples below 8 bits scaled to 8
// (each bit pattern repeated), 16-bit samples their high byte, a
// palette's entries with tRNS's alphas, and a grey or RGB pixel equal to
// tRNS's colour, compared at full depth, transparent black (Chrome keeps
// its colour, which the player's premultiplied pixels drop); and the same
// PNGs with their data changed. For native-image.test.ts,
// tests/player/native-images.ts and tests/fuzz/image.ts.
import { deflateSync, inflateSync } from "node:zlib";

export interface PngCase {
  name: string;
  width: number;
  height: number;
  /** PNG's colour type: 0 grey, 2 RGB, 3 palette, 4 grey and alpha, 6 RGBA. */
  colorType: 0 | 2 | 3 | 4 | 6;
  depth: 1 | 2 | 4 | 8 | 16;
  interlaced: boolean;
  /** Whether a tRNS chunk comes: a palette's alphas, or a grey or RGB colour some pixels have. */
  transparency: boolean;
}

export interface WrittenPng {
  png: Uint8Array;
  /** Straight RGBA, rows from the top. */
  rgba: Uint8Array;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as const;
const DEPTHS = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
} as const;
/** Adam7's passes: first column and row, then steps across and down. */
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

/** The one pass of an image that is not interlaced. */
const PLAIN = [[0, 0, 1, 1]] as const;

/** Every colour type at each of its depths, plain and interlaced, with tRNS and without, at odd sizes. */
export function pngCases(): PngCase[] {
  const cases: PngCase[] = [];
  for (const colorType of [0, 2, 3, 4, 6] as const) {
    for (const depth of DEPTHS[colorType]) {
      for (const interlaced of [false, true]) {
        for (const transparency of colorType === 4 || colorType === 6 ? [false] : [false, true]) {
          const name = `type ${colorType} depth ${depth}${interlaced ? " interlaced" : ""}${transparency ? " tRNS" : ""}`;
          cases.push({ name, width: 13, height: 11, colorType, depth, interlaced, transparency });
        }
      }
    }
  }

  // Interlaced images smaller than some passes, which then have no rows.
  for (const [width, height] of [
    [1, 1],
    [3, 2],
    [1, 9],
  ]) {
    cases.push({
      name: `${width}x${height} RGBA interlaced`,
      width,
      height,
      colorType: 6,
      depth: 8,
      interlaced: true,
      transparency: false,
    });
  }

  return cases;
}

/** mulberry32. */
function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
  }

  return ~c >>> 0;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }

  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** `raw`'s rows, each `stride` bytes, filtered with the filters in turn, each row led by its filter's byte. */
function filterRows(raw: Uint8Array, stride: number, bpp: number, first: number): Uint8Array {
  const rows = raw.length / stride;
  const out = new Uint8Array(rows * (stride + 1));
  for (let y = 0; y < rows; y++) {
    const filter = (first + y) % 5;
    out[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const x = raw[y * stride + i];
      const a = i >= bpp ? raw[y * stride + i - bpp] : 0;
      const b = y > 0 ? raw[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= bpp ? raw[(y - 1) * stride + i - bpp] : 0;
      const predicted =
        filter === 0
          ? 0
          : filter === 1
            ? a
            : filter === 2
              ? b
              : filter === 3
                ? (a + b) >> 1
                : paeth(a, b, c);
      out[y * (stride + 1) + 1 + i] = (x - predicted) & 255;
    }
  }

  return out;
}

/** Samples of `depth` bits packed into bytes, a row's last byte padded. */
function packRow(samples: number[], depth: number): number[] {
  if (depth === 16) {
    return samples.flatMap((s) => [s >> 8, s & 255]);
  }

  if (depth === 8) {
    return samples;
  }

  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const s of samples) {
    acc = (acc << depth) | s;
    bits += depth;
    if (bits === 8) {
      out.push(acc);
      acc = 0;
      bits = 0;
    }
  }

  if (bits > 0) {
    out.push(acc << (8 - bits));
  }

  return out;
}

/**
 * The case's PNG, from samples seeded by `seed`, its rows filtered with the
 * filters in turn from `filter`, and the RGBA a browser decodes from it.
 */
export function writePng(c: PngCase, seed = 1, filter = 0): WrittenPng {
  const { width, height, colorType, depth, interlaced, transparency } = c;
  const random = generator(seed);
  const channels = CHANNELS[colorType];
  const max = (1 << depth) - 1;
  const paletteSize = colorType === 3 ? Math.min(max + 1, 40) : 0;
  const palette = Array.from({ length: paletteSize * 3 }, () => Math.floor(random() * 256));
  const alphas = Array.from({ length: Math.floor(paletteSize / 2) }, () =>
    Math.floor(random() * 256),
  );
  const sample = () => Math.floor(random() * (colorType === 3 ? paletteSize : max + 1));
  // Every seventh pixel of 8 and 16 bits tRNS's colour, which few would have otherwise.
  const keyed = transparency && depth >= 8;
  const pixels: number[][] = [];
  const key = Array.from({ length: channels }, sample);
  for (let i = 0; i < width * height; i++) {
    pixels.push(keyed && i % 7 === 0 ? key.slice() : Array.from({ length: channels }, sample));
  }

  const scale = (s: number) => (depth === 16 ? s >> 8 : depth === 8 ? s : (s * 255) / max);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = pixels[i];
    let out: number[];
    switch (colorType) {
      case 0:
        out = [scale(p[0]), scale(p[0]), scale(p[0]), 255];
        break;
      case 2:
        out = [scale(p[0]), scale(p[1]), scale(p[2]), 255];
        break;
      case 3:
        out = [
          palette[p[0] * 3],
          palette[p[0] * 3 + 1],
          palette[p[0] * 3 + 2],
          transparency && p[0] < alphas.length ? alphas[p[0]] : 255,
        ];
        break;
      case 4:
        out = [scale(p[0]), scale(p[0]), scale(p[0]), scale(p[1])];
        break;
      default:
        out = [scale(p[0]), scale(p[1]), scale(p[2]), scale(p[3])];
    }

    if (transparency && colorType !== 3 && p.every((s, k) => s === key[k])) {
      out = [0, 0, 0, 0];
    }

    rgba.set(out, i * 4);
  }

  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const parts: Uint8Array[] = [];
  const passes = interlaced ? PASSES : PLAIN;
  let first = filter;
  for (const [x0, y0, dx, dy] of passes) {
    const xs: number[] = [];
    for (let x = x0; x < width; x += dx) {
      xs.push(x);
    }

    const rows: number[][] = [];
    for (let y = y0; y < height; y += dy) {
      rows.push(
        packRow(
          xs.flatMap((x) => pixels[y * width + x]),
          depth,
        ),
      );
    }

    if (xs.length === 0 || rows.length === 0) {
      continue;
    }

    parts.push(filterRows(Uint8Array.from(rows.flat()), rows[0].length, bpp, first));
    first += rows.length;
  }

  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, height);
  header.set([depth, colorType, 0, 0, interlaced ? 1 : 0], 8);
  const chunks = [chunk("IHDR", header)];
  if (colorType === 3) {
    chunks.push(chunk("PLTE", Uint8Array.from(palette)));
  }

  if (transparency) {
    const body =
      colorType === 3 ? alphas : key.flatMap((s) => [s >> 8, s & 255]).slice(0, channels * 2);
    chunks.push(chunk("tRNS", Uint8Array.from(body)));
  }

  const data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    data.set(part, at);
    at += part.length;
  }

  chunks.push(chunk("IDAT", deflateSync(data)), chunk("IEND", new Uint8Array(0)));
  const png = new Uint8Array(8 + chunks.reduce((n, p) => n + p.length, 0));
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  at = 8;
  for (const part of chunks) {
    png.set(part, at);
    at += part.length;
  }

  return { png, rgba };
}

/** The case's rows as its data has them, pass after pass: where each ends there, and its pixels. */
export function dataRows(c: PngCase): { end: number; pixels: number[] }[] {
  const out: { end: number; pixels: number[] }[] = [];
  let end = 0;
  for (const [x0, y0, dx, dy] of c.interlaced ? PASSES : PLAIN) {
    for (let y = y0; y < c.height && x0 < c.width; y += dy) {
      const pixels: number[] = [];
      for (let x = x0; x < c.width; x += dx) {
        pixels.push(y * c.width + x);
      }

      end += 1 + Math.ceil((pixels.length * CHANNELS[c.colorType] * c.depth) / 8);
      out.push({ end, pixels });
    }
  }

  return out;
}

/** `png` with its data's rows as `change` makes them, compressed again and then as `cut` makes that. */
export function withRows(
  png: Uint8Array,
  change: (rows: Buffer) => Uint8Array,
  cut = (codes: Buffer): Uint8Array => codes,
): Uint8Array {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const idats: Uint8Array[] = [];
  let first = -1;
  let after = -1;
  for (let at = 8; at < png.length; at += 12 + view.getUint32(at)) {
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === "IDAT") {
      first = first < 0 ? at : first;
      after = at + 12 + view.getUint32(at);
      idats.push(png.subarray(at + 8, after - 4));
    }
  }

  const codes = cut(deflateSync(change(inflateSync(Buffer.concat(idats)))));
  return new Uint8Array(
    Buffer.concat([png.subarray(0, first), chunk("IDAT", codes), png.subarray(after)]),
  );
}
