import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { flv } from "../../../../flv-writer.ts";
import { avc1, mp4 } from "../../../../mp4-writer.ts";
import {
  numbered,
  numberOf,
  SOUND_MS,
  scriptTag,
  soundTag,
  videoTag,
} from "../../../../stream-media.ts";
import { fill, h264Tag, LateCodecs, setupOf } from "./late-codecs.ts";
import { Stage, settled } from "./stage.ts";

type Tag = { time: number; tag: Uint8Array };

const FRAME = 100;

/** `count` frames of H.264, their numbers their order on the screen; `b` of them shown before one decoded ahead of them. */
function pictures(count: number, { key = 10, b = 0, from = 0 } = {}): Tag[] {
  const tags: Tag[] = [];
  for (let group = 0; group < count; group += key) {
    const end = Math.min(count, group + key);
    const order = [group];
    for (let n = group + 1; n < end; n += b + 1) {
      const ahead = Math.min(n + b, end - 1);
      order.push(ahead);
      for (let i = n; i < ahead; i++) {
        order.push(i);
      }
    }

    order.forEach((n, i) => {
      const time = from + (group + i) * FRAME;
      const delay = from + (n + (b > 0 ? 1 : 0)) * FRAME - time;
      tags.push(h264Tag(time, [n], { key: i === 0, delay }));
    });
  }

  return tags;
}

const setup = (time = 0, ...size: number[]): Tag => h264Tag(time, setupOf(...size), { kind: 0 });
const meta: Tag = { time: 0, tag: scriptTag(0, "onMetaData", {}) };
const sound = (length: number): Tag[] =>
  Array.from({ length: Math.ceil(length / SOUND_MS) }, (_, n) => ({
    time: n * SOUND_MS,
    tag: soundTag(n * SOUND_MS),
  }));

/** The tags in the order a file has them: by time, those given first first. */
const file = (...tags: Tag[]): Uint8Array =>
  flv([...tags].sort((a, b) => a.time - b.time).map(({ tag }) => tag));

/** Numbers from 0 to 1, the same each time for a `seed`. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) / 0x800000;
  };
}

/** The pictures shown as `ms` go by, each with the stream's time it came at. */
async function shownBy(stage: Stage, ms: number, how: "step" | "live" = "step", every = 20) {
  const shown: string[] = [];
  let last = stage.picture;
  for (const end = stage.now + ms; stage.now < end; ) {
    await stage[how](every, every);
    if (stage.picture !== last) {
      last = stage.picture;
      shown.push(`${last}@${Math.round(stage.stream.time * 1000)}`);
    }
  }

  return shown.join(" ");
}

/** All that a player stepped by hand has of a file, look for look; `early`: how long the decoder has before the first. */
async function stepped(bytes: Uint8Array, kit: LateCodecs, early: number): Promise<string> {
  const stage = new Stage({ codecs: kit.codecs });
  await stage.play(bytes);
  await settled(early);
  const looks = [];
  for (let look = 0; look < 40; look++) {
    if (look === 12 || look === 24) {
      stage.stream.seek(look === 12 ? 0.5 : 0);
      await settled(early);
    }

    await stage.step(40, 40);
    looks.push(`${stage.take()} ${stage.picture}@${stage.stream.time}`);
  }

  return looks.join(" | ");
}

/** A canvas as frames are drawn into one: it has the number of what was drawn last. */
class Canvas {
  static made = 0;
  number = -1;
  width: number;
  height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    Canvas.made++;
  }

  getContext() {
    return {
      canvas: this,
      drawImage: (from: { number: number; isClosed?: boolean }) => {
        assert.ok(!from.isClosed, "a frame is drawn before it is closed");
        this.number = from.number;
      },
      getImageData: (_x: number, _y: number, width: number, height: number) => {
        const data = new Uint8ClampedArray(width * height * 4);
        fill(data, this.number);
        return { data };
      },
    };
  }
}

const page = globalThis as { OffscreenCanvas?: unknown };
afterEach(() => {
  page.OffscreenCanvas = undefined;
});

test("H.264 is told as any other codec, and its last pictures come though the decoder keeps them back", async () => {
  const kit = new LateCodecs({ held: 4 });
  const own = new Stage();
  const stage = new Stage({ codecs: kit.codecs });
  await own.play(
    file(
      meta,
      ...Array.from({ length: 20 }, (_, n) => {
        const key = n % 10 === 0;
        return { time: n * FRAME, tag: videoTag(n * FRAME, numbered(n, { key }), { key }) };
      }),
    ),
  );
  await stage.play(file(meta, setup(), ...pictures(20)));
  const shown = await shownBy(own, 2500);
  assert.equal(await shownBy(stage, 2500), shown);
  assert.match(shown, /^0@0 1@60 .* 19@1860$/);
  assert.equal(stage.take(), own.take());
  assert.deepEqual([stage.stream.videoCodec, stage.stream.decodedFrames], [7, 20]);
  assert.deepEqual(kit.configured, ["avc1.42c01e"]);
  assert.deepEqual(stage.warnings, []);
});

