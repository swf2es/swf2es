import assert from "node:assert/strict";
import { test } from "node:test";
import {
  avc1,
  box,
  type Layout,
  mp4,
  mp4a,
  type Sample,
  type Track,
  textSample,
  tx3g,
  uuidBox,
  XMP,
} from "../../../../mp4-writer.ts";
import { LateCodecs, setupOf } from "./late-codecs.ts";
import { type Answer, Stage, settled } from "./stage.ts";

// What Flash Player 32 does with the same kinds of MP4 files (measured with its projector), where
// that is not what it does with an FLV. The orders are its; the times are told by this stage's
// looks of 20 ms. The decoders are made up: a packet's last byte is its number.

/** `count` pictures of `frame` ms, every `key`-th a key frame. */
const pictures = (count: number, { frame = 100, key = 10, ...more } = {}): Track => ({
  scale: 1000,
  entries: [avc1(setupOf())],
  samples: Array.from(
    { length: count },
    (_, n): Sample => ({ data: Uint8Array.of(1, n), length: frame, key: n % key === 0 }),
  ),
  ...more,
});

/** AAC of `ms` at least, in pieces of 23.2 ms. */
const sound = (ms: number): Track => ({
  scale: 44100,
  entries: [mp4a([0x12, 0x08])],
  samples: Array.from({ length: Math.ceil((ms * 44.1) / 1024) }, (_, n) => ({
    data: Uint8Array.of(n % 100),
    length: 1024,
  })),
});

const stageOf = (kit: LateCodecs | null = new LateCodecs(), live = false) =>
  new Stage({ codecs: kit?.codecs ?? null, live });

/** A stage that plays a file of `tracks`, all of it at hand. */
async function playing(
  tracks: Track[],
  layout?: Layout,
  stage = stageOf(),
  file = mp4(tracks, layout),
): Promise<Stage> {
  await stage.play(file);
  return stage;
}

/** What was told as `ms` went by. */
const told = async (stage: Stage, ms: number): Promise<string> => (await stage.step(ms)).take();

/** The same of a file that still comes, which a stage's step() would wait for. */
const heard = async (stage: Stage, ms: number): Promise<string> => (await stage.live(ms)).take();

/** A stage that asked for a file, and the answer it gets. */
function asking(stage = stageOf(new LateCodecs(), true)): { stage: Stage; answer: Answer } {
  stage.stream.play("http://example.test/a.mp4");
  return { stage, answer: stage.answers[0] };
}

/** Where the last `bytes` of `file`'s frames start: these tests' pictures have two each. */
const before = (file: Uint8Array, bytes: number): number => file.length - bytes;

test("a file at hand starts, fills its buffer and tells onMetaData in one look, and ends", async () => {
  for (const index of ["first", "last"] as const) {
    const both = await playing([pictures(10), sound(1100)], { index });
    assert.equal(both.take(), "", "nothing is told inside play()");
    // The first picture is decoded between two looks.
    assert.equal(await told(both, 40), "start full onMetaData");
    assert.equal(await told(both, 1080), "flush");
    assert.equal(await told(both, 40), "stop complete empty");
    // The last sound is at 1091.2 ms: told in whole ones.
    assert.deepEqual([both.stream.time, both.picture], [1.091, 9]);
    assert.equal(both.awake, false);
  }

  const alone = await playing([sound(1000)]);
  assert.equal(await told(alone, 1040), "start full onMetaData flush stop");
  assert.equal(await told(alone, 1000), "complete empty");
});

test("pictures alone end where the last of them does", async () => {
  const stage = await playing([pictures(10)]);
  await stage.step(980);
  assert.equal(stage.take(), "start full onMetaData flush");
  assert.equal(stage.stream.time < 1, true);
  assert.equal(await told(stage, 100), "stop complete full empty");
  assert.deepEqual([stage.stream.time, stage.picture], [1, 9]);
});

