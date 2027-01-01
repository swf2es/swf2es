import assert from "node:assert/strict";
import { test } from "node:test";
import type { FetchResult } from "../../../../../packages/player/dist/hosts.js";
import type { AudioHost } from "../../../../../packages/player/dist/media/audio.js";
import {
  finishTimelineSounds,
  stopTimelineSounds,
} from "../../../../../packages/player/dist/media/sounds.js";
import { flv, flvHeader, flvTag } from "../../../../flv-writer.ts";
import {
  numbered,
  SOUND_MS,
  type StreamFile,
  scriptTag,
  soundTag,
  streamFile,
  streamTags,
  videoTag,
} from "../../../../stream-media.ts";
import { Stage, settled } from "./stage.ts";

// What Flash Player 32 does with the same kinds of files (measured with its projector). The
// orders are its; the times are told by its rules, by this stage's looks of 20 ms.

/** A stage that plays `file`, all of it at hand. */
async function playing(file: StreamFile | Uint8Array): Promise<Stage> {
  const stage = new Stage();
  await stage.play(file instanceof Uint8Array ? file : streamFile(file));
  return stage;
}

/** `time`, bufferLength and the picture, as one looks at them. */
const seen = ({ stream, picture }: Stage) => [stream.time, stream.bufferLength, picture];

test("a file at hand starts, fills its buffer and calls onMetaData in one look, and ends", async () => {
  const both = await playing({ video: 1000, sound: 1100 });
  assert.equal(both.take(), "", "nothing is told inside play()");
  assert.equal(both.pass(20).take(), "start full onMetaData");
  assert.equal(both.pass(1070).take(), "flush");
  assert.equal(both.pass(20).take(), "stop complete");
  assert.equal(both.pass(20).take(), "empty");
  assert.deepEqual(seen(both), [1.088, 0, 9]);
  assert.equal(both.pass(5000).take(), "");

  // Without sound the end is told with another Buffer.Full.
  const video = await playing({ video: 1000 });
  assert.equal(video.pass(900).take(), "start full onMetaData flush");
  assert.equal(video.pass(40).take(), "stop complete full empty");
  assert.deepEqual(seen(video), [0.9, 0, 9]);

  // Sound alone: a second after the last of it.
  const sound = await playing({ sound: 1000 });
  assert.equal(sound.pass(1020).take(), "start full onMetaData flush stop");
  assert.equal(sound.pass(980).take(), "");
  assert.equal(sound.pass(20).take(), "complete empty");
});

test("a file that is still coming calls onMetaData before its buffer is full", async () => {
  const stage = new Stage();
  stage.stream.play("http://example.test/a.flv");
  const [answer] = stage.answers;
  const file = streamFile({ video: 5000 });
  assert.equal(stage.pass(200).take(), "", "nothing before the head");
  assert.deepEqual([stage.stream.bytesLoaded, stage.stream.bytesTotal], [0, 0xffffffff]);
  assert.ok(answer.piecesOnly, "a long file is held once");

  answer.open(file.length);
  answer.data(file.subarray(0, file.length / 2));
  assert.deepEqual(
    [stage.stream.bytesLoaded, stage.stream.bytesTotal],
    [Math.floor(file.length / 2), file.length],
  );
  await Promise.resolve();
  assert.equal(stage.pass(20).take(), "start onMetaData full");
  assert.equal(stage.pass(1000).take(), "");
  answer.data(file.subarray(file.length / 2));
  await answer.end();
  // The end of the file is told as the reader gets there, 2.35 s ahead of the time, not as it came.
  assert.equal(stage.pass(1000).take(), "");
  assert.equal(stage.pass(600).take(), "flush");
  assert.equal(stage.pass(2400).take(), "stop complete full empty");
});

test("without a length in its head a file's is told once it has come", async () => {
  const stage = new Stage();
  stage.stream.play("http://example.test/a.flv");
  const file = streamFile({ video: 300 });
  stage.answers[0].open(0);
  stage.answers[0].data(file);
  assert.deepEqual([stage.stream.bytesLoaded, stage.stream.bytesTotal], [file.length, 0xffffffff]);
  await stage.answers[0].end();
  assert.equal(stage.stream.bytesTotal, file.length);
});

test("a host's chunk may be written over once it was told", async () => {
  const stage = new Stage();
  stage.stream.play("http://example.test/a.flv");
  const file = streamFile({ video: 1000 });
  const chunk = file.slice();
  stage.answers[0].open(file.length);
  stage.answers[0].data(chunk);
  chunk.fill(0);
  await stage.answers[0].end();
  stage.pass(500);
  assert.equal(stage.picture, 5);
});

test("the pictures shown a second are told after half of one, and those shown are counted", async () => {
  const stage = await playing({ video: 3000, frame: 40, key: 400 });
  stage.pass(500);
  assert.equal(stage.stream.currentFPS, 0);
  stage.pass(1500);
  assert.ok(Math.abs(stage.stream.currentFPS - 25) <= 1, `${stage.stream.currentFPS}`);
  assert.equal(stage.stream.decodedFrames, 51);
  stage.pass(3000);
  assert.ok(Math.abs(stage.stream.currentFPS - 25) <= 2, "it stays as it was at the end");

  // Looked at more rarely, it shows fewer; the others are passed over.
  const slow = await playing({ video: 3000, frame: 40, key: 400 });
  slow.pass(2000, 200);
  assert.equal(slow.stream.decodedFrames, 10);
  assert.equal(slow.stream.info.droppedFrames, 34);
});