test("a picture is due when it is shown, the end when the last one is decoded", async () => {
  for (const held of [2, 5]) {
    const kit = new LateCodecs({ held });
    const stage = new Stage({ codecs: kit.codecs });
    await stage.play(file(setup(), ...pictures(10, { b: 2 })));
    // The first is there at once, ahead of its time; the last would be shown at 1000, and the end is at 900.
    assert.equal(
      await shownBy(stage, 1500),
      "0@0 1@160 2@260 3@360 4@460 5@560 6@660 7@760 8@860",
      `${held} held back`,
    );
    assert.match(stage.take(), /stop complete full empty$/);
    assert.equal(stage.stream.time, 0.9);
    assert.equal(stage.stream.decodedFrames, 9);
  }
});

test("playing and a seek's end wait for the first picture, and nothing else does", async () => {
  const kit = new LateCodecs();
  const stage = new Stage({ codecs: kit.codecs, live: true });
  const seen: string[] = [];
  stage.on = (event) => seen.push(`${event} ${stage.picture}`);
  kit.stuck = true;
  await stage.play(file(meta, setup(), ...pictures(30)));
  await stage.live(500);
  assert.deepEqual(seen.splice(0), ["start -1"]);
  assert.equal(stage.stream.time, 0);
  kit.stuck = false;
  await stage.live(100);
  assert.deepEqual(seen.splice(0), ["full -1", "onMetaData -1", "Video.DimensionChange 0"]);
  await stage.live(300);
  assert.equal(stage.picture, 4);

  kit.stuck = true;
  stage.stream.seek(1.5);
  await stage.live(500);
  assert.deepEqual(seen.splice(0), ["SeekStart.Notify 4", "Seek.Notify 4"]);
  kit.stuck = false;
  await stage.live(60);
  assert.deepEqual(seen.splice(0), ["Seek.Complete 20", "full 20"]);
  assert.ok(stage.stream.time >= 2);

  // So while paused, whose picture is the key frame's.
  stage.stream.pause();
  stage.stream.seek(0.9);
  seen.length = 0;
  await stage.live(500);
  assert.deepEqual(seen.splice(0), ["Seek.Notify 20", "Seek.Complete 10", "full 10", "flush 10"]);
  assert.equal(stage.awake, false);
});

test("a decoder has few of its frames out, however seldom anyone looks", async () => {
  page.OffscreenCanvas = Canvas;
  const frame = 1000 / 60;
  const tags = Array.from({ length: 300 }, (_, n) =>
    h264Tag(Math.round(n * frame), [n % 100], { key: n === 0 }),
  );
  for (const held of [0, 1, 2]) {
    for (const every of [16, 250, 1000, 2000]) {
      const kit = new LateCodecs({ held });
      const stage = new Stage({ codecs: kit.codecs, live: true });
      await stage.play(file(setup(), ...tags));
      await stage.live(4000, every, every === 16 ? 20 : 600);
      if (every === 16) {
        const { picture } = stage.stream.source;
        assert.ok(picture && "image" in picture);
        const { number } = picture.image as unknown as Canvas;
        const due = Math.round((stage.stream.time * 1000) / frame) % 100;
        assert.ok(Math.abs(number - due) <= 1, `${number} is shown for ${due}`);
      }

      await stage.live(12_000, every, every === 16 ? 20 : 600);
      // The one shown, and three.
      assert.ok(kit.most <= 4, `${kit.most} open, ${held} held, looks ${every} apart`);
      assert.match(stage.take(), /stop complete full empty$/);
      assert.deepEqual([kit.open, kit.frames], [0, 0]);
    }
  }
});

test("what ends a stream ends its decoder, which then has frames in its queue", async () => {
  page.OffscreenCanvas = Canvas;
  const ends: Record<string, (stage: Stage) => unknown> = {
    close: ({ stream }) => stream.close(),
    dispose: ({ stream }) => stream.dispose(),
    "another file": (stage) => stage.play(file(meta, ...sound(500))),
    "the SWF's end": ({ streams }) => streams.end(null),
    "a seek past the end": ({ stream }) => stream.seek(99),
  };
  for (const [name, end] of Object.entries(ends)) {
    for (const how of ["live", "step"] as const) {
      const kit = new LateCodecs();
      const stage = new Stage({ codecs: kit.codecs, live: how === "live" });
      await stage.play(file(setup(), ...pictures(50)));
      await stage[how](300);
      if (how === "live") {
        kit.stuck = true;
        await stage.live(300);
      }

      await end(stage);
      kit.stuck = false;
      await stage[how](100);
      await settled(20);
      assert.deepEqual([kit.open, kit.frames], [0, 0], `${name}, ${how}`);
    }
  }
});

