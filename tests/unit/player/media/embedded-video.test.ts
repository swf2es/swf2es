import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { DECODE_RESULTS, VIDEO_CODECS, VideoDecoder } from "@swf2es/native/video";
import type { MovieClip, VideoObject } from "../../../../packages/player/dist/display/display.js";
import type { VideoCharacter } from "../../../../packages/player/dist/display/timeline.js";
import {
  embeddedVideo,
  needsDecoders,
} from "../../../../packages/player/dist/media/embedded-video.js";
import { VideoSource } from "../../../../packages/player/dist/media/video.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Videos } from "../../../../packages/player/dist/scene/videos.js";
import { Textures } from "../../../../packages/render/dist/index.js";
import { giantFrame, type VideoFile, videoFile, videoTags } from "../../../player/videos.ts";
import * as w from "../../../swf-writer.ts";

const LIT = videoFile("lit");
const HEIGHT = 48;
const WIDTH = 80;

/** The frames decoded since the test began, as their bytes, and what stands in for decoding one. */
const decoded: Uint8Array[] = [];
let instead: ((frame: Uint8Array, decode: () => number) => number) | null = null;
const { decode } = VideoDecoder.prototype;
VideoDecoder.prototype.decode = function (frame) {
  decoded.push(frame);
  const own = () => decode.call(this, frame);
  return instead ? instead(frame, own) : own();
};

beforeEach(() => {
  decoded.length = 0;
  instead = null;
});

/** Which of `file`'s frames were decoded since the last call. */
function frames(file: VideoFile): number[] {
  return decoded
    .splice(0)
    .map((frame) => file.frames.findIndex((own) => Buffer.compare(own, frame) === 0));
}

const byRatio = (count: number, more: (ratio: number) => Uint8Array[] = () => []): Uint8Array[] =>
  Array.from({ length: count }, (_, ratio) => [
    ratio === 0
      ? w.place({ depth: 1, character: 1, ratio })
      : w.place({ depth: 1, move: true, ratio }),
    ...more(ratio),
    w.showFrame(),
  ]).flat();

/** A player of a root that shows `file`'s frames one after the other, or what `timeline` has. */
async function playing(
  file: VideoFile,
  timeline = byRatio(file.frames.length),
  [width, height] = [WIDTH, HEIGHT],
): Promise<Player> {
  const player = new Player(
    w.swf({
      width: 100,
      height: 100,
      frameRate: 24,
      frameCount: timeline.filter((tag) => tag.length === 2).length,
      tags: [w.fileAttributes(true), ...videoTags(1, file, width, height), ...timeline, w.end()],
    }),
  );
  await player.start();
  return player;
}

const videosOf = (player: Player): VideoObject[] =>
  (player.root as MovieClip).children.filter((child) => "boxWidth" in child) as VideoObject[];

const streamOf = (video: VideoObject) => video.character as VideoCharacter;

function tick(player: Player, times = 1): void {
  for (let i = 0; i < times; i++) {
    player.tick();
  }
}

/** The macroblocks of `video`'s picture that are lit; null without one. */
function lit(video: VideoObject): number | null {
  const picture = video.picture;
  if (!picture || !("pixels" in picture)) {
    return null;
  }

  let count = 0;
  for (let y = 8; y < picture.height; y += 16) {
    for (let x = 8; x < picture.width; x += 16) {
      count += picture.pixels[(y * picture.width + x) * 4] > 200 ? 1 : 0;
    }
  }

  return count;
}

test("a frame is decoded once, as its picture is asked for, from the last key frame", async () => {
  const player = await playing(LIT);
  tick(player, 7);
  const [video] = videosOf(player);
  assert.equal(video.frame, 7);
  assert.deepEqual(frames(LIT), []);

  assert.equal(lit(video), 8);
  assert.deepEqual(decoded.splice(0).length, 3);
  assert.equal(lit(video), 8);
  assert.equal(video.source, video.source);
  assert.equal(decoded.length, 0);

  tick(player);
  assert.equal(lit(video), 9);
  assert.equal(decoded.splice(0).length, 1);
  player.destroy();
});

