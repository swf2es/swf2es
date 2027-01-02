import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { FlvReader } from "../../../../../packages/format/dist/index.js";
import { prepareMp3 } from "../../../../../packages/native/dist/mp3/index.js";
import { mp3Frames } from "../../../../../packages/player/dist/media/mp3.js";
import { stopTimelineSounds } from "../../../../../packages/player/dist/media/sounds.js";
import type { AppendAction } from "../../../../../packages/player/dist/media/stream/stream.js";
import { flv, flvHeader, flvTag, flvTags } from "../../../../flv-writer.ts";
import {
  numbered,
  type StreamFile,
  scriptTag,
  soundTag,
  streamFile,
  streamTags,
  videoTag,
} from "../../../../stream-media.ts";
import { Device, lengthOf } from "./device.ts";
import { aacTag, h264Tag, LateCodecs, setupOf } from "./late-codecs.ts";
import { Stage, settled } from "./stage.ts";

await prepareMp3();
setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

// NetStream.appendBytes, as Flash Player 32 has it (measured with its projector).

/** A stage whose stream waits for bytes, then gets each of `given`: bytes, or what is said of them. */
async function fed(...given: (Uint8Array | AppendAction)[]): Promise<Stage> {
  const stage = new Stage();
  stage.stream.play(null);
  give(stage, ...given);
  // A decoder is waited for before anything plays.
  await settled();
  return stage;
}

function give({ stream }: Stage, ...given: (Uint8Array | AppendAction)[]): void {
  for (const one of given) {
    if (typeof one === "string") {
      assert.ok(stream.appendAction(one));
    } else {
      assert.ok(stream.append(one));
    }
  }
}

/** The tags of `file` from `from` ms up to `to`, as a script gives them after a seek: without a header. */
const tagsOf = (file: StreamFile, from = 0, to = Number.POSITIVE_INFINITY): Uint8Array =>
  flvTags(
    streamTags(file)
      .filter(({ time }) => time >= from && time < to)
      .map(({ tag }) => tag),
  ).subarray(4);

/** What is told as `ms` go by, each with when it is, and the stream's time then. */
function toldBy(stage: Stage, ms: number): string[] {
  const told: string[] = [];
  stage.on = (event) => told.push(`${event} ${stage.now}/${stage.stream.time}`);
  stage.pass(ms);
  stage.on = () => {};
  return told;
}

const SECOND: StreamFile = { video: 1000, sound: 1000 };

test("bytes are taken after play(null) alone, and by a closed stream for nothing", async () => {
  const stage = new Stage();
  const { stream } = stage;
  const file = streamFile(SECOND);
  assert.equal(stream.append(file), null);
  assert.equal(stream.appendAction("resetBegin"), false);

  await stage.play(streamFile({ video: 3000 }));
  stage.pass(200);
  assert.equal(stream.append(file), null);
  assert.equal(stream.appendAction("endSequence"), false);

  stream.play(null);
  stream.close();
  assert.deepEqual(stream.append(file), [{ time: 0, at: 97 }]);
  stage.take();
  assert.equal(stage.pass(1000).take(), "");
  assert.equal(stream.bufferLength, 0);

  // It has had its header: tags come next, and another header only after a reset.
  stream.play(null);
  give(stage, tagsOf(SECOND));
  await settled();
  assert.equal(stage.pass(20).take(), "onMetaData full");
  stream.play(null);
  give(stage, "resetBegin", file);
  await settled();
  assert.equal(stage.pass(20).take(), "onMetaData full");
});

test("what is given is there at once, and plays without a start, a stop or an end but those a script says", async () => {
  const stage = await fed(streamFile({ video: 5000, sound: 5000 }));
  const { stream } = stage;
  assert.equal(stream.bufferLength, 4.992, "there is no limit ahead");
  assert.equal(stage.take(), "", "nothing is told in the call");
  assert.equal(stage.pass(20).take(), "onMetaData full");
  assert.deepEqual([stream.bytesLoaded, stream.bytesTotal, stream.info.url], [0, 0, null]);
  assert.equal(stream.time, 0);
  assert.equal(stage.pass(1000).take(), "");
  assert.deepEqual([stream.time, stage.picture], [1, 10]);

  // It runs dry a little before the end of what there is, and stands.
  assert.equal(stage.pass(4000).take(), "empty");
  assert.equal(stream.time, 4.94);
  assert.equal(stage.pass(4000).take(), "");
  assert.ok(!stage.awake, "nobody looks at it until more comes");
  give(stage, tagsOf({ video: 6000, sound: 6000 }, 5000));
  assert.deepEqual(toldBy(stage, 1100), ["full 9040/4.94", "empty 10040/5.94"]);
});

test("bytes may be cut anywhere", async () => {
  const file = streamFile(SECOND);
  const whole = await fed(file, "endSequence");
  const told = toldBy(whole, 2000);
  for (const size of [1, 2, 7, 50, 333]) {
    const stage = new Stage();
    stage.stream.play(null);
    const points: unknown[] = [];
    for (let at = 0; at < file.length; at += size) {
      points.push(...(stage.stream.append(file.subarray(at, at + size)) ?? []));
    }

    assert.deepEqual(points, [{ time: 0, at: 97 }]);
    give(stage, "endSequence");
    await settled();
    assert.deepEqual(toldBy(stage, 2000), told, `in pieces of ${size}`);
  }
});