test("a decoder gets all of its frames back", async () => {
  const kit = new LateCodecs({ held: 1 });
  const stage = new Stage({ codecs: kit.codecs, live: true });
  await stage.play(file(setup(), ...pictures(50)));
  await stage.live(2000, 10);
  stage.stream.seek(1);
  await stage.live(200);
  assert.equal(stage.picture, 11);
  stage.stream.close();
  await stage.live(40);
  assert.deepEqual([kit.open, kit.frames, stage.picture], [0, 0, 11]);
  assert.equal(stage.awake, false);
});

test("without setup data there are no pictures, and with it late they start with the next key frame", async () => {
  const kit = new LateCodecs();
  const none = new Stage({ codecs: kit.codecs });
  await none.play(file(meta, ...pictures(20)));
  assert.equal(await shownBy(none, 3000), "");
  assert.equal(none.take(), "start full onMetaData flush stop complete full empty");
  assert.deepEqual([none.stream.decodedFrames, kit.open], [0, 0]);
  const told = [
    "swf2es: a NetStream's file is in H.264, and its pictures are not shown: its setup data is missing",
  ];
  assert.deepEqual(none.warnings, told);

  const empty = new Stage({ codecs: kit.codecs });
  await empty.play(file(h264Tag(0, [], { kind: 0 }), ...pictures(20)));
  assert.equal(await shownBy(empty, 3000), "");
  assert.deepEqual(empty.warnings, told);

  // It is shown at once, ahead of its time, as nothing else is there to be shown.
  const late = new Stage({ codecs: kit.codecs });
  await late.play(file(setup(500), ...pictures(20)));
  assert.match(await shownBy(late, 1500), /^10@1?\d\d 11@1060 12@1160/);
  assert.deepEqual(late.warnings, []);
});

test("the same setup data again changes nothing, another the pictures from the next key frame on", async () => {
  const kit = new LateCodecs();
  const stage = new Stage({ codecs: kit.codecs });
  await stage.play(file(setup(), setup(300), setup(1000), setup(1300, 32, 24), ...pictures(30)));
  await stage.step(1100);
  assert.equal(stage.take(), "start full Video.DimensionChange flush");
  assert.equal(kit.configured.length, 1);
  assert.match(await shownBy(stage, 1000), /^12@1160 .* 19@1860 20@1960 21@2060$/);
  assert.equal(stage.take(), "Video.DimensionChange");
  assert.deepEqual([stage.stream.source.width, stage.stream.source.height], [32, 24]);
  assert.equal(kit.configured.length, 2);

  // A seek back has the setup data of the place it goes to.
  stage.stream.seek(0);
  await stage.step(100);
  assert.equal(stage.stream.source.width, 16);
});

test("setup data that a decoder refuses midway costs the pictures up to the next, not those before it", async () => {
  const shownOf = async (kit: LateCodecs, ...tags: Tag[]) => {
    const stage = new Stage({ codecs: kit.codecs });
    await stage.play(file(setup(), setup(1000, 32, 24), ...tags));
    const shown = (await shownBy(stage, 5500)).replaceAll(/@\d+/g, "");
    assert.match(stage.take(), /flush stop complete full empty$/);
    assert.deepEqual([kit.open, kit.frames], [0, 0]);
    return { shown, stage };
  };

  for (const held of [0, 2]) {
    const kit = new LateCodecs({ held, refuses: { width: 32 } });
    const first = await shownOf(kit, ...pictures(50));
    assert.equal(first.shown, "0 1 2 3 4 5 6 7 8 9");
    assert.equal(first.stage.stream.source.width, 16);
    // Each way to decode it is tried once, and that is all.
    assert.equal(kit.configured.length, 4);
    assert.deepEqual(first.stage.warnings, [
      "swf2es: a NetStream's file is in H.264, and its pictures are not shown: refused",
    ]);

    kit.configured.length = 0;
    const second = await shownOf(kit, setup(2000), ...pictures(30));
    assert.equal(second.shown, "0 1 2 3 4 5 6 7 8 9 20 21 22 23 24 25 26 27 28 29");
    assert.equal(kit.configured.length, 5);

    // The last frame before it is at fault too, and told from it.
    const both = new LateCodecs({ held, damaged: [9], refuses: { width: 32 } });
    const third = await shownOf(both, setup(2000), ...pictures(30));
    assert.equal(third.shown, "0 1 2 3 4 5 6 7 8 20 21 22 23 24 25 26 27 28 29");
  }
});

test("a damaged frame right before other setup data costs no more than itself", async () => {
  for (const held of [0, 2]) {
    for (const how of ["step", "live"] as const) {
      const kit = new LateCodecs({ held, damaged: [9] });
      const stage = new Stage({ codecs: kit.codecs, live: how === "live" });
      await stage.play(file(setup(), setup(1000, 32, 24), ...pictures(20)));
      const shown = (await shownBy(stage, 2500, how)).replaceAll(/@\d+/g, "");
      assert.equal(shown, "0 1 2 3 4 5 6 7 8 10 11 12 13 14 15 16 17 18 19", `${held}, ${how}`);
      assert.deepEqual([stage.stream.source.width, stage.warnings], [32, []]);
    }
  }
});

