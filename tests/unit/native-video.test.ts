import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { nativeMemory } from "@swf2es/native/memory";
import {
  DECODE_RESULTS,
  FRAME_KINDS,
  prepareVideo,
  VIDEO_CODECS,
  VideoDecoder,
} from "@swf2es/native/video";
import { giantFrame, videoFile } from "../player/videos.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
assert.equal(await prepareVideo(), true);

/** A decoder of `name`'s codec, and its frames. */
function opened(name: string): { decoder: VideoDecoder; frames: Uint8Array[] } {
  const { codec, frames } = videoFile(name);
  return { decoder: new VideoDecoder(codec, 4096, 4096), frames };
}

const { key, inter, droppable, empty, broken } = FRAME_KINDS;

for (const [name, width, height, kinds] of [
  ["sorenson", 80, 64, { 0: key, 8: key }],
  ["sorenson-odd", 97, 51, { 0: key }],
  ["sorenson-fixed", 160, 120, { 0: key }],
  ["sorenson-wide", 264, 20, { 0: key }],
  ["sorenson-droppable", 64, 48, { 0: key, 7: droppable }],
  ["vp6-simple", 64, 48, { 0: key, 8: key }],
  ["vp6-advanced", 80, 48, { 0: key, 10: key }],
  ["vp6-huffman", 64, 64, { 0: key, 10: key }],
] as [string, number, number, Record<number, number>][]) {
  test(`${name}'s frames are told apart, and decode to opaque pictures of ${width} by ${height}`, () => {
    const { decoder, frames } = opened(name);
    let pixels: Uint8Array | null = null;
    for (const [i, frame] of frames.entries()) {
      assert.equal(decoder.kind(frame), kinds[i] ?? inter, `frame ${i}`);
      assert.equal(decoder.decode(frame), DECODE_RESULTS.decoded, `frame ${i}`);
      assert.deepEqual([decoder.width, decoder.height], [width, height]);

      const before: Uint8Array | null = pixels;
      pixels = decoder.pixels(0, pixels);
      assert.ok(pixels);
      assert.equal(pixels.length, width * height * 4);
      assert.ok(before === null || before === pixels, "the bytes given are written over");
      assert.ok(pixels.every((byte, at) => at % 4 !== 3 || byte === 255));
    }

    decoder.close();
  });
}

test("VP6 with alpha decodes to premultiplied pictures that are clear in parts", () => {
  const { decoder, frames } = opened("vp6-alpha");
  for (const [i, frame] of frames.entries()) {
    assert.equal(decoder.kind(frame), i === 0 || i === 5 ? key : inter, `frame ${i}`);
    assert.equal(decoder.decode(frame), DECODE_RESULTS.decoded, `frame ${i}`);

    const pixels = decoder.pixels(0);
    assert.ok(pixels);
    assert.equal(pixels.length, 80 * 64 * 4);
    const alphas = new Set<number>();
    for (let at = 0; at < pixels.length; at += 4) {
      alphas.add(pixels[at + 3]);
      assert.ok(Math.max(pixels[at], pixels[at + 1], pixels[at + 2]) <= pixels[at + 3]);
    }

    assert.ok(alphas.has(0) && alphas.has(255) && alphas.size > 100, `${alphas.size} alphas`);
  }

  decoder.close();
});

test("a part of a picture is its top left, and none is larger than it", () => {
  const { decoder, frames } = opened("vp6-huffman");
  decoder.decode(frames[0]);
  const whole = decoder.pixels(0);
  assert.ok(whole);
  for (const [width, height] of [
    [50, 60],
    [64, 10],
    [1, 1],
    [64, 64],
  ]) {
    const part: Uint8Array | null = decoder.pixels(0, null, width, height);
    assert.equal(part?.length, width * height * 4);
    for (let y = 0; y < height; y++) {
      const row: Uint8Array = whole.subarray(y * 64 * 4, (y * 64 + width) * 4);
      assert.deepEqual(part.subarray(y * width * 4, (y + 1) * width * 4), row, `row ${y}`);
    }
  }

  assert.throws(() => decoder.pixels(0, null, 65, 64), RangeError);
  assert.throws(() => decoder.pixels(0, null, 64, 65), RangeError);
  assert.equal(decoder.ended, false);
  decoder.close();
  assert.equal(decoder.pixels(0, null, 50, 60), null);
});