test("a new frame marks the video changed, and uploads its picture once", async () => {
  const player = await playing(LIT);
  const [video] = videosOf(player);
  const textures = new Textures();
  const videos = new Videos(textures);
  const upload = () => {
    const { source } = video;
    assert.ok(source);
    const handle = videos.texture(source);
    return [handle, textures.pending.splice(0).length] as const;
  };

  const [first, uploads] = upload();
  assert.equal(uploads, 1);
  assert.deepEqual(upload(), [first, 0]);

  player.root.descendantsDirty = false;
  tick(player);
  assert.equal(player.root.descendantsDirty, true);
  assert.deepEqual(upload(), [first, 1]);
  assert.deepEqual(upload(), [first, 0]);

  // The CPU's drawer reads the same bytes.
  assert.ok(first);
  const picture = video.picture;
  assert.ok(picture && "pixels" in picture);
  const data = textures.get(first.id);
  if (data) {
    data.pixels = null;
  }
  assert.equal(textures.read(first.id)?.pixels, picture.pixels);
  player.destroy();
});

test("frames nothing builds on are not decoded on the way to another", async () => {
  const { codec, frames: own } = videoFile("sorenson-droppable");
  // Its last is droppable: there twice, and then a key frame.
  const file = { codec, frames: [...own, own[7], own[0]] };
  const player = await playing(file);
  const [video] = videosOf(player);
  tick(player, 6);
  assert.ok(video.picture);
  assert.deepEqual(frames(file), [0, 1, 2, 3, 4, 5, 6]);
  tick(player, 2);
  assert.ok(video.picture);
  assert.deepEqual(decoded.splice(0), [own[7]]);
  player.destroy();
});

test("a droppable frame shows on where the ones after it have no picture", async () => {
  const { codec, frames: own } = videoFile("sorenson-droppable");
  const later = [new Uint8Array(0), own[1].subarray(0, own[1].length >> 1), new Uint8Array(0)];
  const file = { codec, frames: [...own.slice(0, 8), ...later] };
  const decoder = new VideoDecoder(codec, 4096, 4096);
  for (const frame of own.slice(0, 8)) {
    decoder.decode(frame);
  }

  assert.equal(decoder.decode(later[1]), DECODE_RESULTS.broken);
  const expected = decoder.pixels(0);
  assert.ok(expected);
  for (const ticks of [7, 8, 10]) {
    const player = await playing(file);
    tick(player, ticks);
    const picture = videosOf(player)[0].picture;
    assert.ok(picture && "pixels" in picture);
    assert.equal(Buffer.compare(picture.pixels, expected), 0, `frame ${ticks}`);
    player.destroy();
  }

  decoder.close();
});

test("each video on the stage has a decoder, which a loop hands on", async () => {
  const both = byRatio(12, (ratio) => [
    ratio === 0
      ? w.place({ depth: 2, character: 1, ratio: 3 })
      : w.place({ depth: 2, move: true, matrix: { tx: ratio, ty: 0 } }),
  ]);
  const player = await playing(LIT, both);
  const pictures = () => videosOf(player).map(lit);
  const [video] = videosOf(player);
  const { playbacks } = embeddedVideo(streamOf(video));
  assert.deepEqual(pictures(), [1, 4]);
  tick(player, 11);
  assert.deepEqual(pictures(), [12, 4]);
  assert.equal(playbacks.length, 2);

  decoded.length = 0;
  tick(player);
  assert.notEqual(videosOf(player)[0], video);
  assert.deepEqual(pictures(), [1, 4]);
  assert.equal(playbacks.length, 2);
  assert.equal(decoded.length, 1);
  player.destroy();
  assert.equal(playbacks.length, 0);
});

test("a video taken off keeps its picture, and its decoder goes a second later", async () => {
  const player = await playing(LIT, [
    ...byRatio(5),
    w.remove(1),
    ...Array.from({ length: 100 }, () => w.showFrame()),
  ]);
  tick(player, 4);
  const [video] = videosOf(player);
  const { playbacks } = embeddedVideo(streamOf(video));
  assert.equal(lit(video), 5);
  tick(player, 30);
  assert.deepEqual(videosOf(player), []);
  assert.equal(playbacks.length, 1);
  tick(player, 40);
  assert.equal(playbacks.length, 0);

  // Asked again, it is decoded again.
  decoded.length = 0;
  assert.equal(lit(video), 5);
  assert.equal(decoded.length, 5);
  assert.equal(playbacks.length, 1);
  tick(player, 70);
  assert.equal(playbacks.length, 0);
  player.destroy();
});