test("the end a script says is told with the full buffer, and empty once all was played", async () => {
  const both = await fed(streamFile(SECOND), "endSequence");
  assert.deepEqual(toldBy(both, 1500), [
    "onMetaData 20/0",
    "full 20/0",
    "flush 20/0",
    "empty 940/0.992",
  ]);
  assert.equal(both.stream.bufferLength, 0);

  // Pictures alone fill the buffer once more, and sound alone is empty a second later.
  const video = await fed(streamFile({ video: 1000 }), "endSequence");
  assert.deepEqual(toldBy(video, 3000).slice(3), ["full 940/0.9", "empty 940/0.9"]);
  const sound = await fed(streamFile({ sound: 1000 }), "endSequence");
  assert.deepEqual(toldBy(sound, 3000).slice(3), ["empty 2020/0.992"]);

  // The first that ends, ends all.
  const longer = await fed(streamFile({ video: 2000, sound: 4000 }), "endSequence");
  assert.deepEqual(toldBy(longer, 5000).slice(3), ["empty 1940/3.968"]);
  const shorter = await fed(streamFile({ video: 4000, sound: 2016 }), "endSequence");
  assert.deepEqual(toldBy(shorter, 5000).slice(3), ["empty 2060/3.9"]);

  // Of nothing, and told while it plays, dry and paused.
  assert.deepEqual(toldBy(await fed("endSequence"), 1000), ["full 20/0", "flush 20/0"]);
  const late = await fed(streamFile(SECOND));
  late.pass(520).take();
  give(late, "endSequence");
  assert.equal(late.pass(20).take(), "flush");
  assert.equal(late.pass(500).take(), "empty");
  const dry = await fed(streamFile(SECOND));
  assert.equal(dry.pass(3000).take(), "onMetaData full empty");
  give(dry, "endSequence");
  assert.equal(dry.pass(200).take(), "full flush empty");
  const paused = await fed();
  paused.stream.pause();
  give(paused, streamFile(SECOND), "endSequence");
  await settled();
  assert.equal(paused.pass(3000).take(), "Pause.Notify onMetaData full flush");
  assert.equal(paused.stream.time, 0);
  assert.ok(!paused.awake);
  paused.stream.resume();
  assert.equal(paused.pass(1500).take(), "Unpause.Notify empty");
});

test("each part is put after the one before: its first tag at the time of the last", async () => {
  // Its own times start anywhere, and its second header is a part's as well.
  const part = flv([
    scriptTag(7000, "cue"),
    videoTag(7000, numbered(50)),
    videoTag(7100, numbered(51)),
    videoTag(7200, numbered(52)),
  ]);
  const stage = await fed(streamFile({ video: 500 }), "resetBegin", part, "resetSeek");
  assert.equal(stage.stream.bufferLength, 0.6);
  give(stage, tagsOf({ video: 2000, meta: null }, 1000));
  assert.equal(stage.stream.bufferLength, 1.5);
  assert.deepEqual(toldBy(stage, 2000), [
    "onMetaData 20/0",
    "full 20/0",
    "cue 400 420/0.4",
    "empty 1460/1.44",
  ]);

  // The last tag's time counts, not the latest.
  const back = flv([videoTag(0, numbered(1)), soundTag(500), videoTag(300, numbered(2))]);
  assert.equal((await fed(back, "resetBegin", part)).stream.bufferLength, 0.5);

  // Without a reset the tags' times are as they stand.
  const gap = await fed(streamFile({ video: 500 }), tagsOf({ video: 2000, meta: null }, 1000));
  assert.equal(gap.stream.bufferLength, 1.9);
  // A tag that was cut short is dropped by a reset.
  const file = streamFile({ video: 500 });
  const cut = await fed(file.subarray(0, -10), "resetBegin", part);
  assert.equal(cut.stream.bufferLength, 0.5);
});

/** The stream's time every half second as `ms` go by, and when it told that it was empty. */
function timesOf(stage: Stage, ms: number): { times: number[]; empty: number[] } {
  const times: number[] = [];
  const empty: number[] = [];
  stage.on = (event) => event === "empty" && empty.push(stage.now);
  for (const end = stage.now + ms; stage.now < end; ) {
    times.push(stage.pass(500).stream.time);
  }

  return { times, empty };
}

const near = (got: readonly number[], wanted: readonly number[], what: string): void => {
  assert.equal(got.length, wanted.length, `${what}: ${got}`);
  assert.ok(
    got.every((time, i) => Math.abs(time - wanted[i]) <= 0.045),
    `${what}: ${got} in place of ${wanted}`,
  );
};