test("all starts with the index, before any frame has come", async () => {
  const file = mp4([pictures(30)]);
  const { stage, answer } = asking();
  const start = before(file, 60);
  answer.open(file.length);
  answer.data(file.slice(0, start - 9));
  assert.equal(await heard(stage, 100), "");
  assert.equal(stage.stream.bytesLoaded, start - 9);
  answer.data(file.slice(start - 9, start));
  assert.equal(await heard(stage, 100), "start onMetaData");
  assert.deepEqual([stage.stream.videoCodec, stage.stream.source.width], [7, 16]);
  answer.data(file.slice(start, start + 4));
  assert.equal(await heard(stage, 40), "full");
  // Two pictures of 30: it runs dry, until more come.
  assert.equal(await heard(stage, 200), "empty");
  answer.data(file.slice(start + 4, start + 20));
  assert.equal(await heard(stage, 40), "full");
  assert.equal(stage.awake, true);
});

test("frames that come after the index, and before the first look, are decoded", async () => {
  const file = mp4([pictures(12, { key: 6 }), sound(1100)]);
  const ends = "start full onMetaData flush stop complete empty";
  const index = Buffer.from(file).lastIndexOf("mdat") + 4;
  for (const held of [0, 3, 20]) {
    // The index alone, or a few bytes of the frames with it.
    for (const more of [0, 1, 2, 9]) {
      const kit = new LateCodecs({ held });
      const { stage, answer } = asking(stageOf(kit, true));
      answer.open(file.length);
      answer.data(file.slice(0, index + more));
      await settled(20);
      answer.data(file.slice(index + more));
      await settled(20);
      await answer.end();
      assert.equal(await heard(stage, 2000), ends, `${more} bytes with the index, ${held} kept`);
      assert.deepEqual([stage.picture, kit.open, kit.frames], [11, 0, 0]);
    }
  }
});

test("an index that goes on to the file's end is known once that came, and its pictures are shown", async () => {
  const file = mp4([pictures(5)], { index: "last" });
  const at = Buffer.from(file).lastIndexOf("moov") - 4;
  file.fill(0, at, at + 4);
  const stage = await playing([], {}, stageOf(new LateCodecs(), true), file);
  assert.equal(await heard(stage, 800), "start full onMetaData flush stop complete full empty");
  assert.equal(stage.picture, 4);
});

test("an index after the frames is waited for, and all plays from there on", async () => {
  const file = mp4([pictures(5)], { index: "last" });
  const { stage, answer } = asking();
  answer.open(file.length);
  for (let at = 0; at < file.length - 1; at += 50) {
    answer.data(file.slice(at, Math.min(at + 50, file.length - 1)));
    assert.equal(await heard(stage, 20), "");
  }

  answer.data(file.slice(-1));
  assert.equal(await heard(stage, 60), "start onMetaData full flush");
  assert.equal(await heard(stage, 500), "stop complete full empty");
});

test("the end is told once the last frame was played, though bytes still come", async () => {
  const file = mp4([pictures(5)], { after: [box("free", new Uint8Array(100))] });
  const { stage, answer } = asking();
  answer.open(file.length);
  answer.data(file.slice(0, -50));
  assert.equal(await heard(stage, 60), "start onMetaData full flush");
  assert.equal(await heard(stage, 500), "stop complete full empty");
  assert.equal(stage.awake, false);
});