test("a frame is shown before sixteen others at most that were decoded before it", async () => {
  const kit = new LateCodecs();
  const stage = new Stage({ codecs: kit.codecs, live: true });
  stage.stream.bufferTime = 5;
  kit.stuck = true;
  // Each to be shown before all others.
  const tags = Array.from({ length: 40 }, (_, n) =>
    h264Tag(n * 10, [n], { key: n === 0, delay: 1000 - n * 20 }),
  );
  await stage.play(file(setup(), ...tags));
  await stage.live(100);
  // The first is the seventeenth, at 0.16 s, and the last was read at 0.39 s.
  assert.equal(stage.stream.info.video.length, 0.23);
  stage.stream.close();
});

test("pixels that are not square are as wide as they are shown", async () => {
  const stage = new Stage({ codecs: new LateCodecs().codecs });
  await stage.play(file(setup(0, 16, 16, 32), ...pictures(5)));
  await stage.step(300);
  const { picture } = stage.stream.source;
  assert.ok(picture && "pixels" in picture);
  assert.deepEqual([picture.width, picture.height, picture.pixels.length], [32, 16, 32 * 16 * 4]);
  assert.ok(stage.picture > 0);
});

test("a shape of the pixels that makes giants of them does not count", async () => {
  for (const canvas of [undefined, Canvas]) {
    for (const [shown, width] of [
      [4096, 4096],
      [5000, 16],
    ]) {
      page.OffscreenCanvas = canvas;
      const kit = new LateCodecs();
      const stage = new Stage({ codecs: kit.codecs, live: true });
      await stage.play(file(setup(0, 16, 16, shown), ...pictures(20)));
      await stage.live(300);
      const { picture } = stage.stream.source;
      assert.deepEqual([picture?.width, picture?.height], [width, 16]);
      // The GPU would take the frame itself as wide as it says.
      const copy = !!picture && "image" in picture && (picture.image as object) instanceof Canvas;
      assert.equal(copy, canvas !== undefined && width !== shown);
      stage.stream.close();
      await stage.live(40);
      assert.equal(kit.frames, 0);
    }
  }
});

test("a frame that ends the decoder is the hardware's fault perhaps, else it is left out, as Flash does", async () => {
  const kit = new LateCodecs({ fails: [4] });
  const stage = new Stage({ codecs: kit.codecs });
  await stage.play(file(setup(), ...pictures(30)));
  assert.match(await shownBy(stage, 1500), /^0@0 1@60 2@160 3@260 4@360 5@460 .* 15@1460$/);
  // Until the next key frame the decoder is one that says which frame it is.
  assert.deepEqual(kit.configured, [
    "avc1.42c01e",
    "avc1.42c01e prefer-software exact",
    "avc1.42c01e prefer-software",
  ]);

  // One frame, two, a key frame, and more than are tried: then all up to the next key frame.
  for (const held of [0, 2]) {
    const broken = new LateCodecs({ held, damaged: [4, 12, 14, 20, 31, 32, 33, 34, 35, 36] });
    const again = new Stage({ codecs: broken.codecs });
    await again.play(file(setup(), ...pictures(50)));
    const all =
      "0 1 2 3 5 6 7 8 9 10 11 13 15 16 17 18 19 21 22 23 24 25 26 27 28 29 30 40 41 42 43";
    assert.equal((await shownBy(again, 4300)).replaceAll(/@\d+/g, ""), all, `${held} held`);
    assert.deepEqual([again.warnings, broken.frames], [[], 0]);

    // They are known from then on.
    broken.configured.length = 0;
    again.stream.seek(1);
    await again.step(1000);
    assert.equal(again.picture, 19);
    assert.ok(broken.configured.length <= 2, broken.configured.join(", "));
  }
});

test("a packet that is cut gets to no decoder, and only its picture is missing", async () => {
  const kit = new LateCodecs();
  const stage = new Stage({ codecs: kit.codecs });
  const tags = pictures(30);
  const broken = (n: number, data: number[], length: number[]) => {
    tags[n] = h264Tag(n * FRAME, data, { key: n % 10 === 0, length });
  };
  broken(4, [], []);
  broken(6, [6], [2]);
  broken(8, [8], [0]);
  broken(20, [20], [9]);
  await stage.play(file(setup(), ...tags));
  const all = "0 1 2 3 5 7 9 10 11 12 13 14 15 16 17 18 19 21 22 23 24 25 26 27 28 29";
  assert.equal((await shownBy(stage, 3500)).replaceAll(/@\d+/g, ""), all);
  assert.deepEqual([kit.configured.length, stage.warnings], [1, []]);

  // Setup data that is wrong about the lengths leaves none.
  const none = new Stage({ codecs: kit.codecs });
  const wrong = setupOf();
  wrong[4] = 0xff;
  await none.play(file(h264Tag(0, wrong, { kind: 0 }), ...pictures(10)));
  assert.equal(await shownBy(none, 1500), "");
  assert.match(none.take(), /stop complete full empty$/);
  assert.deepEqual(none.warnings, [
    "swf2es: a NetStream's file is in H.264, and its pictures are not shown: none of its frames can be decoded",
  ]);

  // Without the key frame it goes to a seek has nothing to show until the next.
  await stage.play(file(setup(), ...tags));
  await stage.step(100);
  stage.stream.seek(1.5);
  assert.equal(await shownBy(stage, 1500), "");
  assert.match(stage.take(), /Seek.Complete .*stop/);
  assert.deepEqual(stage.warnings, []);
});