test("once sound has played, a part plays out up to its own first sound, or to its end without one", async () => {
  const both = streamFile(SECOND);
  const silent = streamFile({ video: 2000 });
  // In Flash 1.02 -> 3.979 s took three seconds, and so did each of the others.
  for (const [what, parts, times, empty] of [
    ["a silent part last", [both, silent], [0.5, 1, 1.5, 2, 2.5, 2.9], 2940],
    ["between two with sound", [both, silent, both], [0.5, 1, 1.5, 2, 2.5, 3], 3840],
    [
      "one whose sound is late",
      [both, flv([...streamTags({ video: 2000 }), { tag: soundTag(1500) }].map(({ tag }) => tag))],
      [0.5, 1, 1.5, 2, 2.5, 2.9],
      2580,
    ],
    ["two silent ones", [both, silent, silent], [0.5, 1, 1.5, 2, 2.5, 3], 4840],
    // Before any sound it is jumped over.
    ["a silent part first", [silent, both], [2.4, 2.9, 2.9, 2.9, 2.9, 2.9], 960],
  ] as const) {
    const given = parts.flatMap((part): (Uint8Array | AppendAction)[] => ["resetBegin", part]);
    const stage = await fed(...given.slice(1), "endSequence");
    const { times: got, empty: first } = timesOf(stage, 3000);
    near(got, times, what);
    first.push(...timesOf(stage, 3000).empty);
    near(
      first.map((ms) => ms / 1000),
      [empty / 1000],
      `${what}, its end`,
    );
  }

  // Within a part the sound's end is the end, and a hole in it is jumped over.
  const hole = await fed(streamFile({ video: 3000, sound: 1000 }), "endSequence");
  near(timesOf(hole, 2000).times, [0.5, 1, 2.9, 2.9], "the same with no reset between");
  const short = await fed(
    streamFile({ video: 2000, sound: 1000 }),
    "resetBegin",
    silent,
    "endSequence",
  );
  near(timesOf(short, 2500).times, [0.5, 1, 2.4, 2.9, 3.4], "the first's sound over early");
});

test("a part without sound plays out after a seek, but not after play(null), close() or an end", async () => {
  const both = streamFile(SECOND);
  const silent = streamFile({ video: 2000 });
  const out = [0.5, 1, 1.5, 2, 2.5, 2.9];
  const jumped = [2.4, 2.9, 2.9, 2.9, 2.9, 2.9];
  const ended = (stage: Stage) => {
    give(stage, "endSequence");
    stage.pass(2000);
  };
  for (const [what, first, then, times] of [
    ["a seek", both, ({ stream }) => stream.seek(0), out],
    [
      "two seeks",
      both,
      (stage) => {
        stage.stream.seek(0);
        stage.pass(300).stream.seek(0);
      },
      out,
    ],
    [
      "a seek after the end",
      both,
      (stage) => {
        ended(stage);
        stage.stream.seek(0);
      },
      out,
    ],
    ["a seek with no sound so far", silent, ({ stream }) => stream.seek(0), jumped],
    ["play(null)", both, ({ stream }) => stream.play(null), jumped],
    [
      "close()",
      both,
      ({ stream }) => {
        stream.close();
        stream.play(null);
      },
      jumped,
    ],
    [
      "play(null) and a seek",
      both,
      ({ stream }) => {
        stream.play(null);
        stream.seek(0);
      },
      jumped,
    ],
    ["the end", both, ended, jumped.map((time) => time + 1)],
    [
      "a seek once it went on after the end",
      both,
      (stage) => {
        ended(stage);
        give(stage, "resetBegin", silent);
        stage.pass(300).stream.seek(0);
      },
      jumped,
    ],
  ] satisfies [string, Uint8Array, (stage: Stage) => void, number[]][]) {
    const stage = await fed(first);
    then(stage.pass(600));
    give(stage, "resetBegin", silent, "resetBegin", both, "endSequence");
    await settled();
    near(timesOf(stage, 3000).times, times, what);
    stage.pass(1500);
    assert.equal(stage.told.at(-1), "empty", what);
  }

  // Nothing but the silent part: it ends with its last picture.
  const alone = await fed(both);
  alone.pass(600).stream.seek(0);
  give(alone, "resetBegin", silent, "endSequence");
  await settled();
  alone.take();
  near(timesOf(alone, 2500).times, [0.5, 1, 1.5, 1.9, 1.9], "alone");
  assert.equal(alone.take(), "Seek.Notify onMetaData full flush empty");
});

