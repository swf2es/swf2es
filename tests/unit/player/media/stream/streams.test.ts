import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { VideoObject } from "../../../../../packages/player/dist/display/display.js";
import type { Library } from "../../../../../packages/player/dist/display/timeline.js";
import type { NetStream } from "../../../../../packages/player/dist/media/stream/stream.js";
import {
  Streams,
  type StreamsHost,
} from "../../../../../packages/player/dist/media/stream/streams.js";
import {
  type DecodedPicture,
  VideoSource,
} from "../../../../../packages/player/dist/media/video.js";
import { streamFile } from "../../../../stream-media.ts";
import { Device } from "./device.ts";
import { Stage } from "./stage.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** A stream that says when it is looked at, and rests after `looks`, `holding` a decoder or not. */
function fake(
  name: string,
  log: string[],
  looks = Number.POSITIVE_INFINITY,
  { on = () => {}, holding = false } = {},
) {
  return {
    holding,
    get resting() {
      return looks <= 0;
    },
    look(now: number) {
      looks--;
      log.push(`${name} at ${now}`);
      on();
    },
    end: () => log.push(`${name} ends`),
  } as unknown as NetStream;
}

/** The streams of a player that has no more than these. */
const streamsOf = (host: Partial<StreamsHost>) => new Streams(host as StreamsHost);

const rethrow = (error: unknown) => {
  throw error;
};

test("streams are looked at while they do not rest, and end with the SWF that made them", () => {
  const log: string[] = [];
  let now = 0;
  const errors: string[] = [];
  const streams = streamsOf({
    now: () => now || assert.fail("no clock is asked where there is no stream"),
    failed: (error) => errors.push((error as Error).message),
  });
  const look = (at: number) => {
    now = at;
    streams.look();
  };
  look(0);

  const [one, two] = [{}, {}] as Library[];
  streams.wake(fake("a", log), one);
  const b = fake("b", log, 1);
  streams.wake(b, two);
  // Its look unloads the first SWF, and with it the stream after it.
  streams.wake(fake("c", log, 2, { on: () => log.length > 4 && streams.end(one) }), two);
  streams.wake(fake("d", log), one);
  look(1);
  assert.deepEqual(log.splice(0), ["a at 1", "b at 1", "c at 1", "d at 1"]);
  log.push("", "", "");
  look(2);
  assert.deepEqual(log.splice(0), ["", "", "", "a at 2", "c at 2", "a ends", "d ends"]);
  look(3);
  assert.deepEqual(log.splice(0), []);
  streams.wake(b, two);
  streams.end(null);
  assert.deepEqual(log.splice(0), ["b ends"]);

  // One that rests is looked at no more, and ends too if it holds something.
  streams.wake(fake("held", log, 1, { holding: true }), one);
  streams.wake(fake("free", log, 1), one);
  look(4);
  look(5);
  streams.end(one);
  streams.end(null);
  assert.deepEqual(log.splice(0), ["held at 4", "free at 4", "held ends"]);

  // An error of one is told, and costs the others nothing.
  const broken = () => {
    throw new Error("broken");
  };
  streams.wake(fake("bad", log, 2, { on: broken }), one);
  streams.wake(fake("good", log), one);
  look(6);
  look(7);
  look(8);
  assert.deepEqual(log, ["bad at 6", "good at 6", "bad at 7", "good at 7", "good at 8"]);
  assert.deepEqual(errors, ["broken", "broken"]);
});

