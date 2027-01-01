import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { VideoPacket } from "@swf2es/format";
import { DECODE_RESULTS, VIDEO_CODECS, VideoDecoder } from "@swf2es/native/video";
import { loadDecoders } from "../../../../../packages/player/dist/media/embedded-video.js";
import { Pictures, playsVideo } from "../../../../../packages/player/dist/media/stream/pictures.js";
import { giantFrame, videoFile } from "../../../../player/videos.ts";
import { numbered, numberOf } from "../../../../stream-media.ts";

await loadDecoders();

/** How many decoders are open, and what stands in for decoding a frame. */
let open = 0;
let decoded = 0;
let instead: ((decode: () => number) => number) | null = null;
const { decode, close } = VideoDecoder.prototype;
VideoDecoder.prototype.decode = function (frame) {
  decoded++;
  const own = () => decode.call(this, frame);
  return instead ? instead(own) : own();
};
VideoDecoder.prototype.close = function () {
  open--;
  close.call(this);
};

beforeEach(() => {
  open = 0;
  decoded = 0;
  instead = null;
});

const frame = (time: number, data: Uint8Array, more: Partial<VideoPacket> = {}): VideoPacket => ({
  type: "video",
  time,
  at: 0,
  codec: "sorenson",
  key: true,
  data,
  delay: 0,
  cutWidth: 0,
  cutHeight: 0,
  ...more,
});

function shown(): { pictures: Pictures; sizes: string[]; picture: () => number } {
  const sizes: string[] = [];
  const pictures = new Pictures((resized) => {
    const { width, height } = pictures.source;
    sizes.push(`${width}x${height}${resized ? "!" : ""}`);
  });
  const picture = () => {
    const now = pictures.source.picture;
    return now && "pixels" in now ? numberOf(now.pixels) : -1;
  };
  return { pictures, sizes, picture };
}

test("the frame nearest the time is shown, and those passed over are decoded from the last key on", () => {
  const { pictures, picture } = shown();
  for (let n = 0; n < 20; n++) {
    pictures.append(frame(n * 100, numbered(n, { key: n % 10 === 0 }), { key: n % 10 === 0 }), 0);
  }

  pictures.show(0);
  assert.equal(picture(), 0);
  pictures.show(49);
  assert.equal(decoded, 1, "nothing new is due");
  pictures.show(50);
  assert.deepEqual([picture(), decoded], [1, 2]);
  // From the key frame at 1000 to 1300: four, not twelve.
  pictures.show(1349);
  assert.deepEqual([picture(), decoded], [13, 6]);
  assert.deepEqual([pictures.shown, pictures.dropped], [3, 11]);
});

test("a frame that does not decode leaves the picture, and one that traps waits for a key frame", () => {
  const { pictures, picture, sizes } = shown();
  pictures.append(frame(0, numbered(1)), 0);
  pictures.show(0);
  pictures.append(frame(100, new Uint8Array(0), { key: false }), 0);
  pictures.append(frame(200, Uint8Array.of(1, 2, 3), { key: false }), 0);
  pictures.show(100);
  pictures.show(200);
  assert.deepEqual([picture(), sizes], [1, ["16x16!"]]);

  // A key frame larger than the memory a decoder may have ends the decoder, or is refused.
  pictures.append(frame(300, giantFrame()), 0);
  pictures.append(frame(400, numbered(4)), 0);
  pictures.show(300);
  assert.equal(picture(), 1);
  pictures.show(400);
  assert.deepEqual([picture(), sizes], [4, ["16x16!", "16x16"]]);
});

/** Traps the module that all decoders share. */
function trap(): void {
  const huge = new VideoDecoder(VIDEO_CODECS.sorenson, 0xffff, 0xffff);
  assert.equal(decode.call(huge, giantFrame()), DECODE_RESULTS.trapped);
  close.call(huge);
}

test("a frame that traps the module ends in the next key frame, three of them in none", () => {
  const { pictures, picture } = shown();
  const frames = (from: number, to: number) => {
    for (let n = from; n < to; n++) {
      const key = n % 3 === 0;
      pictures.append(frame(n * 100, numbered(n, { key }), { key }), 0);
      pictures.show(n * 100);
    }

    return picture();
  };
  assert.equal(frames(0, 2), 1);
  // Another video's trap is not counted, however many there are.
  for (let n = 2; n < 20; n += 6) {
    trap();
    assert.equal(frames(n, n + 1), n - 1);
    assert.equal(frames(n + 1, n + 6), n + 5);
  }

  for (let n = 20; n < 23; n++) {
    instead = (own) => {
      trap();
      return own();
    };
    assert.equal(frames(n * 3, n * 3 + 1), 19);
    instead = null;
  }

  assert.equal(frames(69, 72), 19);
});

test("a codec's change starts another decoder, and close() leaves the picture without one", () => {
  const { pictures, sizes } = shown();
  const vp6 = videoFile("vp6-simple");
  pictures.append(frame(0, numbered(0)), 0);
  pictures.append(frame(100, vp6.frames[0], { codec: "vp6" }), 0);
  pictures.show(0);
  pictures.show(100);
  assert.equal(open, -1, "the first was closed");
  assert.match(sizes[1], /!$/);
  pictures.close();
  assert.equal(open, -2);
  assert.ok(pictures.source.picture);
  assert.deepEqual([pictures.shown, pictures.dropped], [0, 0]);
  pictures.clear(false);
  assert.equal(pictures.source.picture, null);
  assert.equal(pictures.source.width, 0);
});

test("VP6's pictures are cut to the size their packets tell", () => {
  const { pictures, sizes } = shown();
  const [first] = videoFile("vp6-simple").frames;
  pictures.append(frame(0, first, { codec: "vp6" }), 0);
  pictures.append(frame(100, first, { codec: "vp6", cutWidth: 3, cutHeight: 5 }), 0);
  pictures.append(frame(200, first, { codec: "vp6", cutWidth: 4000 }), 0);
  pictures.show(0);
  pictures.show(100);
  pictures.show(200);
  const [width, height] = sizes[0].split(/[x!]/).map(Number);
  assert.deepEqual(sizes, [`${width}x${height}!`, `${width - 3}x${height - 5}!`]);
});

test("the codecs played are Flash's own, and H.264", () => {
  const plays = (["sorenson", "vp6", "vp6Alpha", "h264", "screen", "screen2", "unknown"] as const)
    .filter((codec) => playsVideo(frame(0, new Uint8Array(0), { codec })))
    .join(" ");
  assert.equal(plays, "sorenson vp6 vp6Alpha h264");
});