test("a script tag is told at its time, before the picture of that time", async () => {
  const cue = (time: number, ...values: Parameters<typeof scriptTag>[1][]) => ({
    time,
    tag: scriptTag(time, ...values),
  });
  const stage = await playing({
    video: 1000,
    more: [
      cue(0, "onXMPData"),
      cue(500, "onCuePoint", { name: "a" }),
      cue(500, "onFoo", 1, 2),
      cue(600, "onStatus", {}),
      cue(600, 5, "onCuePoint"),
      { time: 600, tag: flvTag(18, [], { time: 600 }) },
      cue(1400, "onLast"),
    ],
  });
  const pictures: number[] = [];
  stage.on = (event) => {
    if (event.startsWith("onCuePoint")) {
      pictures.push(stage.picture);
    }
  };
  assert.equal(stage.pass(500).take(), "start full onMetaData onXMPData flush");
  // One look on, 500 ms are played, and the picture of 500 is there already, as the nearest.
  assert.equal(stage.pass(20).take(), "onCuePoint 500 onFoo 500");
  assert.deepEqual(pictures, [5]);
  // The last of them, after the last picture, comes with the end, and the time is its.
  assert.equal(stage.pass(500).take(), "onLast 1400 stop complete full empty");
  assert.equal(stage.stream.time, 1.4);

  const first = await playing({ video: 300 });
  first.on = (event) => {
    if (event === "onMetaData") {
      pictures.push(first.picture);
    }
  };
  first.pass(20);
  assert.deepEqual(pictures, [5, -1], "what the start tells comes before the first picture");
  assert.equal(first.picture, 0);
});

test("script tags due together cost each its own call, not the length of their row too", async (t) => {
  const tags = Array.from({ length: 1000 }, (_, i) => scriptTag(0, `on${i}`));
  const stage = await playing(flv([...tags, videoTag(0, numbered(1))]));
  // Each takes the time of all that is behind what it takes: 200,000 tags took a minute so.
  const { shift, splice } = Array.prototype;
  t.after(() => Object.assign(Array.prototype, { shift, splice }));
  let cuts = 0;
  const counted = <A extends unknown[]>(cut: (...args: A) => unknown) =>
    function (this: unknown[], ...args: A) {
      cuts++;
      return cut.apply(this, args);
    };
  Object.assign(Array.prototype, { shift: counted(shift), splice: counted(splice) });
  stage.pass(20);
  Object.assign(Array.prototype, { shift, splice });
  assert.ok(cuts < 10, `${cuts} cuts`);
  const told = stage.told.filter((event) => event.startsWith("on"));
  assert.deepEqual(
    told,
    Array.from(tags, (_, i) => `on${i}`),
  );

  // What a handler takes back is not told, nor what was told before it again.
  const again = await playing(flv([...tags, videoTag(0, numbered(1))]));
  again.on = (event) => {
    if (event === "on2") {
      again.on = () => {};
      again.stream.seek(0);
    }
  };
  assert.equal(again.pass(20).take(), "start flush on0 on1 on2 SeekStart.Notify");
  assert.match(again.pass(20).take(), /^Seek\.Notify \S+ flush on0 on1 on2 on3 .* on999$/);
});

test("pause and resume are told in the call, each time, and the time and the picture stand", async () => {
  const stage = await playing({ video: 5000, sound: 5000 });
  const { stream } = stage;
  stage.pass(1000);
  stage.take();
  stream.pause();
  stream.pause();
  assert.equal(stage.take(), "Pause.Notify Pause.Notify");
  const paused = seen(stage);
  stage.pass(1000);
  assert.deepEqual(seen(stage), paused);
  stream.resume();
  stream.resume();
  assert.equal(stage.take(), "Unpause.Notify Unpause.Notify");
  assert.equal(stage.pass(500).take(), "");
  assert.equal(stream.time, (paused[0] * 1000 + 500) / 1000);
  stream.togglePause();
  stream.togglePause();
  assert.equal(stage.take(), "Pause.Notify Unpause.Notify");
  assert.deepEqual(
    stage.infos
      .filter(({ code }) => String(code).endsWith("ause.Notify"))
      .map((i) => i.description),
    ["Pausing", "Pausing", "Unpausing", "Unpausing", "Pausing", "Unpausing"],
  );
});

test("paused as it starts, a stream shows its first picture and waits at 0", async () => {
  const stage = new Stage();
  stage.stream.pause();
  assert.equal(stage.take(), "", "nothing before play()");
  await stage.play(streamFile({ video: 2000 }));
  stage.stream.pause();
  assert.equal(stage.pass(1000).take(), "Pause.Notify start full onMetaData flush");
  assert.deepEqual(seen(stage), [0, 1.9, 0]);
  stage.stream.resume();
  stage.pass(500);
  assert.equal(stage.stream.time, 0.5);
});

test("another play drops the file before it without a word", async () => {
  const stage = await playing({ video: 5000 });
  const { stream } = stage;
  stage.pass(1000);
  stage.take();
  stream.pause();
  stage.take();
  stream.play("http://example.test/b.flv");
  stream.play("http://example.test/c.flv");
  assert.deepEqual(
    [stage.answers[1].signal.aborted, stage.answers[2].signal.aborted],
    [true, false],
  );
  assert.deepEqual(seen(stage), [0.98, 0, -1]);
  assert.deepEqual([stream.source.width, stream.bytesLoaded], [0, 0]);
  await stage.answers[1].end({ bytes: streamFile({ video: 100 }) });
  assert.equal(stage.pass(100).take(), "", "what came of a file dropped is not looked at");
  await stage.answers[2].end({ bytes: streamFile({ video: 2000 }) });
  assert.equal(stage.pass(500).take(), "start full onMetaData flush");
  assert.equal(stream.time, 0.48, "it plays, though the one before was paused");
  assert.ok(stream.decodedFrames > 11, "the pictures are counted on");
});

test("play(null) stops the file, and a seek then is told as one of bytes to be given", async () => {
  const stage = await playing({ video: 5000 });
  const { stream } = stage;
  stage.pass(1000);
  stage.take();
  stream.play(null);
  assert.deepEqual(
    [stream.time, stream.bytesLoaded, stream.bytesTotal, stage.picture],
    [0.98, 0, 0, -1],
  );
  stream.seek(1);
  assert.equal(stage.pass(100).take(), "SeekStart.Notify Seek.Notify");
  assert.equal(stage.infos.at(-1)?.seekPoint, 1);
});