test("a stream whose object scripts have no more ends, playing or paused", async () => {
  const log: string[] = [];
  const streams = streamsOf({ now: () => 1, failed: rethrow });
  const kept = {};
  // In a function of its own, whose frame keeps nothing.
  const drop = () => {
    for (const [name, rests] of [["plays"], ["rests", 1]] as const) {
      const stream = fake(name, log, rests, { holding: true });
      streams.tie(stream, {});
      streams.wake(stream, null);
    }
  };
  drop();
  const other = fake("other", log);
  streams.tie(other, kept);
  streams.wake(other, null);
  streams.look();
  assert.deepEqual(log.splice(0), ["plays at 1", "rests at 1", "other at 1"]);

  for (let i = 0; i < 4; i++) {
    gc();
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.deepEqual(log.splice(0).sort(), ["plays ends", "rests ends"]);
  streams.look();
  assert.deepEqual(log, ["other at 1"]);
  assert.ok(kept);
});

test("a player stepped by hand plays the same however long what decodes MP3 takes to load", async () => {
  // It is loaded once, by the first stream that needs it: no other test of this file does.
  const { compile } = WebAssembly;
  let loading = false;
  WebAssembly.compile = async (bytes) => {
    loading = true;
    await new Promise((done) => setTimeout(done, 40));
    return compile(bytes);
  };
  try {
    const file = readFileSync(new URL("../../../format/flv/sorenson-mp3.flv", import.meta.url));
    const run = async () => {
      const stage = new Stage({ audio: new Device().audio });
      const told: string[] = [];
      stage.on = (event) => told.push(`${event} ${stage.now}/${stage.stream.time}`);
      stage.stream.play(null);
      stage.stream.append(new Uint8Array(file));
      for (let i = 0; i < 20; i++) {
        await stage.step(40);
        told.push(`${stage.stream.time} ${stage.stream.decodedFrames}`);
      }

      return told;
    };
    const first = await run();
    assert.ok(loading);
    assert.ok(first.some((event) => event.startsWith("full")));
    assert.deepEqual(first, await run());
  } finally {
    WebAssembly.compile = compile;
  }
});

test("a stream shows in the Video it was attached to last", () => {
  const streams = streamsOf({ swfVersion: 32 });
  const source = new VideoSource();
  const [first, second] = [new VideoObject(), new VideoObject()];
  const object = {};
  streams.attach(first, source, object);
  streams.attach(first, source, object);
  assert.deepEqual([first.source === source, first.playedBy === object], [true, true]);
  streams.attach(second, source, object);
  assert.deepEqual([first.source, first.playedBy], [null, null]);
  assert.deepEqual([second.source === source, second.playedBy === object], [true, true]);
  streams.attach(second, null, null);
  assert.deepEqual([second.source, second.playedBy], [null, null]);

  // A camera's picture in its place lets go of it as well.
  streams.attach(first, source, object);
  first.source = new VideoSource();
  assert.equal(first.playedBy, null);
});

test("a Video has the picture before only until the next stream's first", () => {
  const streams = streamsOf({ swfVersion: 8 });
  const video = new VideoObject();
  const picture = (shade: number) => ({
    width: 1,
    height: 1,
    pixels: new Uint8Array(4).fill(shade),
  });
  const seen = () => (video.picture as DecodedPicture | null)?.pixels[0];
  const [first, second] = [new VideoSource(), new VideoSource()];
  const { snapshot } = first;
  let taken = 0;
  first.snapshot = function (this: VideoSource) {
    taken++;
    return snapshot.call(this);
  };

  streams.attach(video, first, null);
  first.publish(picture(1));
  streams.attach(video, first, null);
  assert.deepEqual([seen(), taken], [1, 0], "the same again");
  streams.attach(video, second, null);
  streams.attach(video, second, null);
  assert.deepEqual([seen(), taken], [1, 1]);
  second.publish(picture(2));
  assert.equal(seen(), 2);
  second.publish(null);
  assert.equal(seen(), undefined);

  // One that has a picture as it is attached is shown at once.
  second.publish(picture(3));
  streams.attach(video, first, null);
  assert.deepEqual([seen(), taken], [1, 1]);
  first.publish(null);
  assert.equal(seen(), undefined);
});

test("up to SWF 14 a file's picture stays until the next one's first, without its size", async () => {
  for (const swfVersion of [8, 14, 15]) {
    const keepsPicture = swfVersion < 15;
    const stage = new Stage({ swfVersion });
    const { source } = stage.stream;
    const video = new VideoObject();
    stage.streams.attach(video, source, null);
    const seen = () => [stage.picture, `${source.width}x${source.height}`, video.picture !== null];
    await stage.play(streamFile({ video: 1000 }));
    stage.pass(400);
    assert.deepEqual(seen(), [4, "16x16", true]);

    stage.stream.play("http://example.test/next.flv");
    stage.pass(40);
    assert.deepEqual(seen(), keepsPicture ? [4, "0x0", true] : [-1, "0x0", false]);
    await stage.answers[1].end({
      bytes: streamFile({ video: 1000, width: 32, meta: { width: 24, height: 16 } }),
    });
    stage.take();
    stage.pass(20);
    assert.deepEqual(seen(), [0, "32x16", true]);
    assert.match(stage.take(), /DimensionChange/);

    // Its object is known to nobody else, and a Video shows it no more.
    stage.streams.attach(video, null, null);
    assert.equal(video.picture !== null, keepsPicture);
  }
});
