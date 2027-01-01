// Small video files for the tests of streams, written by hand: pictures of one grey each, which
// says their number, sound of silence, and script tags. Their times are whatever a test wants.
import { flv, flvTag } from "./flv-writer.ts";
import { BitWriter } from "./swf-writer.ts";

/** The grey a picture's number is told by: apart enough to survive the conversion to RGB. */
const luma = (n: number): number => 16 + n * 2;

/** The number of a picture of numbered(), by its first pixel. */
export const numberOf = (pixels: Uint8Array): number => Math.round((pixels[0] * 219) / 255 / 2);

/**
 * A Sorenson H.263 frame all of one grey, which tells its number, below
 * 110. One that is no key frame has only its first block and leaves the
 * others as the frame before it had them.
 */
export function numbered(n: number, { key = true, width = 16, height = 16 } = {}): Uint8Array {
  const bits = new BitWriter()
    .ub(17, 1)
    .ub(5, 0)
    .ub(8, n & 255)
    // The size in 8 bits each way.
    .ub(3, 0)
    .ub(8, width)
    .ub(8, height)
    .ub(2, key ? 0 : 1)
    .ub(1, 0)
    .ub(5, 4)
    .ub(1, 0);
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  // 128 is written as 255.
  const grey = luma(n) === 128 ? 255 : luma(n);
  for (let i = 0; i < blocks; i++) {
    if (key) {
      bits.ub(1, 1);
    } else if (i === 0) {
      bits.ub(1, 0).ub(5, 3);
    } else {
      bits.ub(1, 1);
      continue;
    }

    // No coefficients but the first of each of its four blocks of luma and two of chroma.
    bits.ub(4, 3);
    for (const level of [grey, grey, grey, grey, 255, 255]) {
      bits.ub(8, level);
    }
  }

  return bits.done();
}

/** A video tag at `time` ms; `codec` is FLV's number, 2 for Sorenson's. */
export function videoTag(
  time: number,
  frame: Uint8Array,
  { key = true, codec = 2 } = {},
): Uint8Array {
  return flvTag(9, [((key ? 1 : 2) << 4) | codec, ...frame], { time });
}

/** How long a sound tag of soundTag() lasts, in ms. */
export const SOUND_MS = 32;

/** A sound tag at `time` ms: a block of Nellymoser at 8 kHz, or of FLV's `codec`. */
export function soundTag(time: number, codec = 5): Uint8Array {
  return flvTag(8, [(codec << 4) | 2, ...new Uint8Array(64)], { time });
}

type Scripted = number | string | boolean | null | { [name: string]: Scripted };

const u16 = (n: number): number[] => [n >> 8, n & 255];
const text = (value: string): number[] => {
  const bytes = new TextEncoder().encode(value);
  return [...u16(bytes.length), ...bytes];
};

function amf0(value: Scripted): number[] {
  switch (typeof value) {
    case "number":
      return [0, ...new Uint8Array(new Float64Array([value]).buffer).reverse()];
    case "string":
      return [2, ...text(value)];
    case "boolean":
      return [1, value ? 1 : 0];
    default: {
      if (value === null) {
        return [5];
      }

      const fields = Object.entries(value).flatMap(([name, field]) => [
        ...text(name),
        ...amf0(field),
      ]);
      return [3, ...fields, 0, 0, 9];
    }
  }
}

/** A script tag at `time` ms: AMF0 `values`, the first the handler's name. */
export function scriptTag(time: number, ...values: Scripted[]): Uint8Array {
  return flvTag(18, values.flatMap(amf0), { time });
}

export interface StreamFile {
  /** How long its pictures go on, and its sound, in ms: the time of the last is less. */
  video?: number;
  sound?: number;
  /** ms from one picture to the next, and from one key frame to the next. Their numbers go to 99 and round again. */
  frame?: number;
  key?: number;
  width?: number;
  height?: number;
  /** onMetaData's width and height; null for a file without it. */
  meta?: { width: number; height: number } | null;
  /** More tags, each in its place by its time, before the pictures and sounds of it. */
  more?: readonly { time: number; tag: Uint8Array }[];
}

/** Tags with their times, in the order a file has them: by time, script tags first. */
export function streamTags({
  video = 0,
  sound = 0,
  frame = 100,
  key = 1000,
  width = 16,
  height = 16,
  meta = { width, height },
  more = [],
}: StreamFile): { time: number; tag: Uint8Array }[] {
  const tags = [...more];
  if (meta) {
    tags.unshift({ time: 0, tag: scriptTag(0, "onMetaData", { ...meta, duration: video / 1000 }) });
  }

  for (let time = 0, n = 0; time < video; time += frame, n++) {
    const options = { key: time % key === 0, width, height };
    tags.push({ time, tag: videoTag(time, numbered(n % 100, options), options) });
  }

  for (let n = 0; n * SOUND_MS < sound; n++) {
    tags.push({ time: n * SOUND_MS, tag: soundTag(n * SOUND_MS) });
  }

  return tags.sort((a, b) => a.time - b.time);
}

export const streamFile = (file: StreamFile): Uint8Array =>
  flv(streamTags(file).map(({ tag }) => tag));
