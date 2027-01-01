// Writes H.264 for tests, as FLV and MP4 have it. Every macroblock is either
// plain samples (I_PCM) or as in the picture before it (P_Skip), so that any
// decoder gives the very samples back, and no encoder is needed.
import { flvTag } from "./flv-writer.ts";

class Bits {
  readonly bytes: number[] = [];
  private count = 0;

  u(value: number, bits: number): this {
    for (let i = bits - 1; i >= 0; i--) {
      if (this.count % 8 === 0) {
        this.bytes.push(0);
      }

      if (Math.floor(value / 2 ** i) % 2 === 1) {
        this.bytes[this.bytes.length - 1] |= 128 >> (this.count % 8);
      }

      this.count++;
    }

    return this;
  }

  /** Exp-Golomb, as most of H.264's numbers are. */
  ue(...values: number[]): this {
    for (const value of values) {
      const bits = 31 - Math.clz32(value + 1);
      this.u(0, bits).u(value + 1, bits + 1);
    }

    return this;
  }

  align(): this {
    return this.u(0, (8 - (this.count % 8)) % 8);
  }

  raw(bytes: readonly number[]): this {
    for (const byte of bytes) {
      this.u(byte, 8);
    }

    return this;
  }

  end(): number[] {
    this.u(1, 1).align();
    return this.bytes;
  }
}

/** A NAL unit of `type`, with the bytes that keep start codes out of it. */
function nal(importance: number, type: number, payload: readonly number[]): number[] {
  const unit = [(importance << 5) | type];
  let zeros = 0;
  for (const byte of payload) {
    if (zeros >= 2 && byte <= 3) {
      unit.push(3);
      zeros = 0;
    }

    unit.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }

  return unit;
}

export interface H264Format {
  /** The size, cut from whole macroblocks at the right and at the bottom. */
  width: number;
  height: number;
  /** The shape of a pixel, its width and its height; square by default. */
  aspect?: [number, number];
  /** ITU's number of the matrix the colours are made by, 1 for BT.709 and 6 for BT.601; none by default. */
  matrix?: number;
  /** Whether samples go from 0 to 255; by default that is not told either. */
  full?: boolean;
  /** How many pictures come after one that is decoded later: 0 by default. */
  reorder?: number;
}

/** What a decoder has to know of a stream: an AVCDecoderConfigurationRecord, for WebCodecs its `description`. */
function h264Setup(format: H264Format): Uint8Array {
  const { width, height, aspect, matrix, full, reorder = 0 } = format;
  const [across, down] = [Math.ceil(width / 16), Math.ceil(height / 16)];
  // Main profile, level 3; 8 bits of frame_num and of the order.
  const [profile, compatible, level] = [77, 0, 30];
  const sps = new Bits().raw([profile, compatible, level]);
  sps.ue(0, 4, 0, 4, 2).u(0, 1);
  sps.ue(across - 1, down - 1).u(3, 2);
  const cut = [0, (across * 16 - width) / 2, 0, (down * 16 - height) / 2];
  const cuts = cut.some((side) => side > 0);
  sps.u(cuts ? 1 : 0, 1);
  if (cuts) {
    sps.ue(...cut);
  }

  // What is told of its use: the pixels' shape, the colours, and how far pictures are out of order.
  sps.u(1, 1).u(aspect ? 1 : 0, 1);
  if (aspect) {
    sps.u(255, 8).u(aspect[0], 16).u(aspect[1], 16);
  }

  const colours = matrix !== undefined || full !== undefined;
  sps.u(0, 1).u(colours ? 1 : 0, 1);
  if (colours) {
    sps
      .u(5, 3)
      .u(full ? 1 : 0, 1)
      .u(matrix === undefined ? 0 : 1, 1);
    if (matrix !== undefined) {
      sps.raw([matrix, matrix, matrix]);
    }
  }

  sps.u(0, 5).u(3, 2).ue(0, 0, 10, 10, reorder, 2);
  const pps = new Bits().ue(0, 0).u(0, 2).ue(0, 0, 0).u(0, 3).ue(0, 0, 0).u(4, 3);
  const sets = [nal(3, 7, sps.end()), nal(3, 8, pps.end())];
  return Uint8Array.from([
    ...[1, profile, compatible, level, 0xff, 0xe1],
    ...sets.flatMap((set, i) => [...(i > 0 ? [1] : []), set.length >> 8, set.length & 255, ...set]),
  ]);
}

/** A colour as it is coded: Y, U and V. */
export type Yuv = readonly [number, number, number];

export interface H264Picture {
  /** The colour of the macroblock at a column and a row; null for as in the picture before, in one that is no key. */
  paint(column: number, row: number): Yuv | null;
  key: boolean;
  /** Counts the pictures since the key frame that others build on, before this one. */
  number: number;
  /** Its place among those shown since the key frame. */
  order: number;
  /** Whether others build on it. */
  referred?: boolean;
  /** Tells a key frame from the one before it: 0 or 1. */
  id?: number;
}