test("a silent part is silence to the device, however late it comes", async () => {
  const { stage, device } = heard();
  const silent = flv(Array.from({ length: 21 }, (_, i) => videoTag(i * 100, numbered(10 + i))));
  give(stage, loud(1, 0), "resetBegin", silent);
  await stage.live(500);
  give(stage, "resetBegin", loud(3, 40), "endSequence");
  await stage.live(2000);
  assert.ok(Math.abs(stage.stream.time - 2.48) < 0.03, `${stage.stream.time}`);
  await stage.live(2000);
  assert.equal(device.streams.length, 1);
  // The silent part starts at the first one's last picture and sound, which goes on 100 ms.
  assert.equal(Math.round(lengthOf(device.last)), 3900);
  assert.deepEqual(
    [500, 1050, 2000, 2850, 3000].map((ms) =>
      Math.round(device.last.samples[0][Math.round(ms * 44.1)] * 32768),
    ),
    [0x0101, 0, 0, 0, 0x0303],
  );
  assert.match(stage.take(), /^full Video.DimensionChange flush empty$/);

  // After Buffer.Empty, and with pictures ahead of their sound in the bytes.
  const dry = heard();
  give(dry.stage, loud(1, 0));
  await dry.stage.live(1500);
  assert.equal(dry.stage.take(), "full Video.DimensionChange empty");
  const ahead = flv([
    ...Array.from({ length: 11 }, (_, i) => videoTag(i * 100, numbered(i))),
    ...Array.from({ length: 10 }, (_, i) => loudTag(2, i)),
  ]);
  give(dry.stage, "resetBegin", silent, "resetBegin", ahead, "endSequence");
  await dry.stage.live(1000);
  assert.ok(Math.abs(dry.stage.stream.time - 1.8) < 0.05, `${dry.stage.stream.time}`);
  await dry.stage.live(3000);
  // From where the first was left, 0.84 s, to the end.
  assert.equal(Math.round(lengthOf(dry.device.last)), 3900 - 840);
  assert.equal(dry.stage.take(), "full flush empty");
});

test("the time does not stand still where a part's pictures are ahead of its sound", async () => {
  for (const ahead of [2, 6]) {
    const { stage, device } = heard();
    const { stream } = stage;
    // The first part's pictures and sound are over at once, so that the next one's follow on both.
    const last = flvTags([videoTag(1000, numbered(10))]).subarray(4);
    give(stage, loud(1, 0), last, "resetBegin", flv([]));
    const tags = Array.from({ length: 20 + ahead }, (_, i) => [
      ...(i < 20 ? [{ i, tag: videoTag(i * 100, numbered(10 + i)) }] : []),
      ...(i < ahead ? [] : [{ i: i - ahead, tag: loudTag(2, i - ahead) }]),
    ]).flat();

    // One at a time, each 800 ms before it is due, as by a page that reads a stream as it plays.
    let still = 0;
    for (let time = -1; stream.time < 2.5; time = stream.time) {
      while (tags.length > 0 && tags[0].i * 100 <= stage.now - 1000 + 800) {
        give(stage, flvTags([tags[0].tag]).subarray(4));
        tags.shift();
      }

      await stage.live(20);
      still += stream.time === time ? 1 : 0;
      assert.ok(stage.now < 5000, `it stands at ${stream.time}`);
    }

    assert.ok(still <= 1, `${ahead * 100} ms ahead it stood for ${still * 20} ms`);
    // Nothing is put between the two parts' sound.
    const at = (ms: number) => device.last.samples[0][Math.round(ms * 44.1)] * 32768;
    assert.deepEqual([at(990), at(1010)].map(Math.round), [0x0101, 0x0202]);
  }
});

test("a silent part's pauses are waited out, but for a long one, and none of it is kept", async () => {
  const stage = await fed(
    streamFile(SECOND),
    "resetBegin",
    flv([0, 3000, 20_000, 20_500].map((time) => videoTag(time, numbered(time / 500)))),
    "endSequence",
  );
  near(timesOf(stage, 4500).times, [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 21.5], "its time");

  // Silence counts as the sound that is read ahead, and is no data.
  const ahead = await fed(streamFile(SECOND), "resetBegin", streamFile({ video: 5000 }));
  ahead.pass(20);
  assert.ok(Math.abs(ahead.stream.info.sound.length - ahead.stream.info.video.length) < 110);
  assert.ok(ahead.stream.info.sound.bytes <= 32 * 64);
  ahead.pass(6000);
  assert.deepEqual(ahead.stream.info.sound, { length: 0, bytes: 0 });
});

test("where the last part has sound alone, the end comes a second after the pictures", async () => {
  const stage = await fed(
    streamFile(SECOND),
    "resetBegin",
    streamFile({ sound: 3000 }),
    "endSequence",
  );
  near(timesOf(stage, 4000).empty, [1980], "its end");
  const shorter = await fed(
    streamFile(SECOND),
    "resetBegin",
    streamFile({ sound: 500 }),
    "endSequence",
  );
  near(timesOf(shorter, 4000).empty, [1560], "a short one's");
});

test("the time starts with the first sound or the first picture that shows", async () => {
  // From 5.5 s on, put at 0: no picture shows before the key frame at 6 s.
  const stage = await fed(flvHeader(), Uint8Array.of(0, 0, 0, 0), tagsOf({ video: 7000 }, 5500));
  stage.pass(20);
  assert.deepEqual([stage.stream.time, stage.picture], [0.5, 60]);
});

