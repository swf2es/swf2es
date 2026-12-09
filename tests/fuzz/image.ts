// Fuzzes @swf2es/native/image, Wuffs' PNG, JPEG and GIF decoders, with
// malformed images: cut short, bits flipped, runs overwritten or zeroed,
// bytes inserted and removed, dimensions and chunk lengths changed, files
// joined, named as another format, and garbage alone; a PNG mostly with
// its CRCs made right again, so that its corrupt data reaches the inflater,
// and now and then with its inflated scanlines changed and compressed again,
// so that they pass zlib's Adler-32 and reach the filters. A player decodes
// whatever a SWF or a load hands it, so for any bytes each call must
//
//   - not trap nor throw: decodeImage gives null or an image, and
//     imageTraps() stays 0;
//   - give an image of at least one pixel, within the limit, whose RGBA is
//     4 bytes a pixel;
//   - give the same for the same bytes twice, and the same again from a
//     module of its own whose free memory is first filled with 0x00 and
//     then with 0xa5, so that no pixel is what an earlier image left;
//   - leave the module working: a valid image decodes exactly right after.
//
// The seeds are tests/unit/native-image/'s PNG cases and its JPEG and GIF
// fixtures. The generator is seeded, so a run repeats exactly:
//
//   node tests/fuzz/image.ts [cases, 2000] [seed, 1]
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import { binary } from "../../packages/native/dist/image/binary.js";
import { decodeImage, imageTraps } from "../../packages/native/dist/image/index.js";
import { crc32, pngCases, writePng } from "../unit/native-image/png.ts";

const caseCount = Number(process.argv[2] ?? 2000);
const seed = Number(process.argv[3] ?? 1);
/** Pixels a case may decode: enough for every seed, small enough that a forged size is cheap. */
const LIMIT = 1 << 22;

/** mulberry32: a small generator whose sequence the seed fixes. */
function generator(start: number): () => number {
  let s = start >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = generator(seed);
const below = (n: number) => Math.floor(random() * n);

type Format = "png" | "jpeg" | "gif";
const fixtures = new URL("../unit/native-image/", import.meta.url);
const seeds: { data: Uint8Array; format: Format }[] = [
  ...pngCases().map((c, i) => ({ data: writePng(c, i + 1).png, format: "png" as const })),
  ...readdirSync(fixtures)
    .filter((f) => /\.(jpg|gif)$/.test(f))
    .sort()
    .map((f) => ({
      data: new Uint8Array(readFileSync(new URL(f, fixtures))),
      format: f.endsWith(".gif") ? ("gif" as const) : ("jpeg" as const),
    })),
];
const valid = writePng(pngCases()[3], 99);

/** One mutation of `data`. */
function mutate(data: Uint8Array): Uint8Array {
  const out = data.slice();
  const at = below(Math.max(1, out.length));
  switch (below(9)) {
    case 0:
      return out.subarray(0, below(out.length + 1));
    case 1:
      for (let i = 0, n = 1 + below(8); i < n; i++) {
        out[below(out.length)] ^= 1 << below(8);
      }

      return out;
    case 2:
      out.fill(below(256), at, at + 1 + below(64));
      return out;
    case 3:
      for (let i = at, end = at + 1 + below(32); i < end && i < out.length; i++) {
        out[i] = below(256);
      }

      return out;
    case 4: {
      // Bytes inserted.
      const extra = Uint8Array.from({ length: 1 + below(40) }, () => below(256));
      const joined = new Uint8Array(out.length + extra.length);
      joined.set(out.subarray(0, at));
      joined.set(extra, at);
      joined.set(out.subarray(at), at + extra.length);
      return joined;
    }
    case 5: {
      // Bytes removed.
      const end = Math.min(out.length, at + 1 + below(40));
      const joined = new Uint8Array(out.length - (end - at));
      joined.set(out.subarray(0, at));
      joined.set(out.subarray(end), at);
      return joined;
    }
    case 6: {
      // A 16- or 32-bit field near the start (sizes, lengths, counts) set to an edge value.
      const field = below(Math.min(out.length, 64));
      const value = [0, 1, 0xff, 0xffff, 0x7fff, 0x8000, below(0x10000)][below(7)];
      out[field] = value >> 8;
      if (field + 1 < out.length) {
        out[field + 1] = value & 0xff;
      }

      return out;
    }
    case 7: {
      // Another seed's tail after this one's head.
      const other = seeds[below(seeds.length)].data;
      const from = below(other.length);
      const joined = new Uint8Array(at + other.length - from);
      joined.set(out.subarray(0, at));
      joined.set(other.subarray(from), at);
      return joined;
    }
    default:
      return Uint8Array.from({ length: below(200) }, () => below(256));
  }
}

/**
 * `png` with each whole chunk's CRC written again, as far as its lengths
 * lead: the decoder checks chunks' CRCs through the IDATs, which would
 * otherwise refuse almost every mutated PNG before its pixels are inflated.
 */
function withCrcs(png: Uint8Array): Uint8Array {
  const out = png.slice();
  const view = new DataView(out.buffer);
  for (let at = 8; at + 12 <= out.length; ) {
    const length = view.getUint32(at);
    if (length > out.length - at - 12) {
      break;
    }

    view.setUint32(at + 8 + length, crc32(out.subarray(at + 4, at + 8 + length)));
    at += 12 + length;
  }

  return out;
}

/**
 * `png`, a seed whose chunks are whole, with its IDATs' inflated scanlines
 * mutated (filter bytes, pixels, rows cut short or too long) and deflated
 * again into one IDAT, its CRCs right: corrupt data that zlib's Adler-32,
 * which the decoder checks, lets through to the filters.
 */
function withScanlines(png: Uint8Array): Uint8Array {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts: Uint8Array[] = [];
  let first = -1;
  let after = -1;
  for (let at = 8; at + 12 <= png.length; at += 12 + view.getUint32(at)) {
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === "IDAT") {
      first = first < 0 ? at : first;
      after = at + 12 + view.getUint32(at);
      parts.push(png.subarray(at + 8, at + 8 + view.getUint32(at)));
    }
  }

  const raw = mutate(new Uint8Array(inflateSync(Buffer.concat(parts))));
  const z = deflateSync(raw);
  const idat = new Uint8Array(12 + z.length);
  new DataView(idat.buffer).setUint32(0, z.length);
  idat.set([0x49, 0x44, 0x41, 0x54], 4);
  idat.set(z, 8);
  const out = new Uint8Array(first + idat.length + png.length - after);
  out.set(png.subarray(0, first));
  out.set(idat, first);
  out.set(png.subarray(after), first + idat.length);
  return withCrcs(out);
}

