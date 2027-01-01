// A sound packet cut into parts that are decoded one at a time, as they are
// about to be heard: a tag may be 16 MB, an hour of sound. How long each part
// lasts is told without decoding it.
import type { SoundPacket } from "@swf2es/format";
import { decodeAdpcm, NELLYMOSER_SAMPLES } from "@swf2es/native/audio";

/** The most samples a channel of a part: ADPCM's own packets have as many. */
export const PART = 4096;

/** Nellymoser's bytes a block. */
const NELLYMOSER_BLOCK = 64;

/** ADPCM's bits before its first packet, which tell the size of its codes, and of a packet's header a channel. */
const CODE_SIZE = 2;
const ADPCM_HEADER = 22;

export interface Part {
  data: Uint8Array;
  /** Its samples a channel. */
  samples: number;
  /** Of ADPCM: the bit of `data` it starts at, and its packet's first two bits, which tell the size of a code. */
  bit: number;
  code: number;
}

/** `packet`'s parts, in order; none for a codec that is not cut here, or for one too short for a sample. */
export function partsOf({ codec, format, data }: SoundPacket): Part[] {
  if (!format) {
    return [];
  }

  switch (codec) {
    case "pcm":
      return evenly(data, (format.sampleSize / 8) * format.channels, 1);
    case "nellymoser":
      return evenly(data, NELLYMOSER_BLOCK, NELLYMOSER_SAMPLES);
    case "adpcm":
      return adpcmPackets(data, format.channels);
    default:
      return [];
  }
}

/** `data` in parts of whole blocks, each of `size` bytes and `samples` samples a channel. */
function evenly(data: Uint8Array, size: number, samples: number): Part[] {
  const parts: Part[] = [];
  const whole = Math.floor(data.length / size);
  const blocks = PART / samples;
  for (let at = 0; at < whole; at += blocks) {
    const count = Math.min(blocks, whole - at);
    const part = data.subarray(at * size, (at + count) * size);
    parts.push({ data: part, samples: count * samples, bit: 0, code: 0 });
  }

  return parts;
}

/** ADPCM's packets: each has a header and 4095 codes a channel, the last as many as there are. */
function adpcmPackets(data: Uint8Array, channels: number): Part[] {
  const parts: Part[] = [];
  const code = data[0] >> 6;
  const frame = (code + 2) * channels;
  const header = ADPCM_HEADER * channels;
  const end = data.length * 8;
  for (let at = CODE_SIZE; at + header <= end; at += header + (PART - 1) * frame) {
    const codes = Math.min(PART - 1, Math.floor((end - at - header) / frame));
    const to = Math.ceil((at + header + codes * frame) / 8);
    parts.push({ data: data.subarray(at >> 3, to), samples: 1 + codes, bit: at & 7, code });
  }

  return parts;
}

/** `part` of a packet of ADPCM as 16-bit samples, channels interleaved: silence where it does not decode. */
export function decodeAdpcmPart({ data, samples, bit, code }: Part, channels: 1 | 2): Int16Array {
  // A sound of its own to the decoder: the codes' size, then the part's bits right after it. The
  // few bits left past its end may be codes too, whose samples are not its.
  const own = new Uint8Array(data.length + 1);
  const back = bit < CODE_SIZE ? 1 : 0;
  const shift = back ? CODE_SIZE - bit : 8 + CODE_SIZE - bit;
  for (let i = 0; i < own.length; i++) {
    const from = i - back;
    own[i] = (((data[from] ?? 0) << 8) | (data[from + 1] ?? 0)) >> shift;
  }

  own[0] = (own[0] & 0x3f) | (code << 6);
  const pcm = new Int16Array(samples * channels);
  pcm.set(decodeAdpcm(own, channels).subarray(0, pcm.length));
  return pcm;
}