test("close() stops all without a word and leaves the last picture", async () => {
  const stage = await playing({ video: 5000, sound: 5000 });
  const { stream } = stage;
  stage.pass(1000);
  stage.take();
  stream.close();
  assert.equal(stage.answers[0].signal.aborted, true);
  assert.deepEqual(seen(stage), [0, 0, 10]);
  assert.deepEqual(
    [stream.bytesLoaded, stream.bytesTotal, stream.currentFPS, stream.decodedFrames],
    [0, 0, 0, 0],
  );
  assert.equal(stream.source.width, 16);
  stream.pause();
  stream.resume();
  stream.seek(2);
  assert.equal(stage.pass(1000).take(), "");
  assert.equal(stage.awake, false);

  stream.dispose();
  assert.deepEqual([stage.picture, stream.source.width], [-1, 0]);
  await stage.play(streamFile({ video: 300 }));
  assert.equal(stage.pass(100).take(), "start full onMetaData flush", "it plays again after that");

  // In a handler of its own, what was due with that is still told.
  const early = await playing({ video: 5000 });
  early.on = (event) => {
    if (event === "start") {
      early.stream.close();
    }
  };
  assert.equal(early.pass(1000).take(), "start full onMetaData");
});

test("a decoder is kept while pictures build on it, and goes with the stream's SWF", async () => {
  const stage = await playing({ video: 1000 });
  const { stream } = stage;
  stage.pass(300);
  stream.pause();
  stage.pass(3000);
  assert.deepEqual([stage.awake, stream.holding], [false, true]);
  stage.streams.end(null);
  assert.equal(stream.holding, false, "paused, it was ended all the same");

  await stage.play(streamFile({ video: 1000 }));
  stage.pass(3000);
  assert.deepEqual([stage.awake, stream.holding, stage.picture], [false, false, 9]);
  stream.seek(0);
  assert.deepEqual([stage.pass(300).picture, stream.holding], [3, true]);
  stream.seek(5);
  assert.deepEqual([stage.pass(300).picture, stream.holding], [3, false], "too far");
  stream.seek(0);
  assert.equal(stage.pass(500).picture, 5);
});

/** 5 s with a key frame each second, played for a second. */
async function sought(file: StreamFile = { video: 5000 }): Promise<Stage> {
  const stage = await playing(file);
  stage.pass(1000);
  stage.take();
  return stage;
}

test("a seek goes to the first key frame at or after its time", async () => {
  const stage = await sought();
  const { stream } = stage;
  for (const [asked, found] of [
    [2.2, 3],
    [2.999, 3],
    [3, 3],
    [0.5, 1],
    [3.001, 4],
  ]) {
    const before = stream.time;
    stream.seek(asked);
    assert.equal(stage.take(), "SeekStart.Notify");
    assert.deepEqual([stream.time, stream.bufferLength], [before, 0]);
    assert.equal(
      stage
        .pass(20)
        .take()
        .replace(/ flush$/, ""),
      "Seek.Notify Seek.Complete full",
    );
    assert.deepEqual([stream.time, stage.picture], [found, found * 10]);
  }

  assert.deepEqual(stage.infos.slice(-4, -1), [
    { code: "SeekStart.Notify", level: "status", description: "Start Seeking 3001" },
    { code: "Seek.Notify", level: "status" },
    { code: "Seek.Complete", level: "status", description: "Seek Complete -1" },
  ]);

  stage.pass(500);
  assert.equal(stream.time, 4.5);
});

test("a seek to the start tells the script data again, and one while paused stays paused", async () => {
  const stage = await sought({ video: 5000, sound: 5000 });
  const { stream } = stage;
  stream.pause();
  stream.seek(2);
  stage.pass(20);
  assert.equal(stage.take(), "Pause.Notify SeekStart.Notify Seek.Notify Seek.Complete full");
  stage.pass(500);
  assert.deepEqual([stream.time, stage.picture], [2, 20]);
  stage.take();
  stream.seek(0);
  assert.equal(stage.pass(20).take(), "SeekStart.Notify Seek.Notify Seek.Complete onMetaData full");
  assert.deepEqual([stream.time, stage.picture], [0, 0]);
});

test("in sound alone a seek goes to the sound at or before its time", async () => {
  const stage = await sought({ sound: 3000 });
  stage.stream.seek(0.5);
  stage.pass(20);
  assert.equal(stage.stream.time, (15 * SOUND_MS) / 1000);
});

test("several seeks at once are one, to the last", async () => {
  const stage = await sought();
  stage.stream.seek(3);
  stage.stream.seek(4);
  stage.stream.seek(2);
  assert.equal(
    stage.pass(20).take(),
    "SeekStart.Notify SeekStart.Notify SeekStart.Notify Seek.Notify Seek.Complete full",
  );
  assert.equal(stage.stream.time, 2);
});

test("a seek past the last key frame stops the stream until another", async () => {
  const stage = await sought();
  const { stream } = stage;
  stream.seek(4.5);
  assert.equal(stage.pass(20).take(), "SeekStart.Notify Seek.InvalidTime stop flush");
  assert.deepEqual(stage.infos.at(-3), {
    code: "Seek.InvalidTime",
    level: "error",
    details: "4",
  });
  const stands = [stream.time, stage.picture];
  stage.pass(1000);
  assert.deepEqual([stream.time, stage.picture], stands);
  stream.seek(20);
  assert.equal(stage.pass(20).take(), "SeekStart.Notify Seek.InvalidTime");
  stream.seek(1);
  assert.equal(stage.pass(20).take(), "SeekStart.Notify Seek.Notify Seek.Complete full");
  stage.pass(500);
  assert.equal(stream.time, 1.5);
});

test("a seek to no time fails in the call", async () => {
  const stage = await sought();
  stage.stream.seek(-3);
  stage.stream.seek(Number.NaN);
  assert.equal(stage.take(), "Seek.Failed Seek.Failed");
  assert.equal(stage.infos.at(-1)?.level, "status");
  assert.equal(stage.pass(1000).take(), "");
  assert.equal(stage.stream.time, 1.98);
});