test("what no picture comes of is not kept, however long the next key frame takes", async () => {
  for (const options of [{ damaged: [2, 3, 4, 5, 6] }, { refuses: true }]) {
    const stage = new Stage({ codecs: new LateCodecs(options).codecs, live: true });
    stage.stream.bufferTime = 1;
    await stage.play(file(setup(), ...pictures(200, { key: 200 })));
    await stage.live(15_000);
    assert.ok(stage.stream.time > 13);
    assert.deepEqual(stage.stream.info.video, { length: 0, bytes: 0 });
    stage.stream.close();
  }

  // The time does not jump to the next key frame, as it does over a hole in the file.
  const stage = new Stage({ codecs: new LateCodecs({ damaged: [2, 3, 4, 5, 6] }).codecs });
  await stage.play(file(setup(), ...pictures(200, { key: 100 })));
  await stage.step(6000);
  assert.ok(Math.abs(stage.stream.time - 6) < 0.1, `${stage.stream.time}`);
  assert.deepEqual([stage.picture, stage.stream.info.droppedFrames], [1, 0]);
  // Nor does the next key frame's picture come before its time.
  assert.match(await shownBy(stage, 4500), /^100@99\d\d 101@100\d\d 102@/);
  // All those left out, and no other.
  assert.equal(stage.stream.info.droppedFrames, 98);
});

test("where no decoder does without the hardware, one with it finds the frame at fault", async () => {
  const kit = new LateCodecs({ damaged: [4, 12], refuses: "software" });
  const stage = new Stage({ codecs: kit.codecs });
  await stage.play(file(setup(), ...pictures(20)));
  const all = "0 1 2 3 5 6 7 8 9 10 11 13 14 15 16 17 18 19";
  assert.equal((await shownBy(stage, 2500)).replaceAll(/@\d+/g, ""), all);
  assert.deepEqual(stage.warnings, []);
  assert.equal(kit.configured.filter((how) => how.includes("software")).length, 1);
});

test("a decoder that the browser takes back is made again as it was", async () => {
  const kit = new LateCodecs();
  const stage = new Stage({ codecs: kit.codecs, live: true });
  await stage.play(file(setup(), ...pictures(50)));
  await stage.live(520);
  kit.takeBack();
  await stage.live(300);
  assert.deepEqual([stage.picture, kit.open], [8, 1]);
  assert.deepEqual(kit.configured, ["avc1.42c01e", "avc1.42c01e"]);
});

test("a frame that a decoder gives nothing for is passed over", async () => {
  for (const held of [0, 2]) {
    const kit = new LateCodecs({ held, skips: [4, 5, 9] });
    const stage = new Stage({ codecs: kit.codecs });
    await stage.play(file(setup(), ...pictures(10)));
    assert.equal((await shownBy(stage, 1500)).replaceAll(/@\d+/g, ""), "0 1 2 3 6 7 8", `${held}`);
    assert.match(stage.take(), /flush stop complete full empty$/);
    assert.deepEqual([kit.open, kit.frames, stage.warnings], [0, 0, []]);
  }
});

test("a decoder that refuses the stream is asked twice more, and then all goes on without pictures", async () => {
  const hardware = new LateCodecs({ refuses: "hardware" });
  const first = new Stage({ codecs: hardware.codecs });
  await first.play(file(setup(), ...pictures(10)));
  await first.step(300);
  assert.deepEqual([first.picture, first.warnings], [3, []]);

  for (const [count, refuses] of [
    [10, true],
    [50, true],
    [50, "at once"],
  ] as const) {
    const none = new LateCodecs({ refuses });
    const stage = new Stage({ codecs: none.codecs });
    await stage.play(file(meta, setup(), ...pictures(count), ...sound(count * FRAME)));
    await stage.step(count * FRAME + 500);
    assert.equal(stage.take(), "start full onMetaData flush stop complete empty", `${count}`);
    assert.deepEqual(stage.warnings, [
      "swf2es: a NetStream's file is in H.264, and its pictures are not shown: refused" +
        (refuses === "at once" ? " at once" : ""),
    ]);
    assert.deepEqual([stage.stream.videoCodec, none.open], [7, 0]);
  }
});