test("a hidden video is decoded along, so that showing it is short", async () => {
  // One key frame, and 199 that build on it.
  const file = {
    codec: LIT.codec,
    frames: Array.from({ length: 200 }, (_, i) => LIT.frames[i === 0 ? 0 : 1 + (i % 4)]),
  };
  const player = await playing(file);
  const [video] = videosOf(player);
  video.visible = false;
  tick(player, 100);
  const along = decoded.splice(0).length;
  assert.ok(along > 60 && along <= 101, `${along} decoded while hidden`);
  assert.ok(lit(video));
  const late = decoded.splice(0).length;
  assert.equal(along + late, 101);
  assert.ok(late <= 31, `${late} decoded as it is shown`);
  player.destroy();
});

test("with key frames near, a hidden video is not decoded", async () => {
  const file = {
    codec: LIT.codec,
    frames: Array.from({ length: 200 }, (_, i) => LIT.frames[i % 5]),
  };
  const player = await playing(file);
  tick(player, 104);
  assert.equal(decoded.length, 0);
  assert.equal(lit(videosOf(player)[0]), 5);
  assert.equal(decoded.length, 5);
  player.destroy();
});

/** Has the module trap as it is given a frame that is `at`. */
function trapAt(...at: Uint8Array[]): void {
  instead = (frame, own) => {
    if (!at.some((trapped) => Buffer.compare(trapped, frame) === 0)) {
      return own();
    }

    const huge = new VideoDecoder(VIDEO_CODECS.sorenson, 0xffff, 0xffff);
    assert.equal(decode.call(huge, giantFrame()), DECODE_RESULTS.trapped);
    huge.close();
    return own();
  };
}

test("a frame that traps the module is passed by, for every video on the stage", async () => {
  const player = await playing(
    LIT,
    byRatio(12, (ratio) => (ratio === 0 ? [w.place({ depth: 2, character: 1, ratio: 8 })] : [])),
  );
  trapAt(LIT.frames[6]);
  const pictures = () => videosOf(player).map(lit);
  assert.deepEqual(pictures(), [1, 8]);
  tick(player, 5);
  assert.deepEqual(pictures(), [6, 8]);
  tick(player);
  assert.deepEqual(pictures(), [6, 8]);
  tick(player);
  assert.deepEqual(pictures(), [7, 8]);
  player.destroy();
});

test("a stream that keeps trapping the module is given up, and shows what it had", async () => {
  const player = await playing(LIT);
  trapAt(...LIT.frames.slice(2, 5));
  const [video] = videosOf(player);
  tick(player);
  assert.equal(lit(video), 2);
  tick(player, 3);
  assert.equal(lit(video), 2);
  decoded.length = 0;
  tick(player, 5);
  assert.equal(lit(video), 2);
  assert.equal(decoded.length, 0);
  player.destroy();
});