test("a seek right after play() starts the file there, without its script data", async () => {
  const stage = new Stage();
  stage.stream.seek(1);
  assert.equal(stage.take(), "", "nothing before play()");
  stage.stream.play("http://example.test/a.flv");
  stage.stream.seek(2);
  await stage.answers[0].end({ bytes: streamFile({ video: 5000, meta: null }) });
  assert.equal(
    stage.pass(20).take(),
    "SeekStart.Notify start Seek.Notify Video.DimensionChange full",
  );
  assert.deepEqual([stage.stream.time, stage.picture], [2, 20]);
});

/** A stage whose file of 5 s comes in two halves: the first is there, and a second of it played. */
async function halfway(file: StreamFile): Promise<{ stage: Stage; rest: () => Promise<void> }> {
  const stage = new Stage();
  stage.stream.play("http://example.test/a.flv");
  const tags = streamTags(file);
  const middle = tags.findIndex(({ time }) => time >= 2500);
  const first = flv(tags.slice(0, middle).map(({ tag }) => tag));
  const all = flv(tags.map(({ tag }) => tag));
  const [answer] = stage.answers;
  answer.open(all.length);
  answer.data(all.subarray(0, first.length));
  await Promise.resolve();
  stage.pass(1000);
  stage.take();
  return {
    stage,
    rest: () => {
      answer.data(all.subarray(first.length));
      return answer.end();
    },
  };
}

test("a seek past what has come drops the buffer and goes on where the file does", async () => {
  const { stage, rest } = await halfway({ video: 5000 });
  stage.stream.seek(4);
  assert.equal(stage.pass(20).take(), "SeekStart.Notify Seek.InvalidTime");
  assert.equal(stage.infos.at(-1)?.details, "2");
  assert.equal(stage.pass(500).take(), "");
  await rest();
  // From the next key frame, wherever that is.
  assert.equal(stage.pass(20).take(), "Seek.Complete full");
  assert.deepEqual([stage.stream.time, stage.picture], [3, 30]);

  // The sound goes on at once, and the pictures from the next key frame.
  const both = await halfway({ video: 5000, sound: 5000 });
  both.stage.stream.seek(4);
  both.stage.pass(20);
  both.stage.take();
  await both.rest();
  assert.equal(both.stage.pass(20).take(), "full");
  assert.equal(both.stage.stream.time, 2.528);
  const picture = both.stage.picture;
  assert.equal(both.stage.pass(300).take(), "Seek.Complete flush");
  assert.equal(both.stage.picture, picture);
  // Which are shown at their time, as the sound is not there yet.
  both.stage.pass(200);
  assert.deepEqual([both.stage.stream.time, both.stage.picture], [3.028, 30]);
});

test("seek(0) as a file stops plays it again, however often", async () => {
  for (const sound of [0, 500]) {
    const stage = await playing({ video: 500, sound });
    let rounds = 0;
    stage.on = (event) => {
      if (event === "stop" && rounds < 5) {
        rounds++;
        stage.stream.seek(0);
      }
    };
    stage.pass(4000);
    const round = "SeekStart.Notify Seek.Notify Seek.Complete onMetaData full flush stop";
    assert.equal(
      stage.take(),
      `start full onMetaData flush stop ${`${round} `.repeat(5)}complete ${sound ? "empty" : "full empty"}`,
    );
  }
});

test("bufferTime is a tenth of a second at least, and 0 until a file plays", async () => {
  const { stream } = new Stage();
  assert.equal(stream.bufferTime, 0);
  for (const [set, read] of [
    [0, 0.1],
    [-1, 0.1],
    [0.05, 0.1],
    [3.5, 3.5],
    [Number.NaN, 4294967.295],
    [Number.POSITIVE_INFINITY, 4294967.295],
  ]) {
    stream.bufferTime = set;
    assert.equal(stream.bufferTime, read, `${set}`);
  }

  const stage = await playing({ video: 300 });
  assert.equal(stage.stream.bufferTime, 0.1);
});

test("how far the reader goes ahead is bufferTime's to say", async () => {
  for (const [bufferTime, most] of [
    [0.1, 2.35],
    [0.5, 0.94],
    [1, 1.94],
    [2, 3.94],
    [3, 5.3],
    [5, 7.3],
  ]) {
    const stage = new Stage();
    stage.stream.bufferTime = bufferTime;
    await stage.play(streamFile({ video: 12_000, sound: 12_000, frame: 40, key: 400 }));
    stage.pass(3000);
    const { bufferLength } = stage.stream;
    assert.ok(
      bufferLength >= most - 0.03 && bufferLength <= most + 0.05,
      `${bufferTime}: ${bufferLength}`,
    );
  }
});

test("a file shorter than bufferTime plays once it was read", async () => {
  const stage = new Stage();
  stage.stream.bufferTime = 10;
  await stage.play(streamFile({ video: 1000 }));
  assert.equal(stage.pass(20).take(), "start flush onMetaData");
  assert.equal(stage.stream.time, 0);
  assert.equal(stage.picture, 0, "the first picture shows as soon as it is read");
  assert.equal(stage.pass(20).take(), "full");
  stage.pass(500);
  assert.equal(stage.stream.time, 0.5);
});

test("a file that comes slower than it plays stops until bufferTime of it is there again", async () => {
  const stage = new Stage();
  const { stream } = stage;
  stream.bufferTime = 1;
  stream.play("http://example.test/a.flv");
  const tags = streamTags({ video: 20_000 });
  const [answer] = stage.answers;
  answer.open(1 << 20);
  answer.data(flv([]).subarray(0, 13));
  // A second of it comes in two.
  let given = 0;
  let lowest = Number.POSITIVE_INFINITY;
  for (let ms = 0; ms < 12_000; ms += 20) {
    for (; given < tags.length && tags[given].time * 2 <= ms; given++) {
      answer.data(tags[given].tag);
      answer.data(new Uint8Array(4));
    }

    await Promise.resolve();
    const before = stream.time;
    stage.pass(20);
    if (stage.told.at(-1) === "empty") {
      lowest = Math.min(lowest, stream.bufferLength);
      assert.ok(stream.time - before < 0.021);
    }
  }

  assert.match(stage.take(), /^start onMetaData full( empty full){2} empty$/);
  assert.ok(lowest > 0 && lowest <= 0.1, `${lowest}`);
});

