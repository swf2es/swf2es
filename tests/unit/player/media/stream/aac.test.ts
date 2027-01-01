import assert from "node:assert/strict";
import { test } from "node:test";
import { LEAD } from "../../../../../packages/player/dist/media/arriving-sound.js";
import { aacFormat } from "../../../../../packages/player/dist/media/stream/aac.js";
import { flv } from "../../../../flv-writer.ts";
import { streamTags } from "../../../../stream-media.ts";
import { Device, lengthOf, type Played } from "./device.ts";
import { aacTag, LateCodecs } from "./late-codecs.ts";
import { Stage } from "./stage.ts";

/** Setup data: AAC LC at 44.1 kHz in one channel. */
const MONO = [0x12, 0x08];
/** How long a packet lasts, in ms. */
const PACKET = (1024 * 1000) / 44_100;

const format = (...bytes: number[]) => {
  const { codec, rate, channels, samples } = aacFormat(Uint8Array.from(bytes)) ?? {};
  return codec ? `${codec} ${rate} ${channels} ${samples}` : null;
};

test("AAC's setup data says its rate, its channels and how long a packet is", () => {
  assert.equal(format(...MONO), "mp4a.40.2 44100 1 1024");
  assert.equal(format(0x11, 0x90), "mp4a.40.2 48000 2 1024");
  // AAC Main, asked for as LC.
  assert.equal(format(0x0a, 0x10), "mp4a.40.2 44100 2 1024");
  // 960 samples.
  assert.equal(format(0x12, 0x0c), "mp4a.40.2 44100 1 960");
  // SBR at 22.05 kHz, heard at 44.1, and PS, which makes two channels of one.
  assert.equal(format(0x2b, 0x92, 0x08, 0x00), "mp4a.40.5 44100 2 2048");
  assert.equal(format(0xeb, 0x8a, 0x08, 0x00), "mp4a.40.29 44100 2 2048");
  // A rate of its own, 12,345 Hz; 7.1; a layout told further on.
  assert.equal(format(0x17, 0x80, 0x18, 0x1c, 0x88), "mp4a.40.2 12345 1 1024");
  assert.equal(format(0x12, 0x38), "mp4a.40.2 44100 8 1024");
  assert.equal(format(0x12, 0x00), "mp4a.40.2 44100 2 1024");

  for (const bytes of [[], [0x12], [0xff, 0xff], [0, 0], [0x17, 0x80, 0, 0, 0x08]]) {
    assert.equal(format(...bytes), null, `${bytes}`);
  }

  // A rate of its own as it can be, a little beyond, and absurd; then a layout that means nothing.
  const own = (rate: number) => {
    const bits = `00010${"1111"}${rate.toString(2).padStart(24, "0")}0001000`;
    return (bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2));
  };
  for (const rate of [7350, 96_000]) {
    assert.equal(format(...own(rate)), `mp4a.40.2 ${rate} 1 1024`);
  }

  for (const rate of [1, 7349, 96_001, 16_000_000]) {
    assert.equal(format(...own(rate)), null, `${rate} Hz`);
  }

  assert.equal(format(0x12, 0x40), null);
  assert.equal(format(0x12, 0x78), null);
});

/** A file of pictures and `count` packets of AAC, the n-th as loud as n in a hundred; `at` changes one. */
function file(
  count: number,
  {
    setup = MONO,
    at = () => undefined,
  }: { setup?: number[]; at?: (n: number) => number[] | undefined } = {},
): Uint8Array {
  const sound = Array.from({ length: count }, (_, n) =>
    aacTag(Math.round(n * PACKET), at(n) ?? [n % 100]),
  );
  const tags = [...streamTags({ video: Math.floor((count * PACKET) / 100) * 100 }), ...sound];
  return flv([aacTag(0, setup, 0), ...tags.sort((a, b) => a.time - b.time)].map(({ tag }) => tag));
}

async function playing(
  bytes: Uint8Array,
  kit: LateCodecs | null,
  set: (d: Device) => void = () => {},
) {
  const device = new Device();
  set(device);
  const stage = new Stage({ audio: device.audio, codecs: kit?.codecs ?? null, live: true });
  stage.onTime = (ms) => device.pass(ms);
  await stage.play(bytes);
  return { stage, device };
}

/** The packets `played` was given, by how loud each is, from `from` on. */
const packetsOf = ({ samples }: Played, channel = 0): number[] => {
  const packets = [];
  for (let i = 0; i + 1024 <= samples[channel].length; i += 1024) {
    packets.push(Math.round(samples[channel][i + 512] * 100));
  }

  return packets;
};

