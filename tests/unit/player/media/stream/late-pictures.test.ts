import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { flv } from "../../../../flv-writer.ts";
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
  assert.equal(stage.picture, 3);

  kit.stuck = true;
  stage.stream.seek(1.5);
  await stage.live(500);
  assert.deepEqual(seen.splice(0), ["SeekStart.Notify 3", "Seek.Notify 3"]);
  kit.stuck = false;
  await stage.live(100);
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

test("a decoder has few of its frames out, and gets all of them back", async () => {
  const kit = new LateCodecs({ held: 1 });
  const stage = new Stage({ codecs: kit.codecs, live: true });
  await stage.play(file(setup(), ...pictures(50)));
  await stage.live(2000, 10);
  assert.ok(kit.most <= 4, `${kit.most} open`);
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

  const empty = new Stage({ codecs: kit.codecs });
  await empty.play(file(h264Tag(0, [], { kind: 0 }), ...pictures(20)));
  assert.equal(await shownBy(empty, 3000), "");

  // It is shown at once, ahead of its time, as nothing else is there to be shown.
  const late = new Stage({ codecs: kit.codecs });
  await late.play(file(setup(500), ...pictures(20)));
  assert.match(await shownBy(late, 1500), /^10@1?\d\d 11@1060 12@1160/);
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

test("pixels that are not square are as wide as they are shown", async () => {
  const stage = new Stage({ codecs: new LateCodecs().codecs });
  await stage.play(file(setup(0, 16, 16, 32), ...pictures(5)));
  await stage.step(300);
  const { picture } = stage.stream.source;
  assert.ok(picture && "pixels" in picture);
  assert.deepEqual([picture.width, picture.height, picture.pixels.length], [32, 16, 32 * 16 * 4]);
  assert.ok(stage.picture > 0);
});

test("a frame that ends the decoder is one of the hardware's perhaps, else the pictures go on at the next key frame", async () => {
  const kit = new LateCodecs({ fails: [4] });
  const stage = new Stage({ codecs: kit.codecs });
  await stage.play(file(setup(), ...pictures(30)));
  assert.match(await shownBy(stage, 1500), /^0@0 1@60 2@160 3@260 4@360 5@460 .* 15@1460$/);
  assert.deepEqual(kit.configured, ["avc1.42c01e", "avc1.42c01e prefer-software"]);

  const broken = new LateCodecs({ fails: [4, 4, 14, 14] });
  const again = new Stage({ codecs: broken.codecs });
  await again.play(file(setup(), ...pictures(40)));
  assert.equal(
    (await shownBy(again, 2300)).replaceAll(/@\d+/g, ""),
    "0 1 2 3 10 11 12 13 20 21 22 23",
  );
  assert.deepEqual(again.warnings, []);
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

test("a decoder that refuses the stream is asked once more, and then all goes on without pictures", async () => {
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