test("a server that stops sending leaves the stream waiting", async () => {
  const { stage } = await halfway({ video: 5000 });
  assert.equal(stage.pass(5000).take(), "empty");
  assert.equal(stage.stream.time, 2.34);
  assert.equal(stage.awake, true, "more may come");
});

test("what is no FLV and no MP4, or never comes, is not found", async () => {
  const text = new TextEncoder().encode("<html>The page is not here</html>");
  const file = streamFile({ video: 100 });
  const header = flvHeader();
  const none = "it is no FLV or MP4 file";
  // What it tells, and why by the host's log, if it does not play.
  const cases: [name: string, result: Partial<FetchResult>, told: string, why?: string][] = [
    ["text", { bytes: text }, "Play.StreamNotFound", none],
    ["nothing over HTTP", { bytes: new Uint8Array(0) }, "Play.StreamNotFound", none],
    ["nothing from disk", { bytes: new Uint8Array(0), status: 0, local: true }, "", none],
    ["a header cut short, from disk", { bytes: header.subarray(0, 5), local: true }, "", none],
    ["the header alone", { bytes: flv([]) }, "start"],
    [
      "no file",
      { bytes: null, status: 0, local: true },
      "Play.StreamNotFound",
      "no answer came, or not all of it",
    ],
    [
      "404 with a page",
      { bytes: text, status: 404 },
      "Play.StreamNotFound stop flush",
      "the server answered 404",
    ],
    [
      "404 and a word",
      { bytes: text.subarray(0, 2), status: 404 },
      "stop flush",
      "the server answered 404",
    ],
    [
      "500 and a word",
      { bytes: text.subarray(0, 2), status: 500 },
      "stop flush",
      "the server answered 500",
    ],
    [
      "404 with a video",
      { bytes: file, status: 404 },
      "start flush onMetaData full stop complete full empty",
    ],
  ];
  for (const [name, result, told, why] of cases) {
    const stage = new Stage();
    stage.stream.play("http://example.test/a.flv");
    await stage.answers[0].end(result);
    assert.equal(stage.pass(500).take(), told, name);
    assert.equal(stage.awake, false, name);
    const warnings = why ? [`swf2es: http://example.test/a.flv did not load: ${why}`] : [];
    assert.deepEqual(stage.warnings, warnings, name);
  }

  const missing = new Stage();
  missing.stream.play("http://example.test/a.flv");
  await missing.answers[0].fail();
  assert.equal(missing.pass(500).take(), "Play.StreamNotFound");
  assert.deepEqual(missing.infos, [{ code: "Play.StreamNotFound", level: "error" }]);
  assert.equal(missing.stream.bytesTotal, 0xffffffff);
  missing.stream.seek(0);
  assert.equal(missing.pass(500).take(), "");

  // A file without a name is asked of nobody.
  const nameless = new Stage();
  nameless.stream.play("");
  await new Promise((done) => setImmediate(done));
  assert.equal(nameless.pass(20).take(), "Play.StreamNotFound");
  assert.equal(nameless.answers.length, 0);

  // Told as soon as eight bytes are there, and the rest is not waited for.
  const early = new Stage();
  early.stream.play("http://example.test/a.flv");
  early.answers[0].open(1000);
  early.answers[0].data(text.subarray(0, 2));
  early.answers[0].data(text.subarray(2, 7));
  assert.equal(early.pass(20).take(), "");
  early.answers[0].data(text.subarray(7, 8));
  assert.equal(early.pass(20).take(), "Play.StreamNotFound");
  assert.equal(early.answers[0].signal.aborted, true);
});

test("a file cut inside a tag's body runs dry, and one cut elsewhere ends", async () => {
  const file = streamFile({ video: 1000 });
  const last = streamTags({ video: 1000 }).at(-1)?.tag.length ?? 0;
  const ends = "start full onMetaData flush stop complete full empty";
  for (const [cut, told] of [
    [4, ends],
    [2, ends],
    [4 + 1, "start full onMetaData empty"],
    [4 + last - 12, "start full onMetaData empty"],
    [4 + last - 5, ends],
  ] as const) {
    const stage = await playing(file.subarray(0, file.length - cut));
    assert.equal(stage.pass(3000).take(), told, `${cut} bytes less`);
    assert.equal(stage.awake, false, `${cut} bytes less`);
  }

  // All that was read is played before that.
  const cut = await playing(file.subarray(0, file.length - 5));
  cut.pass(3000);
  assert.deepEqual(seen(cut), [0.8, 0, 8]);

  // A connection that broke later than in the header is as such a file.
  const stage = new Stage();
  stage.stream.play("http://example.test/a.flv");
  stage.answers[0].open(file.length);
  stage.answers[0].data(file.subarray(0, file.length / 2));
  await Promise.resolve();
  stage.pass(20);
  await stage.answers[0].fail();
  assert.equal(stage.pass(3000).take(), "start onMetaData full empty");
});

test("a file cut before its buffer is full tells its script data, and a seek then no more than that", async () => {
  const file = streamFile({ video: 1000 });
  for (const to of [99, 0]) {
    const stage = new Stage();
    stage.stream.bufferTime = 5;
    await stage.play(file.subarray(0, file.length - 5));
    assert.equal(stage.pass(1000).take(), "start onMetaData");
    assert.deepEqual([stage.stream.time, stage.picture, stage.awake], [0, 0, false]);
    stage.stream.seek(to);
    assert.equal(
      stage.pass(1000).take(),
      to === 0
        ? "SeekStart.Notify Seek.Notify onMetaData"
        : "SeekStart.Notify Seek.InvalidTime stop flush",
    );
  }
});