test("a decoder has no picture before its first frame, after a reset, and once closed", () => {
  const { decoder, frames } = opened("sorenson");
  assert.equal(decoder.pixels(0), null);
  assert.deepEqual([decoder.width, decoder.height], [0, 0]);
  assert.equal(decoder.decode(frames[1]), DECODE_RESULTS.noReference);
  assert.equal(decoder.decode(frames[0]), DECODE_RESULTS.decoded);
  assert.equal(decoder.width, 80);

  decoder.reset();
  assert.equal(decoder.pixels(0), null);
  assert.equal(decoder.decode(frames[1]), DECODE_RESULTS.noReference);

  assert.equal(decoder.ended, false);
  decoder.close();
  decoder.close();
  assert.equal(decoder.ended, true);
  assert.equal(decoder.decode(frames[0]), DECODE_RESULTS.trapped);
  assert.equal(decoder.pixels(0), null);
});

test("a broken or too large frame leaves the last picture", () => {
  const { codec, frames } = videoFile("sorenson");
  const decoder = new VideoDecoder(codec, 80, 64);
  decoder.decode(frames[0]);
  const first = decoder.pixels(0);
  assert.equal(decoder.kind(new Uint8Array(0)), empty);
  assert.equal(decoder.decode(new Uint8Array(0)), DECODE_RESULTS.repeated);
  assert.equal(decoder.kind(frames[1].subarray(0, 3)), broken);
  assert.equal(decoder.decode(frames[1].subarray(0, 3)), DECODE_RESULTS.broken);
  assert.equal(decoder.decode(videoFile("sorenson-odd").frames[0]), DECODE_RESULTS.tooLarge);
  assert.deepEqual(decoder.pixels(0), first);
  decoder.close();
});

test("deblocking changes the picture, and not what the next frame builds on", () => {
  const plain = opened("sorenson");
  const other = opened("sorenson");
  for (let i = 0; i < 4; i++) {
    plain.decoder.decode(plain.frames[i]);
    other.decoder.decode(other.frames[i]);
    assert.notDeepEqual(other.decoder.pixels(1), other.decoder.pixels(2));
  }

  assert.deepEqual(other.decoder.pixels(0), plain.decoder.pixels(0));
  plain.decoder.close();
  other.decoder.close();
});

test("a codec there is no decoder for is refused", () => {
  for (const codec of [0, 1, 3, 6, 7]) {
    assert.throws(() => new VideoDecoder(codec, 80, 64), RangeError);
  }

  assert.equal(VIDEO_CODECS.sorenson, 2);
});

/** nativeMemory once what is let go of is collected. */
async function heldMemory(): Promise<number> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    gc();
  }

  return nativeMemory();
}

test("the module's memory goes with its last decoder", async () => {
  const before = await heldMemory();
  const one = opened("sorenson");
  const two = opened("sorenson-fixed");
  one.decoder.close();
  assert.ok((await heldMemory()) > before);
  assert.equal(two.decoder.decode(two.frames[0]), DECODE_RESULTS.decoded);
  two.decoder.close();
  assert.equal(await heldMemory(), before);
});

test("a trap ends every decoder of the instance, and no other", () => {
  const { decoder, frames } = opened("sorenson");
  decoder.decode(frames[0]);

  // The module runs out of memory for a picture of 65520 by 65520.
  const huge = new VideoDecoder(VIDEO_CODECS.sorenson, 0xffff, 0xffff);
  assert.equal(huge.decode(giantFrame()), DECODE_RESULTS.trapped);
  assert.equal(huge.ended, true);
  assert.equal(decoder.ended, true);
  assert.equal(decoder.decode(frames[1]), DECODE_RESULTS.trapped);
  assert.equal(decoder.kind(frames[0]), broken);

  const after = opened("sorenson");
  assert.equal(after.decoder.decode(frames[0]), DECODE_RESULTS.decoded);
  huge.close();
  decoder.close();
  assert.equal(after.decoder.ended, false);
  assert.equal(after.decoder.decode(frames[1]), DECODE_RESULTS.decoded);
  after.decoder.close();
});