interface Exports {
  memory: WebAssembly.Memory;
  reset(): void;
  alloc(size: number): number;
  decodeImage(at: number, length: number, format: number, limit: number): number;
  resultPointer(): number;
  resultWidth(): number;
  resultHeight(): number;
}

const poisoned = (
  await WebAssembly.instantiate(await WebAssembly.compile(Buffer.from(binary, "base64")))
).exports as unknown as Exports;
const FORMATS = { png: 0, jpeg: 1, gif: 2 } as const;

/** Where `poisoned`'s arena ends after decoding `data`, input and all. */
function arenaEnd(data: Uint8Array, format: Format): number {
  const x = poisoned;
  x.reset();
  const at = x.alloc(data.length);
  new Uint8Array(x.memory.buffer, at, data.length).set(data);
  x.decodeImage(at, data.length, FORMATS[format], LIMIT);
  return x.alloc(1);
}

/** `data` decoded by `poisoned`, the arena past the input filled with `fill` first, up to `end`. */
function decodePoisoned(data: Uint8Array, format: Format, fill: number, end: number) {
  const x = poisoned;
  x.reset();
  const at = x.alloc(data.length);
  new Uint8Array(x.memory.buffer).fill(fill, at + data.length, end);
  new Uint8Array(x.memory.buffer, at, data.length).set(data);
  if (x.decodeImage(at, data.length, FORMATS[format], LIMIT) !== 0) {
    return null;
  }

  const width = x.resultWidth();
  const height = x.resultHeight();
  return {
    width,
    height,
    rgba: new Uint8Array(x.memory.buffer, x.resultPointer(), width * height * 4),
  };
}

let decoded = 0;
const started = performance.now();
for (let i = 0; i < caseCount; i++) {
  const picked = seeds[below(seeds.length)];
  let data = picked.data;
  if (picked.format === "png" && below(3) === 0) {
    data = withScanlines(data);
  } else {
    for (let n = 1 + below(3); n > 0; n--) {
      data = mutate(data);
    }

    if (picked.format === "png" && below(4) !== 0) {
      data = withCrcs(data);
    }
  }

  // A file is sometimes named as another format, as a SWF's tag or a load's sniffing may.
  const format: Format =
    below(10) === 0 ? (["png", "jpeg", "gif"] as const)[below(3)] : picked.format;
  const image = decodeImage(data, format, LIMIT);
  const again = decodeImage(data, format, LIMIT);
  const digest = (x: typeof image) =>
    x ? `${x.width}x${x.height} ${createHash("sha256").update(x.rgba).digest("hex")}` : "null";
  if (imageTraps() !== 0) {
    throw new Error(`case ${i}: a call trapped or threw`);
  }

  if (digest(image) !== digest(again)) {
    throw new Error(`case ${i}: the same bytes decoded differently`);
  }

  const end = arenaEnd(data, format);
  if (
    digest(decodePoisoned(data, format, 0, end)) !== digest(image) ||
    digest(decodePoisoned(data, format, 0xa5, end)) !== digest(image)
  ) {
    throw new Error(`case ${i}: the pixels depend on what memory held before`);
  }

  if (image) {
    decoded++;
    const { width, height, rgba } = image;
    if (
      !(width >= 1 && height >= 1 && width * height <= LIMIT && rgba.length === width * height * 4)
    ) {
      throw new Error(`case ${i}: an image of ${width}x${height} with ${rgba.length} bytes`);
    }
  }

  const check = decodeImage(valid.png, "png");
  if (!check?.rgba.every((b, k) => b === valid.rgba[k])) {
    throw new Error(`case ${i}: a valid image no longer decodes`);
  }
}

console.log(
  `${caseCount} malformed images: ${decoded} decoded, ${caseCount - decoded} refused, no trap ` +
    `(${Math.round(performance.now() - started)} ms)`,
);