test("an encrypted tag ends what is read, without a word", async () => {
  const tags = streamTags({ video: 2000 }).map(({ tag }) => tag);
  tags.splice(11, 0, flvTag(9 | 0x20, new Uint8Array(20), { time: 1000 }));
  const stage = await playing(flv(tags));
  assert.equal(stage.pass(3000).take(), "start full onMetaData");
  assert.equal(stage.stream.time, 0.9);
  assert.equal(stage.awake, false);
});

test("a stream that stands still at an encrypted tag lets go of its device and its channel", async () => {
  const log: string[] = [];
  let position = 0;
  const device = {
    get positionMs() {
      return position;
    },
    append: () => {},
    finish: () => log.push("finish"),
    stop: () => log.push("stop"),
    setMix: () => {},
  };
  const audio: AudioHost = {
    decode: () => Promise.reject(new Error("not a stream")),
    stream: () => {
      log.push("open");
      position = 0;
      return device;
    },
  };
  const stage = new Stage({ audio, live: true });
  stage.onTime = (ms) => {
    position += ms;
  };
  const tags = streamTags({ video: 1000, sound: 1000 }).map(({ tag }) => tag);
  await stage.play(flv([...tags, flvTag(9 | 0x20, new Uint8Array(20), { time: 1000 })]));
  stage.pass(3000);
  assert.deepEqual([stage.awake, log.splice(0)], [false, ["open", "finish"]]);
  // The mixer sees that it is over, gives the device time to play it out, and stops it.
  for (let i = 0; i < 2; i++) {
    finishTimelineSounds(stage.sounds);
    stage.pass(2000);
  }
  assert.deepEqual(log.splice(0), ["stop"]);

  stage.stream.seek(0);
  stage.pass(500);
  assert.deepEqual(log, ["open"], "a seek is heard again");
  assert.ok(stage.stream.time > 0.3);
});

test("a video codec that is not decoded fails the stream, and tells the console its name", async () => {
  for (const [codec, name] of [
    [6, "Screen Video 2"],
    [3, "Screen Video"],
    [9, "a codec FLV does not have"],
  ] as const) {
    const tags = [scriptTag(0, "onMetaData", { width: 64, height: 48 })];
    for (let time = 0; time < 1000; time += 100) {
      tags.push(videoTag(time, new Uint8Array(20), { codec }));
    }

    const stage = await playing(flv(tags));
    assert.equal(stage.pass(1000).take(), "start full onMetaData Play.Failed stop", name);
    assert.equal(stage.infos.at(-2)?.level, "status");
    assert.deepEqual([stage.stream.bytesLoaded, stage.stream.source.width], [0, 64]);
    assert.equal(stage.warnings.length, 1);
    assert.ok(stage.warnings[0].includes(name), stage.warnings[0]);
    // A seek as it starts finds no picture either.
    const sought = await playing(flv(tags));
    sought.stream.seek(0);
    assert.match(sought.pass(1000).take(), /Play\.Failed stop$/);
  }
});

test("a sound codec that is not decoded is silent, and the pictures go by the clock", async () => {
  const tags = streamTags({ video: 1000 });
  for (let time = 0; time < 2000; time += 32) {
    tags.push({ time: time === 0 ? 0 : 20 * time, tag: soundTag(time, 13) });
  }

  const stage = await playing(flv(tags.slice(0, 12).map(({ tag }) => tag)));
  stage.pass(500);
  assert.equal(stage.stream.time, 0.48);
  assert.equal(stage.warnings.length, 1);
});

test("a damaged tag says nothing of the sound that its file is in", async () => {
  const tags = streamTags({ video: 2000, sound: 2000 });
  const stray = { time: 400, tag: soundTag(400, 11) };
  const file = flv([...tags, stray].sort((a, b) => a.time - b.time).map(({ tag }) => tag));
  const stage = await playing(file);
  assert.match(stage.pass(3000).take(), /stop complete empty$/);
  assert.deepEqual(stage.warnings, []);

  const given = new Stage();
  given.stream.play(null);
  given.stream.append(file);
  await settled();
  given.pass(3000);
  assert.match(given.take(), / full empty$/);
  assert.deepEqual(given.warnings, []);

  // Sound that is in that codec is told of.
  const speex = flv(
    streamTags({ video: 1000 })
      .concat(Array.from({ length: 9 }, (_, n) => ({ time: n * 100, tag: soundTag(n * 100, 11) })))
      .sort((a, b) => a.time - b.time)
      .map(({ tag }) => tag),
  );
  given.stream.appendAction("resetBegin");
  given.stream.append(speex);
  assert.equal(given.warnings.length, 1);
  assert.match(given.warnings[0], /Speex/);
});

test("who hears of a picture's size may close the stream, seek, or play something else", async () => {
  const file = streamFile({ video: 2000, meta: null });
  for (const appended of [false, true]) {
    for (const [what, act, picture] of [
      ["close", (stream) => stream.close(), 0],
      ["play(null)", (stream) => stream.play(null), -1],
      ["play", (stream) => stream.play("http://example.test/other.flv"), -1],
      ["seek", (stream) => stream.seek(1), appended ? 0 : 10],
    ] as [string, (stream: Stage["stream"]) => void, number][]) {
      const stage = new Stage();
      let left = 1;
      stage.on = (event) => {
        if (event === "Video.DimensionChange" && left-- > 0) {
          act(stage.stream);
        }
      };
      if (appended) {
        stage.stream.play(null);
        stage.stream.append(file);
        await settled();
      } else {
        await stage.play(file);
      }

      stage.pass(40);
      assert.equal(left, 0);
      const name = `${what}, ${appended ? "bytes" : "a file"}`;
      assert.equal(stage.picture, picture, name);
      const { time } = stage.stream;
      stage.pass(500);
      // Only a file goes on, from where the seek took it.
      assert.equal(stage.stream.time > time, what === "seek" && !appended, name);
    }
  }
});

