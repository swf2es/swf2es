import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ArrivingMp3,
  type Mp3Frames,
  mp3Frames,
  mp3HeaderFrame,
  mp3Start,
} from "../../../../packages/player/dist/media/mp3.js";

const sound = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../player/sounds/${name}`, import.meta.url)));
const tone = sound("tone.mp3");

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }

  return out;
};

/** The whole frames back to back, a Xing, Info or VBRI header's too, as extract.ts decodes them. */
const wholeFrames = (bytes: Uint8Array, mp3: Mp3Frames) => {
  const parts: Uint8Array[] = [];
  for (let i = 0; i < mp3.whole.length; i += 2) {
    parts.push(bytes.subarray(mp3.whole[i], mp3.whole[i + 1]));
  }

  return concat(...parts);
};

/** About three seconds: the tone's frames ten times over. */
const long = concat(...Array.from({ length: 10 }, () => tone));
const middle = mp3Frames(tone)?.whole[8] ?? 0;

/** An ID3v2 tag of `body`. */
const id3 = (body: Uint8Array) =>
  concat(new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, body.length]), body);

test("an MP3's frames are counted by their headers, a frame cut short too", () => {
  const all = mp3Frames(tone);
  assert.deepEqual(
    [all?.rate, all?.channels, all?.samplesPerFrame, all?.frames, all?.end],
    [44100, 2, 1152, 11, tone.length],
  );
  const cut = mp3Frames(tone.subarray(0, 1000));
  assert.deepEqual([cut?.frames, cut?.end, cut?.whole.length], [4, 940, 6]);
  assert.equal(mp3Frames(new TextEncoder().encode("not an mp3")), null);

  // A LAME header frame is found, for the decode to keep from the browser.
  assert.equal(mp3HeaderFrame(tone), null);
  assert.deepEqual(mp3HeaderFrame(sound("tone-tagged.mp3")), [0, 313]);
});

test("an MP3 starts at its first frame or tag, past what comes before", () => {
  const zeros = new Uint8Array(417);
  assert.equal(mp3Start(tone), 0);
  assert.equal(mp3Start(concat(zeros, tone)), 417);
  // A tag in front is the browser's to read, and one behind other bytes is passed by.
  const tag = id3(new Uint8Array(20));
  assert.equal(mp3Start(concat(tag, tone)), 0);
  assert.equal(mp3Start(concat(zeros, tag, tone)), 417 + tag.length);
  assert.equal(mp3Start(new TextEncoder().encode("not an mp3")), 0);
  assert.equal(mp3Start(new Uint8Array(0)), 0);
});

test("bytes added read on from where the frames before stopped, as the whole would read", () => {
  const first = mp3Frames(long.subarray(0, 1000));
  const more = mp3Frames(long, first);
  assert.deepEqual(more, mp3Frames(long));
  assert.equal(more?.frames, 110);
});

test("frames run on past bytes between them, and past a tag with a header in it", () => {
  const junk = concat(
    long.subarray(0, middle),
    new Uint8Array(7).fill(0x55),
    long.subarray(middle),
  );
  assert.equal(mp3Frames(junk)?.frames, 110);

  // A header a tag holds is no frame: the tag is passed over, and left out of what is decoded.
  const fake = id3(new Uint8Array([0xff, 0xfb, 0x70, 0x04, 1, 2, 3, 4]));
  const tagged = concat(long.subarray(0, middle), fake, long.subarray(middle));
  const frames = mp3Frames(tagged);
  assert.equal(frames?.frames, 110);
  assert.deepEqual(frames && wholeFrames(tagged, frames), long);
});

test("bytes of another format, a header-like run in them or not, have no frames", () => {
  const wav = concat(
    new TextEncoder().encode("RIFF\x24\x10\x00\x00WAVEfmt "),
    new Uint8Array(64),
    new Uint8Array([0xff, 0xfb, 0x70, 0x04]),
    new Uint8Array(4000).map((_, i) => (i * 37) & 0x7f),
  );
  assert.equal(mp3Frames(wav), null);
});

test("an MP3 read as it arrives, in pieces of any size, is the one read whole", () => {
  const junk = new Uint8Array(600).fill(0xff);
  const inputs = {
    tone,
    tagged: sound("tone-tagged.mp3"),
    "after a tag": concat(id3(new Uint8Array(100)), long),
    "after junk": concat(junk, tone),
    "junk inside": concat(tone, junk, tone),
    cut: long.subarray(0, 1000),
    "an ID3v1 behind": concat(tone, new Uint8Array(128).fill(0x54)),
    text: new TextEncoder().encode("not an mp3, however long it goes on and on"),
  };
  for (const [name, bytes] of Object.entries(inputs)) {
    const all = mp3Frames(bytes);
    for (const size of [1, 7, 100, 1000, bytes.length]) {
      const arriving = new ArrivingMp3();
      let before = 0;
      for (let at = 0; at < bytes.length; at += size) {
        arriving.append(bytes.subarray(at, at + size));
        // What was there to play stays there.
        assert.ok(arriving.whole.length >= before, name);
        before = arriving.whole.length;
      }

      arriving.finish();
      const what = `${name} by ${size}`;
      assert.deepEqual(arriving.bytes, bytes, what);
      assert.deepEqual(arriving.whole, all?.whole ?? [], what);
      assert.deepEqual(
        [arriving.rate, arriving.samplesPerFrame, arriving.frames],
        all ? [all.rate, all.samplesPerFrame, all.frames] : [0, 0, 0],
        what,
      );
    }
  }
});

test("the frames taken as an MP3 arrives are the same, each at its place, and not kept", () => {
  const junk = new Uint8Array(600).fill(0xff);
  const bytes = concat(id3(new Uint8Array(100)), long, junk, tone);
  const { whole = [] } = mp3Frames(bytes) ?? {};
  for (const size of [7, 100, 1000, bytes.length]) {
    const arriving = new ArrivingMp3();
    const places: number[] = [];
    const take = () => {
      for (const { at, data } of arriving.take()) {
        places.push(at, at + data.length);
        assert.ok(data.every((byte, i) => byte === bytes[at + i]));
      }
    };
    for (let at = 0; at < bytes.length; at += size) {
      arriving.append(bytes.subarray(at, at + size));
      take();
      assert.ok(arriving.bytes.length < 1000 + size, `${arriving.bytes.length} left of ${size}`);
    }

    arriving.finish();
    take();
    assert.deepEqual(places, whole, `by ${size}`);
    assert.deepEqual(arriving.take(), []);
  }
});

test("a stream's last frame is left out where something that is no sound follows it", () => {
  const frames = (bytes: Uint8Array) => {
    const arriving = new ArrivingMp3();
    arriving.append(bytes);
    arriving.finish();
    arriving.leaveOutFollowed();
    return [arriving.whole.length / 2, Math.round(arriving.durationMs)];
  };
  assert.deepEqual(frames(tone), [11, 287]);
  assert.deepEqual(frames(concat(tone, new Uint8Array(1))), [10, 261]);
  assert.deepEqual(frames(concat(tone, new Uint8Array(128).fill(0x54))), [10, 261]);
  assert.deepEqual(frames(concat(tone, tone.subarray(0, 4))), [11, 287]);
  assert.deepEqual(frames(concat(tone, tone.subarray(0, 200))), [11, 287]);
  assert.deepEqual(frames(new Uint8Array(9)), [0, 0]);
});