const count = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => (from + i) % 100);

test("AAC is decoded a little ahead of what is heard, and leads the time", async () => {
  const kit = new LateCodecs();
  const { stage, device } = await playing(file(300), kit);
  await stage.live(1000, 10);
  const heard = device.last.heard / 1000;
  assert.ok(heard > 0.5 && Math.abs(stage.stream.time - heard) < 0.002, `${heard}`);
  assert.equal(stage.picture, Math.round(heard * 10));
  assert.ok(kit.decoded.length * PACKET <= device.last.heard + 2600, `${kit.decoded.length}`);
  await stage.live(7000, 10);
  assert.deepEqual(packetsOf(device.last), count(0, 300));
  assert.equal(device.last.samples[0].length, 300 * 1024);
  assert.equal(device.last.finished, true);
  assert.match(stage.take(), /stop complete empty$/);
  assert.deepEqual([kit.open, kit.frames, stage.warnings], [0, 0, []]);
  assert.deepEqual(kit.configured, ["mp4a.40.2"]);
  assert.equal(stage.stream.soundCodec, 10);
});

test("with a long buffer no more is decoded than soon needed", async () => {
  const kit = new LateCodecs();
  const { stage, device } = await playing(file(900), kit);
  stage.stream.bufferTime = 10;
  await stage.live(4000, 10);
  const ahead = kit.decoded.length * PACKET - device.last.heard;
  // What the device is given, half a second, and the packet begun.
  assert.ok(ahead > LEAD + 400 && ahead < LEAD + 500 + 2 * PACKET, `${ahead}`);
});

test("a decoder that is late holds the time, and goes on where it was after a pause", async () => {
  const kit = new LateCodecs();
  const { stage, device } = await playing(file(200), kit);
  await stage.live(500, 10);
  kit.stuck = true;
  await stage.live(4000, 10);
  const { time } = stage.stream;
  assert.equal(lengthOf(device.last), device.last.heard);
  kit.stuck = false;
  await stage.live(200, 10);
  assert.ok(stage.stream.time > time);

  stage.stream.pause();
  const at = stage.stream.time * 1000;
  await stage.live(200);
  stage.stream.resume();
  await stage.live(300, 10);
  const [first] = device.last.samples[0];
  assert.equal(Math.round(first * 100), Math.floor(at / PACKET) % 100);

  stage.stream.seek(1);
  await stage.live(300, 10);
  assert.equal(packetsOf(device.last)[1], Math.ceil(1000 / PACKET) + 1);
});

test("a seek past the end ends the decoder, and one back has another", async () => {
  const kit = new LateCodecs();
  const { stage, device } = await playing(file(400), kit);
  await stage.live(300, 10);
  stage.stream.seek(99);
  await stage.live(100, 10);
  assert.match(stage.take(), /Seek.InvalidTime stop flush$/);
  assert.deepEqual([kit.open, kit.frames, stage.awake], [0, 0, false]);

  stage.stream.seek(1);
  await stage.live(300, 10);
  assert.equal(packetsOf(device.last)[1], Math.ceil(1000 / PACKET) + 1);
});

test("a paused file of sound alone ends with its SWF, and its decoder too", async () => {
  const kit = new LateCodecs();
  const { stage } = await playing(
    flv(
      [aacTag(0, MONO, 0), ...count(0, 40).map((n) => aacTag(Math.round(n * PACKET), [n]))].map(
        ({ tag }) => tag,
      ),
    ),
    kit,
  );
  await stage.live(300, 10);
  stage.stream.pause();
  await stage.live(2000, 10);
  assert.deepEqual([kit.open, stage.awake], [1, false]);
  stage.streams.end(null);
  assert.equal(kit.open, 0);
});

test("a damaged packet is silence as long, and those after it are heard", async () => {
  const kit = new LateCodecs({ fails: [20, 21, 40] });
  const { stage, device } = await playing(file(60), kit);
  await stage.live(3000, 10);
  assert.deepEqual(
    packetsOf(device.last),
    count(0, 60).map((n) => ([20, 21, 40].includes(n) ? 0 : n)),
  );
  assert.deepEqual([stage.warnings, kit.configured.length, kit.open], [[], 4, 0]);
});