/** Pictures each 100 ms from `from` to `to`, and sounds likewise at the times of `sound`. */
const pieces = (video: [number, number][], sound: [number, number][]): Uint8Array => {
  const tags: { time: number; tag: Uint8Array }[] = [];
  for (const [from, to] of video) {
    for (let time = from; time < to; time += 100) {
      tags.push({ time, tag: videoTag(time, numbered((time / 100) % 100)) });
    }
  }

  for (const [from, to] of sound) {
    for (let time = from; time < to; time += SOUND_MS) {
      tags.push({ time, tag: soundTag(time) });
    }
  }

  return flv(tags.sort((a, b) => a.time - b.time).map(({ tag }) => tag));
};

test("sound that starts late has the time jump to it", async () => {
  const stage = await playing(pieces([[0, 3000]], [[1500, 3000]]));
  stage.pass(220);
  const { time } = stage.stream;
  assert.ok(time >= 1.5 && time < 1.7, `${time}`);
  // Too little is ahead then to go on at once.
  assert.equal(stage.take(), "start full Video.DimensionChange empty full");
});

test("a hole in the sound is passed over, and the pictures of it", async () => {
  const stage = await playing(
    pieces(
      [[0, 10_000]],
      [
        [0, 2000],
        [6000, 10_000],
      ],
    ),
  );
  stage.pass(2020);
  assert.equal(stage.picture, 20);
  stage.pass(100);
  assert.ok(stage.stream.time > 6 && stage.stream.time < 6.2, `${stage.stream.time}`);
  assert.equal(stage.picture, 61);
  assert.equal(
    stage.pass(4000).take(),
    "start full Video.DimensionChange flush stop complete empty",
  );

  const both = await playing(
    pieces(
      [
        [0, 1000],
        [3000, 4000],
      ],
      [
        [0, 1000],
        [3000, 4000],
      ],
    ),
  );
  both.pass(1200);
  assert.ok(both.stream.time > 3 && both.stream.time < 3.3, `${both.stream.time}`);
});

test("a gap in pictures alone is waited out, but for a long one", async () => {
  const stage = await playing(
    pieces(
      [
        [0, 1000],
        [3000, 4000],
      ],
      [],
    ),
  );
  stage.pass(2020);
  assert.deepEqual([stage.stream.time, stage.picture], [2, 30]);

  const late = await playing(pieces([[5000, 6000]], []));
  late.pass(1020);
  assert.deepEqual([late.stream.time, late.picture], [1, 50]);

  const later = await playing(pieces([[30_000, 33_000]], []));
  assert.equal(later.pass(40).take(), "start full Video.DimensionChange empty full");
  assert.equal(later.stream.time, 30);
});

test("with less than a second of pictures left when the sound was over for one, the end comes", async () => {
  // The sound ends at 2 s.
  for (const [video, end] of [
    [2500, 2.4],
    [3000, 2.9],
    [3500, 3],
    [3900, 3],
    [4500, 4.4],
  ]) {
    const stage = await playing({ video, sound: 2000 });
    while (!stage.told.includes("stop") && stage.now < 10_000) {
      stage.pass(20);
    }

    assert.ok(Math.abs(stage.now / 1000 - end) < 0.08, `${video}: ${stage.now}`);
    assert.equal(stage.stream.time, (video - 100) / 1000);
    assert.equal(stage.picture, video / 100 - 1);
  }

  // With much more, it ends as one without sound.
  const long = await playing({ video: 5000, sound: 1000 });
  assert.equal(long.pass(6000).take(), "start full onMetaData flush stop complete full empty");
});

test("sound longer than the pictures plays on under the last of them", async () => {
  const stage = await playing({ video: 1000, sound: 3000 });
  stage.pass(2500);
  assert.deepEqual([stage.stream.time, stage.picture], [2.48, 9]);
  assert.equal(stage.pass(600).take(), "start full onMetaData flush stop complete empty");
});

test("the time never goes back, whatever the file's times do", async () => {
  const file = (sound: boolean) => {
    const tags: Uint8Array[] = [];
    for (let n = 0; n < 30; n++) {
      const time = n * 100 - (n < 15 ? 0 : 800);
      tags.push(videoTag(time, numbered(n)));
      for (let k = 0; sound && k < 3; k++) {
        tags.push(soundTag(time + k * SOUND_MS));
      }
    }

    return flv(tags);
  };
  for (const sound of [false, true]) {
    const stage = await playing(file(sound));
    let last = 0;
    for (let ms = 0; ms < 4000; ms += 20) {
      stage.pass(20);
      assert.ok(stage.stream.time >= last, `${stage.stream.time} after ${last}`);
      last = stage.stream.time;
    }

    assert.equal(stage.picture, 29);
  }
});

test("frames before the first key frame are passed over", async () => {
  const tags: Uint8Array[] = [];
  for (let n = 0; n < 20; n++) {
    const key = n === 5 || n === 15;
    tags.push(videoTag(n * 100, numbered(n, { key }), { key }));
  }

  const stage = await playing(flv(tags));
  stage.pass(20);
  assert.deepEqual([stage.stream.time, stage.picture], [0, 5]);
  stage.pass(1000);
  assert.deepEqual([stage.stream.time, stage.picture], [1, 10]);
});

test("a stream's size is the metadata's until a picture says another", async () => {
  const stage = await playing({ video: 1000, meta: { width: 320, height: 200 } });
  const sizes: string[] = [];
  stage.on = (event) =>
    sizes.push(`${event} ${stage.stream.source.width}x${stage.stream.source.height}`);
  assert.equal(stage.stream.source.width, 0);
  stage.pass(20);
  assert.deepEqual(sizes, [
    "start 320x200",
    "full 320x200",
    "onMetaData 320x200",
    "Video.DimensionChange 16x16",
  ]);

  // And whenever it changes.
  const tags = [0, 1, 2, 3].map((n) =>
    videoTag(n * 100, numbered(n, n < 2 ? {} : { width: 48, height: 32 })),
  );
  const changing = await playing(flv(tags));
  assert.equal(
    changing.pass(1000).take(),
    "start full Video.DimensionChange flush Video.DimensionChange stop complete full empty",
  );
  assert.deepEqual([changing.stream.source.width, changing.stream.source.height], [48, 32]);
});