test("a seek empties the buffer in the call, and nothing comes in before a reset", async () => {
  const stage = await fed(streamFile({ video: 5000, sound: 5000 }));
  const { stream } = stage;
  stage.pass(1020).take();
  stream.seek(3);
  assert.equal(stage.take(), "SeekStart.Notify");
  assert.deepEqual([stream.time, stream.bufferLength, stage.picture], [1, 0, 10]);
  const from = tagsOf({ video: 5000, sound: 5000 }, 3000);
  assert.deepEqual(stream.append(from), []);
  give(stage, "endSequence");
  assert.equal(stage.pass(500).take(), "Seek.Notify");
  assert.equal(stage.infos.at(-1)?.seekPoint, 3);
  assert.equal(stream.bufferLength, 0);

  give(stage, "resetSeek");
  assert.deepEqual(stream.append(from), [
    { time: 3000, at: 0 },
    { time: 4000, at: 2789 },
  ]);
  assert.equal(stream.time, 1, "the time is the old one until a picture shows");
  assert.equal(stage.pass(20).take(), "full");
  assert.deepEqual([stream.time, stage.picture], [0, 30]);
  assert.equal(stage.pass(5000).take(), "empty");

  // Each seek is told, also of what is no time, which changes nothing else.
  const other = await fed(streamFile({ video: 5000, sound: 5000 }));
  other.pass(1020).take();
  other.stream.seek(-1);
  other.stream.seek(Number.NaN);
  assert.equal(other.take(), "");
  assert.ok(other.stream.bufferLength > 3.9);
  other.stream.seek(1.2345678);
  other.stream.seek(0);
  assert.equal(other.take(), "SeekStart.Notify SeekStart.Notify");
  assert.equal(other.pass(20).take(), "Seek.Notify Seek.Notify Seek.Notify Seek.Notify");
  assert.deepEqual(
    other.infos.slice(-4).map(({ seekPoint }) => seekPoint),
    [-1, Number.NaN, 1.2345678, 0],
  );
});

test("play(null) again goes on from a tag, from 0, and lets in what a seek shut out", async () => {
  const stage = await fed(streamFile({ video: 5000, sound: 5000 }));
  const { stream } = stage;
  stage.pass(1020).take();
  stream.seek(3);
  stream.play(null);
  give(stage, tagsOf({ video: 5000, sound: 5000 }, 3000));
  await settled();
  assert.equal(stream.bufferLength, 1.992);
  assert.deepEqual([stream.time, stage.picture], [1, -1]);
  stage.pass(520);
  assert.deepEqual([stream.time, stage.picture], [0.508, 35]);
});

test("a script may go on after the end, from the handler of what tells it", async () => {
  const file = streamFile(SECOND);
  for (const [when, gap] of [
    ["empty", ["full", "flush", "empty"]],
    ["flush", ["flush"]],
  ] as const) {
    const stage = await fed(file, "endSequence");
    let left = 2;
    const told: string[] = [];
    stage.on = (event) => {
      told.push(event);
      if (event === when && left-- > 0) {
        give(stage, "resetBegin", file, "endSequence");
      }
    };
    stage.pass(5000);
    const parts = told.filter((event) => !event.startsWith("onMetaData"));
    assert.deepEqual(
      parts,
      when === "empty"
        ? ["full", "flush", "empty", ...gap, ...gap]
        : ["full", "flush", ...gap, ...gap, "empty"],
    );
    assert.equal(told.length - parts.length, 3);
    assert.equal(stage.stream.time, 2.976);
  }
});

test("pictures given by a handler of their end play on, with no end said of them", async () => {
  const file = streamFile({ video: 1000 });
  const stage = await fed(file, "endSequence");
  const told: string[] = [];
  stage.on = (event) => {
    told.push(event);
    if (event === "empty") {
      stage.on = (next) => told.push(next);
      give(stage, "resetBegin", file);
    }
  };
  stage.pass(1500);
  assert.equal(told.filter((event) => event === "full").length, 3);
  const before = stage.stream.time;
  assert.ok(before > 1.2, `${before}`);
  stage.pass(200);
  assert.ok(Math.abs(stage.stream.time - before - 0.2) < 0.03);
});

test("after an end pictures go on from the last one, and need no key frame", async () => {
  const film = { video: 3000, key: 3000, meta: null };
  for (const action of [null, "resetSeek"] as const) {
    const stage = await fed(flvHeader(), Uint8Array.of(0, 0, 0, 0), tagsOf(film, 0, 1400));
    give(stage, "endSequence");
    assert.match(stage.pass(2000).take(), /full empty$/);
    assert.deepEqual([stage.stream.time, stage.picture], [1.3, 13]);
    assert.ok(!stage.awake);
    if (action) {
      give(stage, action);
    }

    give(stage, tagsOf(film, 1400), "endSequence");
    await settled();
    const at = action ? 1300 : 1400;
    assert.deepEqual(toldBy(stage, 20), [
      `full ${stage.now}/${at / 1000}`,
      `flush ${stage.now}/${at / 1000}`,
    ]);
    stage.pass(480);
    assert.equal(stage.stream.time, (at + 480) / 1000);
    // Only its first block is its own: the others are the key frame's, as its decoder has them.
    const { picture } = stage.stream.source;
    assert.ok(picture && "pixels" in picture);
    assert.equal(stage.picture, Math.round((at + 480 + (1400 - at)) / 100));
    assert.ok(stage.stream.decodedFrames > 14);
    assert.match(stage.pass(2000).take(), /full empty$/);
  }

  // A seek starts anew, from a key frame.
  const sought = await fed(streamFile({ video: 1000 }), "endSequence");
  sought.pass(2000).take();
  sought.stream.seek(0);
  give(sought, "resetSeek", tagsOf(film, 100));
  assert.equal(sought.stream.bufferLength, 0);
});