test("a stream covers a video's own frame with its first picture, until the frame after or its next", async () => {
  const player = await playing(LIT);
  const [video] = videosOf(player);
  const source = new VideoSource();
  const picture = { width: 16, height: 16, pixels: new Uint8Array(16 * 16 * 4) };
  const what = () => (video.picture === null ? "none" : lit(video) === 0 ? "stream" : "own");
  const size = () => `${video.pictureSize.width}x${video.pictureSize.height}`;
  assert.deepEqual([what(), size()], ["own", "80x48"]);

  video.play(source, false);
  assert.deepEqual([what(), size()], ["own", "0x0"]);
  source.publish(picture);
  assert.deepEqual([what(), size()], ["stream", "16x16"]);
  tick(player);
  assert.deepEqual([what(), size()], ["own", "16x16"]);
  source.publish(picture);
  assert.equal(what(), "stream");

  // Taken off, it leaves nothing till the next frame, and one that showed nothing the video's own.
  video.play(null, false);
  assert.deepEqual([what(), size()], ["none", "16x16"]);
  tick(player);
  assert.deepEqual([what(), size()], ["own", "80x48"]);
  video.play(new VideoSource(), false);
  video.play(null, false);
  assert.equal(what(), "own");

  // Where the last picture is kept, it is a copy: the stream may play on elsewhere.
  source.publish(picture);
  video.play(source, true);
  video.play(null, true);
  assert.deepEqual([what(), size(), source.views.size], ["stream", "16x16", 0]);
  source.publish(null);
  picture.pixels.fill(255);
  assert.equal(what(), "stream");
  video.play(new VideoSource(), true);
  assert.deepEqual([what(), size()], ["stream", "0x0"]);
  tick(player);
  assert.equal(what(), "own");
  player.destroy();
});

test("a frame larger than a picture may be shows nothing", async () => {
  const player = await playing({ codec: 2, frames: [giantFrame(), LIT.frames[0]] });
  assert.equal(videosOf(player)[0].picture, null);
  tick(player);
  assert.equal(lit(videosOf(player)[0]), 1);
  player.destroy();
});

test("a VP6 picture is cut to its stream's size", async () => {
  for (const name of ["vp6-huffman", "vp6-alpha"]) {
    const file = videoFile(name);
    const player = await playing(file, undefined, [61, 45]);
    const decoder = new VideoDecoder(file.codec, 4096, 4096);
    const [video] = videosOf(player);
    for (const frame of file.frames) {
      decoder.decode(frame);
      const expected = decoder.pixels(0, null, 61, 45);
      const picture = video.picture;
      assert.ok(expected && picture && "pixels" in picture);
      assert.deepEqual([picture.width, picture.height], [61, 45]);
      assert.equal(Buffer.compare(picture.pixels, expected), 0);
      tick(player);
    }

    decoder.close();
    player.destroy();
  }
});

test("a VP6 picture smaller than its stream is black, and with alpha empty", async () => {
  for (const [name, alpha, size] of [
    ["vp6-simple", 255, [65, 48]],
    ["vp6-simple", 255, [30, 49]],
    ["vp6-alpha", 0, [81, 64]],
  ] as [string, number, [number, number]][]) {
    const player = await playing(videoFile(name), undefined, size);
    const [video] = videosOf(player);
    const picture = video.picture;
    assert.ok(picture && "pixels" in picture);
    assert.deepEqual([picture.width, picture.height], size);
    assert.ok(picture.pixels.every((byte, at) => byte === (at % 4 === 3 ? alpha : 0)));

    // The next is the same one, which is not uploaded again.
    tick(player);
    assert.equal(video.picture, picture);
    player.destroy();
  }
});

test("a VP6 stream of no size shows nothing", async () => {
  const player = await playing(videoFile("vp6-simple"), undefined, [0, 48]);
  assert.equal(videosOf(player)[0].picture, null);
  player.destroy();
});

test("only a stream with frames of a codec there is a decoder for loads the module", async () => {
  const stream = (codec: number, count: number): VideoCharacter => ({
    type: "video",
    id: 1,
    frameCount: count,
    width: WIDTH,
    height: HEIGHT,
    deblocking: 0,
    smoothing: false,
    codec,
    views: new Set(),
    frames: new Array(count).fill(null),
    embedded: null,
  });

  // A module of its own, which has loaded nothing yet.
  const fresh: { needsDecoders: typeof needsDecoders } = await import(
    `../../../../packages/player/dist/media/embedded-video.js?${Date.now()}`
  );
  for (const codec of [2, 4, 5]) {
    assert.equal(fresh.needsDecoders(stream(codec, 3)), true);
  }

  assert.equal(fresh.needsDecoders(stream(2, 0)), false);
  assert.equal(fresh.needsDecoders(stream(3, 3)), false);
  assert.equal(fresh.needsDecoders(stream(0, 3)), false);

  // Here a SWF with video has: another needs nothing more.
  assert.equal(needsDecoders(stream(2, 3)), false);
});