/** A picture as a decoder takes it: one slice, its length before it. */
function h264Frame({ width, height }: H264Format, picture: H264Picture): Uint8Array {
  const { paint, key, number, order, referred = true, id = 0 } = picture;
  const [columns, rows] = [Math.ceil(width / 16), Math.ceil(height / 16)];
  const colours = Array.from({ length: columns * rows }, (_, i) =>
    paint(i % columns, Math.floor(i / columns)),
  );
  // Only a slice that leaves something as it was is a P one.
  const whole = colours.every((colour) => colour);
  const bits = new Bits().ue(0, whole ? 7 : 5, 0).u(number & 255, 8);
  if (key) {
    bits.ue(id).u((order * 2) & 255, 8);
  } else {
    bits.u((order * 2) & 255, 8).u(0, whole ? 0 : 2);
  }

  if (referred) {
    bits.u(0, key ? 2 : 1);
  }

  // No change of the quantizer, and no filter over the edges of blocks.
  bits.ue(0, 1);
  let skipped = 0;
  for (const colour of colours) {
    if (!colour) {
      skipped++;
      continue;
    }

    if (!whole) {
      bits.ue(skipped);
      skipped = 0;
    }

    const [y, u, v] = colour;
    bits.ue(whole ? 25 : 30).align();
    bits.raw([...Array(256).fill(y), ...Array(64).fill(u), ...Array(64).fill(v)]);
  }

  if (skipped > 0) {
    bits.ue(skipped);
  }

  const unit = nal(referred ? 2 : 0, key ? 5 : 1, bits.end());
  const length = unit.length;
  return Uint8Array.from([
    length >>> 24,
    (length >> 16) & 255,
    (length >> 8) & 255,
    length & 255,
    ...unit,
  ]);
}

/** H.264 in an FLV: `kind` 0 for setup data, 1 for a frame, shown `delay` ms after its time. */
function h264Tag(
  time: number,
  data: Uint8Array,
  { key = true, delay = 0, kind = 1 } = {},
): Uint8Array {
  const head = [
    (key ? 0x10 : 0x20) | 7,
    kind,
    (delay >> 16) & 255,
    (delay >> 8) & 255,
    delay & 255,
  ];
  return flvTag(9, [...head, ...data], { time });
}

/** AAC in an FLV: `kind` 0 for setup data, 1 for a frame. */
const aacTag = (time: number, data: Uint8Array, kind = 1): Uint8Array =>
  flvTag(8, [0xaf, kind, ...data], { time });

/** `bytes`, AAC as ffmpeg writes it to a file (ADTS), as an FLV's tags: setup data, then a frame each. */
export function aacTags(bytes: Uint8Array): { time: number; tag: Uint8Array }[] {
  const rates = [96, 88.2, 64, 48, 44.1, 32, 24, 22.05, 16, 12, 11.025, 8];
  const type = (bytes[2] >> 6) + 1;
  const rate = (bytes[2] >> 2) & 15;
  const channels = ((bytes[2] & 1) << 2) | (bytes[3] >> 6);
  const setup = Uint8Array.of((type << 3) | (rate >> 1), ((rate & 1) << 7) | (channels << 3));
  const tags = [{ time: 0, tag: aacTag(0, setup, 0) }];
  for (let at = 0, n = 0; at < bytes.length; n++) {
    const length = ((bytes[at + 3] & 3) << 11) | (bytes[at + 4] << 3) | (bytes[at + 5] >> 5);
    const time = Math.floor((n * 1024) / rates[rate]);
    tags.push({ time, tag: aacTag(time, bytes.subarray(at + 7, at + length)) });
    at += length;
  }

  return tags;
}

export interface H264File extends Partial<H264Format> {
  /** How many pictures, and how many from one key frame to the next. */
  count: number;
  key?: number;
  /** How long each is shown, in ms, or the time of each. */
  frame?: number | readonly number[];
  /** How many pictures are shown before one that is decoded ahead of them. */
  between?: number;
  /** The colour of a macroblock of the n-th picture; by default all the grey that numberOf() reads n from. */
  paint?(n: number, column: number, row: number): Yuv | null;
}

/** The grey of the n-th picture, as numbered()'s (stream-media.ts). */
export const greyOf = (n: number): Yuv => [16 + (n % 100) * 2, 128, 128];

/** An FLV's tags of `count` pictures in the order they are decoded, setup data first. */
export function h264Tags(file: H264File): { time: number; tag: Uint8Array }[] {
  const { count, frame = 100, key = 10, between = 0, paint = (n) => greyOf(n) } = file;
  const timeOf = (n: number) => Math.round(typeof frame === "number" ? n * frame : frame[n]);
  // A picture is decoded in time for all shown after it.
  const later = between > 0 ? timeOf(1) - timeOf(0) : 0;
  const format = { width: 16, height: 16, reorder: between > 0 ? 1 : 0, ...file };
  const tags = [{ time: 0, tag: h264Tag(0, h264Setup(format), { kind: 0 }) }];
  for (let group = 0; group < count; group += key) {
    const end = Math.min(count, group + key);
    const pictures = [{ n: group, referred: true }];
    for (let n = group + 1; n < end; n += between + 1) {
      const ahead = Math.min(n + between, end - 1);
      pictures.push({ n: ahead, referred: true });
      for (let i = n; i < ahead; i++) {
        pictures.push({ n: i, referred: false });
      }
    }

    let number = 0;
    pictures.forEach(({ n, referred }, i) => {
      const isKey = i === 0;
      const time = timeOf(group + i);
      const data = h264Frame(format, {
        paint: (column, row) => paint(n, column, row),
        key: isKey,
        number,
        order: n - group,
        referred,
        id: (group / key) % 2,
      });
      const delay = timeOf(n) + later - time;
      tags.push({ time, tag: h264Tag(time, data, { key: isKey, delay }) });
      number += referred ? 1 : 0;
    });
  }

  return tags;
}