test("bytes that are no FLV end the stream for good, and the log says so once", async () => {
  const text = new TextEncoder().encode("This is no film at all.");
  const stage = await fed(text);
  assert.equal(stage.warnings.length, 1);
  give(stage, "endSequence", "resetBegin", streamFile(SECOND));
  stage.stream.play(null);
  give(stage, "resetBegin", text, streamFile(SECOND), "endSequence");
  assert.equal(stage.pass(3000).take(), "");
  assert.ok(!stage.awake);
  assert.equal(stage.warnings.length, 1);

  // So do tags before the first header, and what comes with a later one; what was read plays on.
  assert.equal((await fed("resetSeek", tagsOf(SECOND))).pass(1000).take(), "");
  const second = await fed(
    streamFile(SECOND),
    "resetBegin",
    text,
    "resetBegin",
    streamFile(SECOND),
    "endSequence",
  );
  assert.equal(second.pass(3000).take(), "onMetaData full");
  assert.equal(second.stream.time, 0.992);
  assert.ok(!second.awake);
  assert.equal(second.warnings.length, 1);
});

test("a script is told of each key frame, and of each tag where the header says there are no pictures", async () => {
  const { stream } = await fed();
  const file = streamFile({ video: 2500, more: [{ time: 1000, tag: scriptTag(1000, "cue") }] });
  const points = stream.append(file) ?? [];
  assert.deepEqual(
    points.map(({ time }) => time),
    [0, 1000, 2000],
  );
  for (const { at } of points) {
    assert.equal(file[at], 9);
  }

  // The place is counted from the last reset.
  stream.appendAction("resetSeek");
  assert.deepEqual(stream.append(tagsOf({ video: 2500 }, 2000)), [{ time: 2000, at: 0 }]);

  const silent = [scriptTag(0, "onMetaData", {}), soundTag(0), soundTag(32)];
  const all = (await fed()).stream.append(flv(silent, flvHeader({ flags: 4 }))) ?? [];
  assert.deepEqual(
    all.map(({ time }) => time),
    [0, 0, 32],
  );
  const pictures = [
    ...silent,
    videoTag(40, numbered(1)),
    soundTag(64),
    videoTag(80, numbered(2), { key: false }),
  ];
  assert.equal((await fed()).stream.append(flv(pictures, flvHeader({ flags: 4 })))?.length, 4);

  const h264 = [h264Tag(0, setupOf(), { kind: 0 }), h264Tag(0, [1]), aacTag(0, [0x12, 0x10], 0)];
  assert.equal((await fed()).stream.append(flv(h264.map(({ tag }) => tag)))?.length, 2);
});

test("what it has in no codec that plays ends it as a file", async () => {
  const stage = await fed(flv([videoTag(0, new Uint8Array(20), { codec: 3 })]));
  assert.equal(stage.pass(100).take(), "Play.Failed stop");
  assert.equal(stage.warnings.length, 1);
});

/** What shows as `ms` go by: each picture's number, and the stream's time then. */
async function shownBy(stage: Stage, ms: number): Promise<string[]> {
  const shown: string[] = [];
  let last = stage.picture;
  for (const end = stage.now + ms; stage.now < end; ) {
    await stage.step(20);
    if (stage.picture !== last) {
      last = stage.picture;
      shown.push(`${last}@${Math.round(stage.stream.time * 1000)}`);
    }
  }

  return shown;
}

/** `count` frames of H.264 from picture `n` on, 100 ms each, the first after setup data and a key frame. */
const h264 = (n: number, count: number): Uint8Array =>
  flv([
    h264Tag(0, setupOf(), { kind: 0 }).tag,
    ...Array.from({ length: count }, (_, i) => h264Tag(i * 100, [n + i], { key: i === 0 }).tag),
  ]);

test("parts in several codecs follow each other, each picture at its time", async () => {
  const own = (n: number) =>
    flv(Array.from({ length: 5 }, (_, i) => videoTag(i * 100, numbered(n + i))));
  const codecs = new LateCodecs();
  const stage = new Stage({ codecs: codecs.codecs });
  stage.stream.play(null);
  give(stage, own(10), "resetBegin", h264(20, 5), "resetBegin", own(30), "resetBegin", h264(40, 5));
  give(stage, "endSequence");
  await settled();
  // The first of each part is where the last one before is, which it takes the place of.
  assert.deepEqual(await shownBy(stage, 2000), [
    ...["10@0", "11@60", "12@160", "13@260"],
    ...["14@360", "20@400", "21@460", "22@560", "23@660"],
    ...["24@760", "30@800", "31@860", "32@960", "33@1060"],
    ...["34@1160", "40@1200", "41@1260", "42@1360", "43@1460", "44@1560"],
  ]);
  assert.equal(stage.take().split(" ").at(-1), "empty");
});