test("samples come in whatever pieces a decoder gives them, at the rate it gives them at", async () => {
  for (const grain of [500, 1024, 3000]) {
    const kit = new LateCodecs();
    kit.grain = grain;
    kit.channels = 3;
    const { stage, device } = await playing(file(60), kit);
    await stage.live(3000, 10);
    // The third channel is the middle one, heard on both sides.
    const middle = Math.SQRT1_2 / 3;
    const near = (channel: number, part: number) =>
      packetsOf(device.last, channel).every((n, i) => Math.abs(n - i * part) <= 1);
    assert.equal(packetsOf(device.last).length, 60, `${grain}`);
    assert.ok(near(0, 1 + middle) && near(1, 1 / 2 + middle), `${grain}`);
  }

  // SBR that the setup data does not tell of: twice the rate it says.
  const kit = new LateCodecs();
  kit.rate = 44_100;
  kit.grain = 2048;
  const { stage, device } = await playing(file(60, { setup: [0x13, 0x88] }), kit);
  await stage.live(4000, 10);
  assert.equal(device.last.samples[0].length, 60 * 2048);
});

test("without setup data, or in a packet with nothing, there is no sound", async () => {
  const kit = new LateCodecs();
  const none = await playing(file(60, { setup: [] }), kit);
  await none.stage.live(1000, 10);
  assert.equal(none.stage.picture, 10);
  assert.equal(kit.decoded.length, 0);

  const empty = await playing(file(60, { at: (n) => (n === 10 ? [] : undefined) }), kit);
  await empty.stage.live(3000, 10);
  assert.deepEqual(packetsOf(empty.device.last), [...count(0, 10), ...count(11, 60)]);
});

test("other setup data midway has the decoder set up again", async () => {
  const kit = new LateCodecs();
  const tags = [
    { time: 0, tag: aacTag(0, MONO, 0).tag },
    ...count(0, 40).map((n) => aacTag(Math.round(n * PACKET), [n])),
    aacTag(Math.round(40 * PACKET), [0x12, 0x10], 0),
    ...count(40, 80).map((n) => aacTag(Math.round(n * PACKET), [n])),
  ];
  const { stage, device } = await playing(flv(tags.map(({ tag }) => tag)), kit);
  await stage.live(2500, 10);
  assert.deepEqual(packetsOf(device.last), count(0, 80));
  assert.equal(kit.configured.length, 2);
});

test("the same setup data again changes nothing", async () => {
  const kit = new LateCodecs();
  const tags = count(0, 80).flatMap((n) => [
    ...(n % 10 === 0 ? [aacTag(Math.round(n * PACKET), MONO, 0)] : []),
    aacTag(Math.round(n * PACKET), [n]),
  ]);
  const { stage, device } = await playing(flv(tags.map(({ tag }) => tag)), kit);
  await stage.live(2500, 10);
  assert.deepEqual(packetsOf(device.last), count(0, 80));
  assert.equal(kit.configured.length, 1);
});

test("a seek back has the setup data of the place it goes to", async () => {
  const kit = new LateCodecs();
  const half = Math.round(100 * PACKET);
  const tags = [
    aacTag(0, MONO, 0),
    ...count(0, 100).map((n) => aacTag(Math.round(n * PACKET), [n])),
    aacTag(half, [0x13, 0x88], 0),
    ...count(0, 20).map((n) => aacTag(half + Math.round(2 * n * PACKET), [n])),
  ];
  const { stage, device } = await playing(flv(tags.map(({ tag }) => tag)), kit);
  await stage.live(3000, 10);
  // The second half at half the rate: each packet lasts twice as long.
  assert.ok(Math.abs(lengthOf(device.last) - 140 * PACKET) < 1, `${lengthOf(device.last)}`);
  stage.stream.seek(0);
  await stage.live(500, 10);
  assert.deepEqual(packetsOf(device.last).slice(0, 10), count(0, 10));
});