test("a file without an index, or without a track that plays, says so and nothing else", async () => {
  const whole = mp4([pictures(5), sound(500)]);
  const last = mp4([pictures(5)], { index: "last" });
  const why = (reason: string) => [`swf2es: http://example.test/file.flv did not load: ${reason}`];
  const told: [Uint8Array, string, string[]][] = [
    [whole.slice(0, 300), "Play.FileStructureInvalid", why("its index is missing or not whole")],
    [whole.slice(0, 8), "Play.FileStructureInvalid", why("its index is missing or not whole")],
    [last.slice(0, -1), "Play.FileStructureInvalid", why("its index is missing or not whole")],
    [
      mp4([{ ...pictures(5), entries: [box("hvc1")] }]),
      "Play.NoSupportedTrackFound",
      why("it has no H.264, AAC or MP3 that can be played"),
    ],
    [whole.slice(20, 28).reverse(), "Play.StreamNotFound", why("it is no FLV or MP4 file")],
  ];
  for (const [file, event, warnings] of told) {
    const stage = stageOf();
    await stage.play(file);
    assert.equal(stage.pass(2000).take(), event);
    assert.deepEqual(stage.warnings, warnings);
    const level = event === "Play.StreamNotFound" ? "error" : "status";
    assert.deepEqual(stage.infos, [{ code: event, level }]);
    assert.equal(stage.awake, false);
    stage.stream.seek(1);
    assert.equal(stage.pass(200).take(), "", "a seek does not revive it");
  }

  // Of less than a box's header nothing is told at all.
  const short = stageOf();
  await short.play(whole.slice(0, 7));
  assert.equal(short.pass(2000).take(), "");
});

test("a file cut in its frames ends there as a whole one, and one that stops coming waits", async () => {
  const file = mp4([pictures(20)]);
  const stage = stageOf();
  await stage.play(file.slice(0, before(file, 21)));
  assert.equal(await heard(stage, 2000), "start full onMetaData flush stop complete full empty");
  assert.deepEqual([stage.stream.time, stage.picture], [0.8, 8]);

  const none = stageOf();
  await none.play(file.slice(0, before(file, 40)));
  assert.equal(await told(none, 2000), "start flush onMetaData full stop complete full empty");

  const { stage: stopped, answer } = asking();
  answer.open(file.length);
  answer.data(file.slice(0, before(file, 20)));
  assert.equal(await heard(stopped, 2000), "start onMetaData full empty");
  await answer.fail();
  assert.equal(await heard(stopped, 2000), "");
});

test("a track that lies after another in the file is waited for", async () => {
  const file = mp4([pictures(10), sound(1000)], { order: "track" });
  const { stage, answer } = asking();
  answer.open(file.length);
  answer.data(file.slice(0, before(file, 44)));
  assert.equal(await heard(stage, 500), "start onMetaData");
  answer.data(file.slice(before(file, 44), before(file, 20)));
  assert.equal(await heard(stage, 60), "full");
  assert.equal(await heard(stage, 600), "empty");
});

test("a seek goes to the last key frame at or before its time, and is complete only at that frame", async () => {
  const stage = await playing([pictures(40), sound(4000)]);
  await stage.step(200);
  assert.equal(stage.take(), "start full onMetaData");
  const to = async (seconds: number, ms = 20) => {
    stage.stream.seek(seconds);
    await stage.step(20);
    const { time } = stage.stream;
    await stage.step(ms);
    return [stage.take(), time, stage.picture];
  };
  const begin = "SeekStart.Notify Seek.Notify";
  await to(2);
  assert.deepEqual(await to(2.9, 40), [`${begin} full`, 2, 20]);
  const complete = await to(3.05, 40);
  assert.match(
    String(complete[0]),
    /^SeekStart.Notify Seek.Notify (Seek.Complete full|full Seek.Complete)$/,
  );
  assert.deepEqual(
    stage.infos.at(-1)?.description ?? stage.infos.at(-2)?.description,
    "Seek Complete -1",
  );
  // One to before the second key frame starts the file again, with all it tells.
  assert.deepEqual(await to(0.99, 40), [`${begin} onMetaData full`, 0, 0]);
  assert.match(
    String((await to(0, 40))[0]),
    /^SeekStart.Notify Seek.Notify onMetaData .*Seek.Complete/,
  );
});

