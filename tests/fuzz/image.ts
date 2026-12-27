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
//   - tell a size, by imageSize, that is the image's, where it gives one, and
//     none for a JPEG or a GIF where it gives none;
//   - give a PNG damaged only in its data's length, its Adler-32 or a row's
//     filter the undamaged image's pixels in each row that comes before;
//   - leave the module working: a valid image decodes exactly right after.
//
// The seeds are tests/unit/native-image/'s PNG cases and its JPEG and GIF
// fixtures. The generator is seeded, so a run repeats exactly:
//
//   node tests/fuzz/image.ts [cases, 2000] [seed, 1]
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { constants, inflateSync } from "node:zlib";
import { binary } from "../../packages/native/dist/image/binary.js";
import { decodeImage, imageSize, imageTraps } from "../../packages/native/dist/image/index.js";
import { crc32, dataRows, pngCases, withRows, writePng } from "../unit/native-image/png.ts";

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
const layouts = pngCases();
const seeds: { data: Uint8Array; format: Format }[] = [
  ...layouts.map((c, i) => ({ data: writePng(c, i + 1).png, format: "png" as const })),
  ...readdirSync(fixtures)
    .filter((f) => /\.(jpg|gif)$/.test(f))
    .sort()
    .map((f) => ({
      data: new Uint8Array(readFileSync(new URL(f, fixtures))),
      format: f.endsWith(".gif") ? ("gif" as const) : ("jpeg" as const),
    })),
];
const valid = writePng(layouts[3], 99);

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
 * A PNG of any layout and size, its rows' filters in turn from any, whose
 * data alone is damaged: with bytes after its rows or too few of them, its
 * codes cut short, or a row of an unknown filter. `came` are the pixels of
 * the rows whole before the damage, which `rgba`, the undamaged image, has.
 */
function damagedPng(): { data: Uint8Array; rgba: Uint8Array; came: number[] } {
  const c = {
    ...layouts[below(layouts.length)],
    width: 1 + below(40),
    height: 1 + below(40),
  };
  const { png, rgba } = writePng(c, below(1 << 30), below(5));
  const rows = dataRows(c);
  let whole = rows[rows.length - 1].end;
  let data: Uint8Array;
  switch (below(4)) {
    case 0: {
      const extra = Uint8Array.from({ length: 1 + below(200) }, () => below(256));
      data = withRows(png, (all) => Buffer.concat([all, extra]));
      break;
    }
    case 1:
      // At a row's end half the time, a pass's among them.
      whole = below(2) === 0 ? rows[below(rows.length)].end : below(whole);
      data = withRows(png, (all) => all.subarray(0, whole));
      break;
    case 2:
      data = withRows(
        png,
        (all) => all,
        (codes) => {
          const cut = codes.subarray(0, codes.length - 1 - below(codes.length - 2));
          whole = inflateSync(cut, { finishFlush: constants.Z_SYNC_FLUSH }).length;
          return cut;
        },
      );
      break;
    default: {
      const row = below(rows.length);
      whole = row > 0 ? rows[row - 1].end : 0;
      data = withRows(png, (all) => {
        all[whole] = 5 + below(251);
        return all;
      });
    }
  }

  return { data, rgba, came: rows.filter(({ end }) => end <= whole).flatMap((r) => r.pixels) };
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

/** The bytes the module wants after a file, as src/image/index.ts leaves them. */
const PAD = 8;

/** Where `poisoned`'s arena ends after decoding `data`, input and all. */
function arenaEnd(data: Uint8Array, format: Format): number {
  const x = poisoned;
  x.reset();
  const at = x.alloc(data.length + PAD);
  new Uint8Array(x.memory.buffer, at, data.length).set(data);
  x.decodeImage(at, data.length, FORMATS[format], LIMIT);
  return x.alloc(1);
}

/** `data` decoded by `poisoned`, the arena past the input filled with `fill` first, up to `end`. */
function decodePoisoned(data: Uint8Array, format: Format, fill: number, end: number) {
  const x = poisoned;
  x.reset();
  const at = x.alloc(data.length + PAD);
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

for (const { data, format } of seeds) {
  const size = imageSize(data, format, LIMIT);
  const image = decodeImage(data, format, LIMIT);
  if (!size || size.width !== image?.width || size.height !== image.height) {
    throw new Error(`a valid ${format}'s size is ${size && `${size.width}x${size.height}`}`);
  }
}

let decoded = 0;
/** PNGs whose size is told though their pixels do not decode, as nothing before them is wrong. */
let sizedAlone = 0;
const started = performance.now();
for (let i = 0; i < caseCount; i++) {
  const picked = seeds[below(seeds.length)];
  let data = picked.data;
  if (picked.format === "png" && below(3) === 0) {
    data = withRows(data, (rows) => mutate(new Uint8Array(rows)));
  } else {
    for (let n = 1 + below(3); n > 0; n--) {
      data = mutate(data);
    }

    if (picked.format === "png" && below(4) !== 0) {
      data = withCrcs(data);
    }
  }

  const damaged = below(6) === 0 ? damagedPng() : null;
  data = damaged?.data ?? data;

  // A file is sometimes named as another format, as a SWF's tag or a load's sniffing may.
  const format: Format = damaged
    ? "png"
    : below(10) === 0
      ? (["png", "jpeg", "gif"] as const)[below(3)]
      : picked.format;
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

  const size = imageSize(data, format, LIMIT);
  if (
    image ? size?.width !== image.width || size.height !== image.height : size && format !== "png"
  ) {
    throw new Error(
      `case ${i}: ${size?.width}x${size?.height} told, ${image?.width}x${image?.height} decoded`,
    );
  } else if (size && !image) {
    sizedAlone++;
  }

  if (damaged) {
    const { rgba, came } = damaged;
    const wrong = came.find((at) =>
      [0, 1, 2, 3].some((k) => image?.rgba[at * 4 + k] !== rgba[at * 4 + k]),
    );
    if (!image || wrong !== undefined) {
      throw new Error(
        `case ${i}: a PNG damaged in its data ${image ? `is wrong at pixel ${wrong}` : "is refused"}`,
      );
    }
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
  `${caseCount} malformed images: ${decoded} decoded, ${caseCount - decoded} refused, ` +
    `${sizedAlone} of them only once their size was told, no trap ` +
    `(${Math.round(performance.now() - started)} ms)`,
);