test("once no decoder works nothing is kept for it", async () => {
  const stage = new Stage({ codecs: new LateCodecs({ refuses: true }).codecs, live: true });
  stage.stream.bufferTime = 5;
  await stage.play(file(setup(), ...pictures(100)));
  await stage.live(2000);
  assert.ok(stage.stream.time > 1.5);
  assert.deepEqual(stage.stream.info.video, { length: 0, bytes: 0 });
  stage.stream.seek(1);
  await stage.live(1000);
  assert.deepEqual(stage.stream.info.video, { length: 0, bytes: 0 });
  assert.match(stage.take(), /Seek.Complete/);
});

test("frames whose pixels cannot be read are as good as none", async () => {
  const kit = new LateCodecs({ unreadable: true });
  const stage = new Stage({ codecs: kit.codecs });
  await stage.play(file(meta, setup(), ...pictures(20), ...sound(2000)));
  await stage.step(2500);
  assert.equal(stage.take(), "start full onMetaData flush stop complete empty");
  assert.deepEqual(stage.warnings, [
    "swf2es: a NetStream's file is in H.264, and its pictures are not shown: unreadable",
  ]);
  await settled(10);
  assert.deepEqual([stage.picture, kit.open, kit.frames], [-1, 0, 0]);
});

test("what is read and not yet shown counts as buffered, not what is decoded ahead of that", async () => {
  const stage = new Stage({ codecs: new LateCodecs().codecs });
  stage.stream.bufferTime = 1;
  await stage.play(file(setup(), ...pictures(60)));
  // One look more than the other takes: the first picture is waited for.
  await stage.step(1520);
  const { info } = stage.stream;
  const other = new Stage();
  other.stream.bufferTime = 1;
  await other.play(
    file(
      ...Array.from({ length: 60 }, (_, n) => ({
        time: n * FRAME,
        tag: videoTag(n * FRAME, numbered(n), { key: n % 10 === 0 }),
      })),
    ),
  );
  other.pass(1500);
  assert.equal(stage.stream.time, other.stream.time);
  assert.ok(info.video.length > 0.8, `${info.video.length}`);
  assert.equal(info.video.length, other.stream.info.video.length);
});

test("without a decoder a file in H.264 plays on without its pictures", async () => {
  for (const codecs of [null, {}]) {
    const stage = new Stage({ codecs });
    await stage.play(file(meta, setup(), ...pictures(10), ...sound(1000)));
    await stage.step(1500);
    assert.equal(stage.take(), "start full onMetaData flush stop complete empty");
    assert.equal(stage.warnings.length, 1);
    assert.match(stage.warnings[0], /H\.264.*its pictures are not shown.*WebCodecs/);
  }
});

test("a frame that only says it is a key frame is passed over", async () => {
  const kit = new LateCodecs();
  const stage = new Stage({ codecs: kit.codecs });
  const tags = pictures(20);
  tags[0] = h264Tag(0, [255]);
  await stage.play(file(setup(), ...tags));
  assert.match(await shownBy(stage, 1500), /^10@1?\d\d 11@1060/);
  assert.equal(kit.configured.length, 1);
});

test("a decoder that cannot keep up shows what it has, and goes on from a key frame it is behind", async () => {
  const kit = new LateCodecs();
  const stage = new Stage({ codecs: kit.codecs, live: true });
  await stage.play(file(setup(), ...pictures(60)));
  await stage.live(300);
  kit.decoded.length = 0;
  // A page that stood still for more than a second.
  stage.pass(1250, 1250);
  await stage.live(200, 10);
  assert.equal(stage.picture, 17);
  assert.deepEqual(kit.decoded.slice(0, 3), [10, 11, 12]);
  assert.ok(kit.frames <= 4);
});

test("a file that is cut or comes slowly shows what a decoder can give of it", async () => {
  const kit = new LateCodecs({ held: 3 });
  const stage = new Stage({ codecs: kit.codecs, live: true });
  stage.stream.play("http://example.test/slow.flv");
  const [answer] = stage.answers;
  const bytes = file(setup(), ...pictures(10));
  const tag = 11 + 6 + 4;
  answer.open(bytes.length);
  // The first three frames: none is given before the fourth.
  answer.data(bytes.subarray(0, bytes.length - 7 * tag));
  await stage.live(500);
  assert.deepEqual([stage.take(), stage.picture], ["start", -1]);
  answer.data(bytes.subarray(bytes.length - 7 * tag, bytes.length - 6 * tag));
  await stage.live(100);
  assert.deepEqual([stage.take(), stage.picture], ["full Video.DimensionChange", 0]);
  answer.data(bytes.subarray(bytes.length - 6 * tag, bytes.length - 6));
  await answer.end();
  await stage.live(1500);
  assert.equal(stage.picture, 8, "the last whole one, though Flash waits for the rest");
});