test("a seek past the end stops the stream until another, and tells 0 for the last key frame", async () => {
  const stage = await playing([pictures(20)]);
  await stage.step(200);
  stage.take();
  stage.stream.seek(2.001);
  assert.equal(await told(stage, 100), "SeekStart.Notify Seek.InvalidTime stop flush");
  assert.deepEqual(stage.infos.at(-3), {
    ...{ code: "Seek.InvalidTime", level: "error", details: "0" },
  });
  stage.stream.seek(1.5);
  assert.equal(await told(stage, 200), "SeekStart.Notify Seek.Notify full flush");
  assert.equal(stage.picture >= 10, true);

  // One while the seek before it still waits for its picture ends that one too.
  const two = await playing([pictures(20)], {}, stageOf(new LateCodecs(), true));
  await two.live(200);
  two.take();
  two.stream.seek(1);
  two.pass(20);
  two.stream.seek(99);
  assert.equal(
    two.pass(20).take(),
    "SeekStart.Notify Seek.Notify SeekStart.Notify Seek.InvalidTime stop flush",
  );
  await two.live(100);
  assert.deepEqual([two.take(), two.awake], ["", false]);

  // The very end of pictures alone is no time past it.
  stage.stream.seek(2);
  assert.equal(
    await told(stage, 100),
    "SeekStart.Notify Seek.Notify flush full stop complete full empty",
  );
  assert.equal(stage.stream.time, 2);
});

test("a seek goes to a part that has not come, and waits for it", async () => {
  const file = mp4([pictures(40), sound(4000)]);
  const { stage, answer } = asking();
  answer.open(file.length);
  const half = file.length - 120;
  answer.data(file.slice(0, half));
  await stage.live(200);
  assert.equal(stage.take(), "start onMetaData full");
  stage.stream.seek(3.02);
  assert.equal(await heard(stage, 500), "SeekStart.Notify Seek.Notify");
  assert.deepEqual([stage.stream.time, stage.stream.bufferLength], [3, 0]);
  answer.data(file.slice(half));
  assert.match(await heard(stage, 40), /^(Seek.Complete full|full Seek.Complete)$/);
  assert.equal(stage.picture, 30);

  // And one that a cut file lacks ends there.
  const cut = stageOf();
  await cut.play(file.slice(0, half));
  await cut.step(200);
  cut.take();
  cut.stream.seek(3.02);
  assert.equal(
    await told(cut, 500),
    "SeekStart.Notify Seek.Notify flush full stop complete full empty",
  );
  assert.equal(cut.stream.time, 3);
  assert.equal(cut.awake, false);
  assert.deepEqual(cut.warnings, []);

  // A decoder that had no time for the frames before is no reason to complain.
  const early = stageOf(new LateCodecs(), true);
  await early.play(file.slice(0, half));
  early.pass(20);
  early.stream.seek(3.02);
  early.pass(20);
  await early.live(500);
  assert.deepEqual([early.picture, early.warnings], [-1, []]);

  // That no frame ever came is.
  const none = asking();
  none.answer.open(file.length);
  none.answer.data(file.slice(0, Buffer.from(file).lastIndexOf("mdat") + 4));
  await none.stage.live(40);
  none.stage.stream.seek(3.02);
  await none.stage.live(40);
  await none.answer.end();
  await none.stage.live(500);
  assert.deepEqual(none.stage.warnings, [
    "swf2es: a NetStream's file is in H.264, and its pictures are not shown: its file has none of its frames",
  ]);
});

test("a seek past the end of a file that still comes changes nothing of what plays", async () => {
  const file = mp4([pictures(40)]);
  const { stage, answer } = asking();
  answer.open(file.length);
  answer.data(file.slice(0, -10));
  await stage.live(300);
  stage.take();
  const { time } = stage.stream;
  stage.stream.seek(9);
  assert.equal(await heard(stage, 100), "SeekStart.Notify Seek.InvalidTime full");
  assert.equal(stage.stream.time > time && stage.stream.time < time + 0.2, true);
});

test("a seek asked for before the index is there is forgotten", async () => {
  const file = mp4([pictures(30)], { index: "last" });
  const { stage, answer } = asking();
  stage.stream.seek(2);
  answer.open(file.length);
  answer.data(file.slice(0, 50));
  assert.equal(await heard(stage, 100), "SeekStart.Notify");
  answer.data(file.slice(50));
  assert.equal(await heard(stage, 60), "start onMetaData full");
  assert.equal(stage.picture, 0);
});