test("a player that stood still goes on with the picture due, over as many looks as that takes", async () => {
  const stage = await playing({ video: 3000, sound: 3000 });
  stage.pass(500);
  // All it had read is played, no more.
  stage.pass(1500, 1500);
  assert.deepEqual([stage.stream.time, stage.picture], [1.98, 20]);

  // Frames of 255 by 255 pixels, 65,025 each: some 60 are decoded in a look.
  const large = await playing({ video: 24_000, frame: 40, key: 20_000, width: 255, height: 255 });
  large.stream.bufferTime = 9;
  large.pass(1000);
  const before = large.stream.decodedFrames;
  large.pass(8000, 8000);
  assert.ok(large.stream.time > 7, `${large.stream.time}`);
  const got: number[] = [];
  for (let i = 0; i < 5; i++) {
    got.push(large.picture);
    large.pass(1, 1);
  }

  const ahead = (got[1] - got[0] + 100) % 100;
  assert.equal(large.stream.decodedFrames, before + 4);
  assert.ok(ahead >= 50 && ahead <= 70, got.join(" "));
  assert.equal(large.picture, Math.round((large.stream.time * 1000) / 40) % 100);
});

test("the mixer's stop silences a stream for good, and its reader stops too", async () => {
  const stage = await playing({ video: 10_000, sound: 10_000 });
  stage.pass(1000);
  stage.take();
  stopTimelineSounds(stage.sounds);
  stage.pass(5000);
  // It plays what was read, by the player's clock, and stands still without a word.
  assert.equal(stage.take(), "");
  const { time } = stage.stream;
  assert.ok(time > 3.3 && time < 3.5, `${time}`);
  assert.equal(stage.awake, false);
  stage.stream.pause();
  stage.stream.resume();
  stage.pass(1000);
  assert.ok(stage.stream.time > time + 0.5, "a pause brings it back");

  // Where all was read it ends as ever.
  const short = await playing({ video: 3000, sound: 3000 });
  short.pass(1500);
  short.take();
  stopTimelineSounds(short.sounds);
  assert.equal(short.pass(3000).take(), "stop complete empty");
});

test("resume(), and a seek refused, cost a stream that plays none of its time", async () => {
  const stage = await playing({ video: 3000 });
  stage.pass(100);
  const before = stage.stream.time;
  for (let i = 0; i < 40; i++) {
    // Scripts run some time after the look, and call it each frame.
    stage.now += 10;
    stage.stream.resume();
    stage.stream.seek(-1);
    stage.pass(10);
  }
  assert.equal(Math.round((stage.stream.time - before) * 1000), 800);

  // What goes by while it is paused does not count.
  stage.stream.pause();
  const { time } = stage.stream;
  stage.pass(100);
  stage.now += 15;
  stage.stream.resume();
  stage.pass(5);
  assert.equal(Math.round((stage.stream.time - time) * 1000), 5);
});

test("a stream is looked at only while something may come of it", async () => {
  const stage = await playing({ video: 1000 });
  assert.equal(stage.awake, true);
  stage.pass(500);
  stage.stream.pause();
  stage.pass(100);
  assert.equal(stage.awake, false, "paused, all read");
  stage.stream.resume();
  assert.equal(stage.awake, true);
  stage.pass(1000);
  assert.equal(stage.awake, false, "ended");
  stage.stream.seek(0);
  assert.equal(stage.awake, true);
  stage.take();
  stage.streams.end(null);
  assert.equal(stage.pass(2000).take(), "");
  assert.deepEqual([stage.awake, stage.stream.time], [false, 0]);
});

test("what is told goes by the SWF's version, whatever its scripts are", async () => {
  const text = new TextEncoder().encode("<html>This page is not here.</html>");
  const told = async (swfVersion: number): Promise<string[]> => {
    const stage = new Stage({ swfVersion });
    const { stream } = stage;
    await stage.play(streamFile({ video: 1000, sound: 1000 }));
    stage.pass(300);
    stream.pause();
    stream.resume();
    stream.seek(0);
    const lines = [stage.pass(1500).take()];

    // Past the last key frame.
    await stage.play(streamFile({ video: 1000 }));
    stage.pass(300).take();
    stream.seek(9);
    lines.push(stage.pass(100).take());

    for (const bytes of [text, text.subarray(0, 2)]) {
      stream.play("http://example.test/none.flv");
      await stage.answers.at(-1)?.end({ bytes, status: 404 });
      lines.push(stage.pass(100).take());
    }

    return lines;
  };
  const played = "start full onMetaData flush";
  const sought = "Seek.Notify Seek.Complete onMetaData full flush";
  const none = "Play.StreamNotFound";
  const old = [`${played} ${sought} flush stop empty`, "Seek.InvalidTime flush stop flush"];
  assert.deepEqual(await told(9), [...old, none, none]);
  assert.deepEqual(await told(10), [...old, `${none} flush stop flush`, "flush stop flush"]);
  const later = ["Seek.InvalidTime stop flush", `${none} stop flush`, "stop flush"];
  assert.deepEqual(await told(11), [`${played} ${sought} stop empty`, ...later]);
  const [invalid, ...failed] = later;
  assert.deepEqual(await told(12), [
    `${played} Pause.Notify Unpause.Notify SeekStart.Notify ${sought} stop complete empty`,
    `SeekStart.Notify ${invalid}`,
    ...failed,
  ]);
});

test("a pause of bytes a script gives is told to every version, a seek's start is not", async () => {
  const told = async (swfVersion: number): Promise<string> => {
    const stage = new Stage({ swfVersion });
    const { stream } = stage;
    stream.play(null);
    stream.append(streamFile({ video: 1000 }));
    await settled();
    stage.pass(300).take();
    stream.pause();
    stream.seek(0);
    stream.resume();
    return stage.take();
  };
  assert.equal(await told(9), "Pause.Notify Unpause.Notify");
  assert.equal(await told(12), "Pause.Notify SeekStart.Notify Unpause.Notify");
});