test("a decoder gets what comes after it ran out of frames, though nobody has looked yet", async () => {
  const tags = [setup(), meta, ...pictures(12, { key: 6 })];
  const bytes = file(...tags);
  // Where each tag ends.
  let at = flv([]).length;
  const ends = [...tags]
    .sort((a, b) => a.time - b.time)
    .map(({ tag }) => {
      at += tag.length + 4;
      return at;
    });
  assert.equal(at, bytes.length);
  // One that gives each frame at once, one that keeps some, and one that keeps more than there are.
  for (const held of [0, 3, 20]) {
    for (const end of ends.slice(0, 8)) {
      const kit = new LateCodecs({ held });
      const stage = new Stage({ codecs: kit.codecs, live: true });
      stage.stream.play("http://example.test/a.flv");
      const [answer] = stage.answers;
      answer.open(bytes.length);
      answer.data(bytes.slice(0, end));
      await settled(20);
      answer.data(bytes.slice(end));
      await settled(20);
      await answer.end();
      await settled(20);
      await stage.live(2000);
      assert.equal(
        stage.take(),
        "start full onMetaData Video.DimensionChange flush stop complete full empty",
        `${end} bytes first, ${held} kept`,
      );
      assert.deepEqual([stage.picture, stage.stream.time], [11, 1.1]);
      assert.deepEqual([kit.open, kit.frames], [0, 0]);
    }
  }
});

test("a file plays to its end however its pieces come between the looks", async () => {
  const frames = (count: number, key: number) => pictures(count, { key }).map(({ tag }) => tag);
  for (let seed = 1; seed <= 300; seed++) {
    const random = seeded(seed);
    const below = (n: number) => Math.floor(random() * n);
    const count = 1 + below(12);
    const tags = frames(count, 1 + below(8));
    const bytes =
      seed % 2 === 0
        ? flv([setup().tag, meta.tag, ...tags])
        : mp4([
            {
              scale: 1000,
              entries: [avc1(setupOf())],
              samples: tags.map((tag) => ({
                data: tag.slice(16, 18),
                length: FRAME,
                key: tag[11] === 0x17,
              })),
            },
          ]);
    const held = [0, 1, 3, 20][below(4)];
    const kit = new LateCodecs({ held });
    const stage = new Stage({ codecs: kit.codecs, live: true });
    stage.stream.play("http://example.test/file");
    const [answer] = stage.answers;
    answer.open(bytes.length);
    const waits = async () => {
      switch (below(4)) {
        case 0:
          stage.pass(20);
          break;
        case 1:
          await stage.live(20 * (1 + below(6)));
          break;
        case 2:
          await settled(1 + below(20));
          break;
      }
    };
    for (let at = 0; at < bytes.length; ) {
      const end = below(3) === 0 ? bytes.length : at + 1 + below(bytes.length - at);
      answer.data(bytes.slice(at, end));
      at = end;
      await waits();
    }

    await answer.end();
    await waits();
    await stage.live(count * FRAME + 1000);
    assert.match(stage.take(), /^start .*stop complete/, `seed ${seed}`);
    assert.deepEqual([stage.picture, stage.awake], [count - 1, false], `seed ${seed}`);
    assert.deepEqual([kit.open, kit.frames], [0, 0], `seed ${seed}`);
  }
});

test("a file cut before its buffer is full never says it is, not to a seek before its first picture", async () => {
  const stage = new Stage({ codecs: new LateCodecs().codecs, live: true });
  stage.stream.bufferTime = 5;
  await stage.play(file(setup(), meta, ...pictures(10)).slice(0, -5));
  assert.equal(stage.pass(20).take(), "start");
  stage.stream.seek(99);
  await stage.live(200);
  assert.equal(stage.take(), "SeekStart.Notify onMetaData Seek.InvalidTime stop flush");
});

test("how long a decoder takes changes nothing for a player stepped by hand", async () => {
  for (const [name, options] of [
    ["gives pictures", {}],
    ["fails once", { fails: [1] }],
    ["fails at every frame", { damaged: Array.from({ length: 12 }, (_, n) => n) }],
    ["is refused", { refuses: true }],
  ] as const) {
    for (const count of [1, 2, 12]) {
      const bytes = file(setup(), meta, ...pictures(count, { key: 5 }));
      const runs = new Set<string>();
      for (const turns of [1, 3, 30]) {
        for (const held of [0, 2, 20]) {
          for (const early of [0, 400]) {
            const kit = new LateCodecs({
              ...options,
              fails: [...("fails" in options ? options.fails : [])],
              turns,
              held,
            });
            runs.add(await stepped(bytes, kit, early));
          }
        }
      }

      assert.equal(
        runs.size,
        1,
        `${count} pictures, a decoder that ${name}:\n${[...runs].join("\n")}`,
      );
    }
  }
});