test("H.264 goes on after an end, which made its decoder give all it had", async () => {
  const codecs = new LateCodecs({ held: 2 });
  const stage = new Stage({ codecs: codecs.codecs });
  stage.stream.play(null);
  give(stage, h264(0, 5), "endSequence");
  assert.deepEqual(await shownBy(stage, 300), ["0@0", "1@60", "2@160", "3@260"]);
  // While the last are shown, and once none is left.
  give(stage, "resetBegin", h264(10, 5), "endSequence");
  assert.deepEqual(await shownBy(stage, 800), [
    ...["4@360", "10@400", "11@460", "12@560", "13@660", "14@760"],
  ]);
  stage.take();
  await stage.step(1000);
  give(stage, "resetBegin", h264(20, 5), "endSequence");
  const shown = await shownBy(stage, 1000);
  assert.deepEqual(
    shown.map((picture) => picture.split("@")[0]),
    ["20", "21", "22", "23", "24"],
  );

  // With no key frame first the time goes on at once, and the pictures with the next one.
  await stage.step(1000);
  const { time } = stage.stream;
  const later = Array.from({ length: 8 }, (_, i) => h264Tag(i * 100, [30 + i], { key: i === 4 }));
  give(stage, "resetBegin", flv(later.map(({ tag }) => tag)), "endSequence");
  const start = Math.round(time * 1000);
  await stage.step(200);
  assert.ok(Math.abs(stage.stream.time * 1000 - start - 170) <= 30, `${stage.stream.time}`);
  const next = (await shownBy(stage, 1500)).map((picture) => {
    const [number, at] = picture.split("@").map(Number);
    return `${number}@${at - start}`;
  });
  assert.deepEqual(next, ["34@400", "35@460", "36@560", "37@660"]);
});

/** A stream of bytes with a device that plays it. */
function heard(codecs: LateCodecs | null = null) {
  const device = new Device();
  const stage = new Stage({ audio: device.audio, codecs: codecs?.codecs ?? null, live: true });
  stage.onTime = (ms) => device.pass(ms);
  stage.stream.play(null);
  return { stage, device };
}

/** A second of PCM whose samples are `level`, with a picture `n` every 100 ms. */
function loud(level: number, n: number): Uint8Array {
  return flv(
    Array.from({ length: 10 }, (_, i) => [
      videoTag(i * 100, numbered(n + i)),
      loudTag(level, i),
    ]).flat(),
  );
}

/** The `i`th 100 ms of it, without the picture. */
function loudTag(level: number, i: number): Uint8Array {
  const body = new Uint8Array(1 + 8820).fill(level);
  // 44.1 kHz, 16 bits, one channel.
  body[0] = 0x3e;
  return flvTag(8, body, { time: i * 100 });
}

test("the parts' sound is one run to the device, also where one comes after the end was told", async () => {
  const { stage, device } = heard();
  give(stage, loud(1, 0), "resetBegin", loud(2, 10), "endSequence");
  await stage.live(500);
  assert.equal(stage.take(), "full flush Video.DimensionChange");
  give(stage, "resetBegin", loud(3, 20), "endSequence");
  await stage.live(3000);
  assert.match(stage.take(), /flush empty$/);
  assert.equal(device.streams.length, 1);
  assert.equal(lengthOf(device.last), 3000);
  const { samples } = device.last;
  assert.deepEqual(
    [500, 1500, 2500].map((ms) => Math.round(samples[0][Math.round(ms * 44.1)] * 32768)),
    [0x0101, 0x0202, 0x0303],
  );

  // After the last of it was heard another run begins.
  give(stage, "resetBegin", loud(4, 30));
  await stage.live(1500);
  assert.deepEqual([device.streams.length, lengthOf(device.last)], [2, 1000]);
  assert.equal(stage.take(), "full empty");
});

test("the last frame of a part's MP3 is heard, and the next part's may be of another rate", async () => {
  const bytes = new Uint8Array(
    readFileSync(new URL("../../../format/flv/sorenson-mp3.flv", import.meta.url)),
  );
  const sounds = new FlvReader().feed(bytes).filter((packet) => packet.type === "sound");
  const mp3 = mp3Frames(Buffer.concat(sounds.map(({ data }) => data)));
  const one = ((mp3?.whole.length ?? 0) / 2) * ((mp3?.samplesPerFrame ?? 0) / (mp3?.rate ?? 1));
  const { stage, device } = heard();
  give(stage, bytes, "resetBegin", bytes, "resetBegin", loud(1, 0), "resetBegin", bytes);
  give(stage, "endSequence");
  await stage.live(20_000);
  const given = device.streams.reduce((sum, played) => sum + lengthOf(played), 0);
  assert.ok(Math.abs(given - (3 * one * 1000 + 1000)) < 2, `${given}`);
});