test("a seek while the first picture is decoded finds the start told, but in a handler of that", async () => {
  // Nothing of the decoder comes before the next look.
  const stage = await playing([pictures(30)], {}, stageOf(new LateCodecs(), true));
  assert.equal(stage.pass(20).take(), "start");
  stage.stream.seek(1);
  const start = "SeekStart.Notify full onMetaData Seek.Notify";
  assert.equal(await heard(stage, 60), `${start} Seek.Complete full`);
  assert.equal(stage.picture, 10);

  for (const [event, before] of [
    ["start", "start"],
    ["full", "start full"],
  ] as const) {
    const handled = stageOf(new LateCodecs(), true);
    handled.on = (told) => {
      if (told === event) {
        handled.on = () => {};
        handled.stream.seek(1);
      }
    };
    await playing([pictures(30)], {}, handled);
    assert.equal(await heard(handled, 200), `${before} SeekStart.Notify Seek.Notify full`);
  }
});

test("seek(0) as a file stops plays it again, however often", async () => {
  const stage = await playing([pictures(5), sound(500)]);
  let rounds = 0;
  stage.on = (event) => {
    if (event === "stop" && ++rounds < 4) {
      stage.stream.seek(0);
    }
  };
  await stage.step(3000);
  assert.equal(rounds, 4);
  assert.equal(stage.told.filter((event) => event === "onMetaData").length, 4);
});

test("text, XMP and what the index says reach the client at their times", async () => {
  const text: Track = {
    scale: 1000,
    entries: [tx3g()],
    samples: ["a", "b"].map((value) => ({ data: textSample(value), length: 250 })),
  };
  const xmp = uuidBox(XMP, new TextEncoder().encode("<x/>"));
  const stage = await playing([pictures(5), text], { before: [xmp] });
  await stage.step(200);
  assert.equal(stage.take(), "start full onMetaData onXMPData onTextData flush");
  assert.equal(await told(stage, 100), "onTextData 250");
  const [meta, ...others] = stage.values;
  assert.equal(typeof meta === "object" && "kind" in meta && meta.kind, "array");
  assert.deepEqual(others, [
    { kind: "array", fields: { data: "<x/>" } },
    { kind: "array", fields: { text: "a", trackid: 1 } },
    { kind: "array", fields: { text: "b", trackid: 1 } },
  ]);
});

test("a frame that ends a decoder is known again after a seek, though it is another packet then", async () => {
  const kit = new LateCodecs({ damaged: [3] });
  const stage = await playing([pictures(10)], {}, stageOf(kit));
  await stage.step(1300);
  const failed = kit.configured.length;
  assert.ok(failed > 1);
  for (let round = 0; round < 60; round++) {
    stage.stream.seek(0);
    await stage.step(500);
  }

  // No decoder fails at it any more, so there are pictures to the end, however often it is played.
  assert.equal(stage.picture > 3, true);
  assert.deepEqual(stage.warnings, []);
  assert.equal(
    kit.configured.slice(failed).every((how) => how === kit.configured[failed]),
    true,
  );
});

test("a file plays without its pictures or its sound where nothing decodes them", async () => {
  const stage = await playing([pictures(10), sound(1000)], {}, stageOf(null));
  assert.equal(stage.pass(1200).take(), "start full onMetaData flush stop complete empty");
  assert.equal(stage.picture, -1);
  assert.equal(stage.warnings.length, 1);
  assert.match(stage.warnings[0], /is in H\.264, and its pictures are not shown/);
});

test("how fast a file plays is told by what was read since the last seek, wherever that lies", async () => {
  for (const order of ["time", "track"] as const) {
    const stage = await playing([pictures(30)], { order });
    await stage.step(300);
    // Two bytes each tenth of a second, and those of the first.
    const { bytesPerSecond } = stage.stream.info;
    assert.equal(bytesPerSecond > 20 && bytesPerSecond < 22, true, `${bytesPerSecond}`);
  }
});