test("a decoder that answers before the first look leaves a player stepped by hand asleep no more than a late one", async () => {
  const film = file(setup(), ...pictures(12));
  for (const [name, start, told] of [
    [
      "bytes",
      async (stage: Stage) => {
        stage.stream.play(null);
        stage.stream.append(film);
      },
      "full Video.DimensionChange empty",
    ],
    [
      "a file cut short",
      (stage: Stage) => stage.play(film.subarray(0, -8)),
      "start full Video.DimensionChange empty",
    ],
  ] as const) {
    for (const turns of [0, 400]) {
      const stage = new Stage({ codecs: new LateCodecs().codecs });
      await start(stage);
      await settled(turns);
      // As a player does, which asks no more of a stream at rest.
      await stage.step(3000, 40);
      assert.equal(stage.take(), told, `${name}, the decoder ${turns ? "first" : "later"}`);
      await settled(30);
      await stage.step(40);
      assert.ok(!stage.awake, name);
    }
  }
});

test("a player stepped by hand shows the same each time, however late its decoder is", async () => {
  const runs = [];
  for (const held of [1, 2, 7]) {
    const kit = new LateCodecs({ held });
    const stage = new Stage({ codecs: kit.codecs });
    await stage.play(file(setup(), ...pictures(60, { b: 1 })));
    const steps = [];
    // Steps of all lengths, a seek between them.
    for (const [ms, every] of [
      [200, 20],
      [900, 90],
      [900, 300],
      [40, 1],
      [2000, 500],
    ]) {
      steps.push(await shownBy(stage, ms, "step", every));
      stage.stream.seek(ms === 900 ? 1.2 : 3);
    }

    runs.push(steps.join(" | "));
  }

  assert.equal(runs[1], runs[0]);
  assert.equal(runs[2], runs[0]);
});

test("in a page the picture shown is the decoder's own until the stream stands still, then a copy", async () => {
  page.OffscreenCanvas = Canvas;
  const kit = new LateCodecs();
  const stage = new Stage({ codecs: kit.codecs, live: true });
  const { source } = stage.stream;
  const imageNow = () => {
    const { picture } = source;
    assert.ok(picture && "image" in picture && picture.opaque);
    return picture.image as unknown as { number: number; isClosed?: boolean };
  };
  const bitmapNow = () => {
    const pixel = source.bitmap()?.pixels[0] ?? 0;
    return numberOf(Uint8Array.of((pixel >> 16) & 255));
  };
  await stage.play(file(setup(), ...pictures(50)));
  await stage.live(420);
  Canvas.made = 0;
  await stage.live(100);
  const lent = imageNow();
  assert.deepEqual([lent.number, lent.isClosed, Canvas.made], [5, false, 0]);
  // A script's draw reads it by one canvas, however many pictures it reads.
  assert.equal(bitmapNow(), 5);
  await stage.live(100);
  assert.deepEqual([bitmapNow(), Canvas.made, lent.isClosed], [6, 1, true]);

  // What a Video keeps of it is a copy, and that can be kept again.
  const kept = source.snapshot()?.snapshot()?.picture;
  assert.ok(kept && "image" in kept);
  assert.equal((kept.image as unknown as Canvas).number, 6);

  const { version } = source;
  await settled(10);
  const waiting = kit.frames;
  stage.stream.pause();
  await stage.live(40);
  assert.ok(imageNow() instanceof Canvas);
  assert.deepEqual([imageNow().number, kit.frames], [6, waiting - 1]);
  assert.equal(
    source.version,
    version,
    "it is the same picture, which a cleared Video shows no more",
  );
  assert.equal(bitmapNow(), 6);
  stage.stream.resume();
  await stage.live(100);
  assert.ok(!(imageNow() instanceof Canvas));

  // So at the end, as it closes, and as its player ends it; gone, there is none.
  for (const end of [
    () => stage.stream.seek(4.9),
    () => stage.stream.close(),
    () => stage.streams.end(null),
  ]) {
    await stage.play(file(setup(), ...pictures(50)));
    await stage.live(300);
    end();
    await stage.live(500);
    assert.ok(imageNow() instanceof Canvas);
    assert.deepEqual([kit.open, kit.frames], [0, 0]);
  }

  await stage.play(file(setup(), ...pictures(50)));
  await stage.live(300);
  stage.stream.dispose();
  assert.deepEqual([source.picture, kit.frames], [null, 0]);
});

test("a picture that cannot be copied is given back all the same", async () => {
  const kit = new LateCodecs();
  page.OffscreenCanvas = class {
    getContext() {
      return null;
    }
  };
  const stage = new Stage({ codecs: kit.codecs, live: true });
  await stage.play(file(setup(), ...pictures(20)));
  await stage.live(300);
  await settled(10);
  const { frames } = kit;
  stage.stream.pause();
  assert.throws(() => stage.pass(20), /2D canvas/);
  assert.equal(kit.frames, frames - 1);
});