test("AAC goes on from part to part, and after an end", async () => {
  const kit = new LateCodecs();
  const { stage, device } = heard(kit);
  const part = flv([
    aacTag(0, [0x12, 0x08], 0).tag,
    ...Array.from({ length: 40 }, (_, n) => aacTag(Math.round((n * 1024) / 44.1), [10 + n]).tag),
  ]);
  give(stage, part, "resetBegin", part, "endSequence");
  await stage.live(600);
  give(stage, "resetBegin", part, "endSequence");
  await stage.live(5000);
  assert.equal(device.streams.length, 1);
  assert.equal(Math.round(device.last.samples[0].length / 1024), 120);
  assert.deepEqual(stage.warnings, []);
  assert.equal(kit.open, 0);
});

test("after the mixer's stop it is silent, and ends all the same", async () => {
  const { stage, device } = heard();
  give(stage, loud(1, 0));
  await stage.live(300);
  stopTimelineSounds(stage.sounds);
  give(stage, "resetBegin", loud(2, 10), "endSequence");
  await stage.live(3000);
  assert.deepEqual([device.streams.length, device.last.stopped], [1, true]);
  assert.match(stage.take(), /^full Video.DimensionChange flush empty$/);
  assert.equal(stage.picture, 19);
});

/** How many MB more the buffers take after `seconds` more of a stream fed a second at a time, as it plays. */
async function grown(stage: Stage, seconds: number, part: (n: number) => Uint8Array) {
  const held = () => {
    collect();
    // The first leaves its buffers to another thread, which may still be freeing them: a second waits.
    collect();
    return process.memoryUsage().arrayBuffers / 1e6;
  };
  await stage.step(500, 100);
  const before = held();
  for (let n = 0; n < seconds; n++) {
    give(stage, "resetBegin", part(n));
    await stage.step(1000, 100);
  }

  return held() - before;
}

test("what was played is let go of, however long a script goes on", async () => {
  const padded = (data: Uint8Array, size: number) => {
    const bytes = new Uint8Array(size);
    bytes.set(data);
    return bytes;
  };
  const own = new Stage();
  own.stream.play(null);
  // 400 kB a second: 40 MB in all.
  const grew = await grown(own, 100, (n) =>
    flv([
      ...Array.from({ length: 10 }, (_, i) =>
        videoTag(i * 100, padded(numbered((n * 10 + i) % 100), 40_000)),
      ),
      videoTag(1000, numbered(0)),
    ]),
  );
  assert.ok(grew < 5, `${grew} MB`);
  assert.ok(own.stream.decodedFrames > 950, `${own.stream.decodedFrames}`);

  // H.264 is kept from its last key frame on, but no more than some thousands of packets.
  const kit = new LateCodecs();
  const late = new Stage({ codecs: kit.codecs });
  late.stream.play(null);
  const packet = (time: number, key: boolean) => {
    const data = new Uint8Array(8000);
    data[data.length - 1] = 1;
    return h264Tag(time, [...data], { key, length: [0x1f, 0x40] }).tag;
  };
  const setup = [...setupOf()];
  // A unit's length in two bytes.
  setup[4] = 0xfd;
  give(late, flv([h264Tag(0, setup, { kind: 0 }).tag, packet(0, true)]));
  const kept = await grown(late, 150, () =>
    flv(Array.from({ length: 51 }, (_, i) => packet(i * 20, false))),
  );
  assert.ok(kept < 40, `${kept} MB`);
  assert.ok(late.stream.decodedFrames > 1200, `${late.stream.decodedFrames}`);
  assert.equal(kit.open, 1);

  // Its decoder failing now, there is none until the next key frame.
  kit.fails = [1];
  const more = (key: boolean) =>
    flv(Array.from({ length: 51 }, (_, i) => packet(i * 20, key && i === 0)));
  give(late, "resetBegin", more(false));
  const before = late.stream.decodedFrames;
  await late.step(1500, 100);
  assert.deepEqual(kit.fails, []);
  // But for one that was decoded before.
  assert.ok(late.stream.decodedFrames <= before + 1);
  give(late, "resetBegin", more(true));
  await late.step(1000, 100);
  assert.ok(late.stream.decodedFrames > before + 5);

  // Of one whose H.264 was given up, the sound alone goes on.
  const given = new Stage({ codecs: new LateCodecs({ damaged: [1] }).codecs });
  given.stream.play(null);
  give(given, flv([h264Tag(0, setup, { kind: 0 }).tag]));
  give(given, flvTags(Array.from({ length: 50 }, (_, i) => packet(i * 20, true))).subarray(4));
  await given.step(1500);
  assert.equal(given.warnings.length, 1);
  // 176 kB a second.
  const left = await grown(given, 100, () =>
    flv(
      Array.from({ length: 5 }, (_, i) =>
        flvTag(8, [0x3f, ...new Uint8Array(35_280)], { time: i * 200 }),
      ),
    ),
  );
  assert.ok(left < 5, `${left} MB`);
});