test("where nothing decodes AAC it is silent as long, and told once", async () => {
  const refusing = new LateCodecs({ refuses: true });
  for (const [kit, why] of [
    [refusing, "refused"],
    [new LateCodecs({ refuses: "at once" }), "refused at once"],
    [null, "there is no WebCodecs here, as in a page that is not served over https"],
  ] as const) {
    const { stage, device } = await playing(file(60), kit);
    await stage.live(3000, 10);
    // By the packets' times, which are whole ms.
    assert.ok(Math.abs(lengthOf(device.last) - 60 * PACKET) < 1, `${lengthOf(device.last)}`);
    assert.ok(device.last.samples[0].every((sample) => sample === 0));
    assert.match(stage.take(), /^start full .* stop complete empty$/);
    // A seek has a decoder of its own, and no word more.
    stage.stream.seek(0);
    await stage.live(3000, 10);
    assert.match(stage.take(), /stop complete empty$/);
    assert.deepEqual(stage.warnings, [
      `swf2es: a NetStream's file is in AAC, and its sound is not heard: ${why}`,
    ]);
  }

  assert.equal(refusing.configured.length, 6);

  // Without a device nothing is to be heard: no decoder, and no word of it.
  const kit = new LateCodecs();
  const stage = new Stage({ codecs: kit.codecs });
  await stage.play(file(60));
  await stage.step(1020);
  assert.deepEqual([stage.stream.time.toFixed(2), stage.picture], ["1.00", 10]);
  assert.deepEqual([kit.configured, stage.warnings], [[], []]);
  const silent = new Stage();
  await silent.play(file(60));
  silent.pass(1020);
  assert.deepEqual([silent.stream.time.toFixed(2), silent.warnings], ["1.00", []]);
});

test("a rate or channels that AAC does not have leave it silent, which is told once", async () => {
  // 1 Hz, and a layout of channels that means nothing.
  for (const setup of [
    [0x17, 0x80, 0x00, 0x00, 0x88],
    [0x12, 0x40],
  ]) {
    const kit = new LateCodecs();
    const { stage } = await playing(file(60, { setup }), kit);
    await stage.live(3000, 10);
    assert.equal(stage.picture, 12);
    assert.match(stage.take(), /stop complete empty$/);
    stage.stream.seek(0);
    await stage.live(500, 10);
    assert.deepEqual(stage.warnings, [
      "swf2es: a NetStream's file is in AAC, and its sound is not heard: the rate or the channels in its setup data are not supported",
    ]);
    assert.deepEqual(kit.configured, []);

    // Without a device nothing is to be heard, and no word of it.
    const silent = new Stage({ codecs: kit.codecs });
    await silent.play(file(60, { setup }));
    await silent.step(500);
    assert.deepEqual(silent.warnings, []);
  }
});

test("a rate that no decoder takes does not lead the time", async () => {
  // It says 12 kHz, at which each packet would last almost four times as long.
  const wrong = [0x14, 0x88];
  for (const kit of [new LateCodecs({ refuses: true }), null]) {
    const { stage } = await playing(file(200, { setup: wrong }), kit);
    await stage.live(2000, 10);
    assert.ok(Math.abs(stage.stream.time - 1.95) < 0.07, `${stage.stream.time}`);
    assert.equal(stage.picture, Math.round(stage.stream.time * 10));
    await stage.live(4000, 10);
    assert.match(stage.take(), /stop complete empty$/);
  }

  // So where it comes midway, and what is before it is heard to its end.
  const kit = new LateCodecs();
  const tags = [
    aacTag(0, MONO, 0),
    ...count(0, 40).map((n) => aacTag(Math.round(n * PACKET), [n])),
    aacTag(Math.round(40 * PACKET), wrong, 0),
    ...count(0, 100).map((n) => aacTag(Math.round((40 + n) * PACKET), [n])),
  ];
  const { stage, device } = await playing(flv(tags.map(({ tag }) => tag)), kit);
  while (kit.configured.length === 0) {
    await stage.live(10, 10);
  }

  kit.refuses = true;
  await stage.live(5000, 10);
  const heard = packetsOf(device.last);
  assert.deepEqual(heard.slice(0, 40), count(0, 40));
  assert.ok(heard.slice(40).every((packet) => packet === 0));
  assert.match(stage.take(), /stop complete empty$/);
  assert.equal(stage.warnings.length, 1);
});

test("while the browser holds the device nothing is decoded, and it joins where the sound is", async () => {
  const kit = new LateCodecs();
  const { stage, device } = await playing(file(200), kit, (d) => {
    d.waiting = true;
    d.blocked = true;
  });
  await stage.live(1500, 10);
  assert.deepEqual([kit.decoded, stage.picture], [[], 15]);
  device.waiting = false;
  device.blocked = false;
  const { time } = stage.stream;
  await stage.live(200, 10);
  const [first] = device.last.samples[0];
  assert.ok(Math.abs(first * 100 * PACKET - time * 1000) < 2 * PACKET, `${first} at ${time}`);
});
