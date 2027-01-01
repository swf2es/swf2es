import assert from "node:assert/strict";
import { test } from "node:test";
import type { SoundPacket } from "../../../../../packages/format/dist/index.js";
import { decodeAdpcm } from "../../../../../packages/native/dist/audio/index.js";
import {
  decodeAdpcmPart,
  PART,
  partsOf,
} from "../../../../../packages/player/dist/media/stream/parts.js";

const packet = (
  codec: SoundPacket["codec"],
  data: Uint8Array,
  channels: 1 | 2 = 1,
  sampleSize: 8 | 16 = 16,
): SoundPacket => ({
  type: "sound",
  time: 0,
  at: 0,
  codec,
  format: { sampleRate: 22050, sampleSize, channels },
  data,
});

/** Bytes that repeat in no hurry, for a packet of ADPCM whose codes are of `bits`. */
function codes(length: number, bits: number): Uint8Array {
  const data = Uint8Array.from({ length }, (_, i) => (Math.imul(i + 7, 0x9e3779b1) >>> 17) & 255);
  data[0] = (data[0] & 0x3f) | ((bits - 2) << 6);
  return data;
}

test("ADPCM's parts are the samples of all of it, whatever bits its packets start and end at", () => {
  for (const bits of [2, 3, 4, 5]) {
    for (const channels of [1, 2] as const) {
      const one = channels * (22 + 4095 * bits);
      // None, a header cut short, a header alone, and around where one packet ends and the next begins.
      const lengths = [0, 1, 5, 6, 7, 100, 3 * one + 5].concat(
        [one, one + 22 * channels, 2 * one].flatMap((n) => [n - 9, n, n + 1, n + 2, n + 9, n + 17]),
      );
      for (const n of lengths) {
        const data = codes(n < 200 ? n : Math.ceil(n / 8), bits);
        const parts = partsOf(packet("adpcm", data, channels));
        const samples = parts.flatMap((part) => [...decodeAdpcmPart(part, channels)]);
        assert.deepEqual(samples, [...decodeAdpcm(data, channels)], `${bits} ${channels} ${n}`);
        assert.ok(parts.every((part) => part.samples <= PART));
      }
    }
  }
});

test("PCM and Nellymoser are cut at whole blocks, and what is left of one is dropped", () => {
  const sizes = (of: SoundPacket) => partsOf(of).map(({ data, samples }) => [data.length, samples]);
  const [bytes, rest] = [new Uint8Array(4 * PART * 2 + 7), 1];
  assert.deepEqual(sizes(packet("pcm", bytes, 2)), [
    [4 * PART, PART],
    [4 * PART, PART],
    [4 * rest, rest],
  ]);
  assert.deepEqual(sizes(packet("pcm", bytes.subarray(0, 5), 1, 8)), [[5, 5]]);
  assert.deepEqual(sizes(packet("nellymoser", new Uint8Array(17 * 64 + 63))), [
    [1024, PART],
    [64, 256],
  ]);
  assert.deepEqual(sizes(packet("nellymoser", new Uint8Array(63))), []);
  assert.deepEqual(sizes(packet("speex", bytes)), []);
  assert.deepEqual(sizes({ ...packet("aac", bytes), format: null }), []);
});
