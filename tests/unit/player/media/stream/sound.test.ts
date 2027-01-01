import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FlvReader, type SoundPacket } from "../../../../../packages/format/dist/index.js";
import { decodeAdpcm, NellymoserDecoder } from "../../../../../packages/native/dist/audio/index.js";
import { Mp3Decoder, prepareMp3 } from "../../../../../packages/native/dist/mp3/index.js";
import type { AudioHost, SoundMix } from "../../../../../packages/player/dist/media/audio.js";
import { mp3Frames } from "../../../../../packages/player/dist/media/mp3.js";
import {
  stopTimelineSounds,
  updateMixes,
} from "../../../../../packages/player/dist/media/sounds.js";
import { StreamSound } from "../../../../../packages/player/dist/media/stream/sound.js";
import { flv, flvTag } from "../../../../flv-writer.ts";
import { numbered, soundTag, streamTags, videoTag } from "../../../../stream-media.ts";
import { Stage } from "./stage.ts";

await prepareMp3();

/** One stream of a device, as streaming-audio.ts has them. */
interface Played {
  /** What it was given, of the left channel and the right. */
  samples: number[][];
  /** In how many runs. */
  runs: number;
  heard: number;
  finished: boolean;
  stopped: boolean;
  mix: SoundMix;
}

/** A device whose clock is its own: `speed` of the player's. */
class Device {
  waiting = false;
  blocked = false;
  speed = 1;
  /** Whether it throws at what it is given. */
  broken = false;
  readonly streams: Played[] = [];
  readonly audio: AudioHost;

  constructor() {
    const device = this;
    this.audio = {
      decode: () => Promise.reject(new Error("not a stream")),
      get blocked() {
        return device.blocked;
      },
      stream(mix) {
        const played: Played = {
          samples: [[], []],
          runs: 0,
          heard: 0,
          finished: false,
          stopped: false,
          mix,
        };
        device.streams.push(played);
        return {
          get positionMs() {
            return played.heard;
          },
          get waiting() {
            return device.waiting;
          },
          get ended() {
            return played.stopped || (played.finished && played.heard >= lengthOf(played));
          },
          append(channels) {
            if (device.broken) {
              throw new Error("broken");
            }

            played.runs++;
            channels.forEach((channel, i) => {
              for (const sample of channel) {
                played.samples[i].push(sample);
              }
            });
          },
          finish() {
            played.finished = true;
          },
          stop() {
            played.stopped = true;
          },
          setMix(mix) {
            played.mix = mix;
          },
        };
      },
    };
  }

  /** The stream that plays now. */
  get last(): Played {
    return this.streams.at(-1) as Played;
  }

  pass(ms: number): void {
    const { last } = this;
    if (last && !this.waiting && !last.stopped) {
      last.heard = Math.min(lengthOf(last), last.heard + ms * this.speed);
    }
  }
}

/** How much a stream was given, in ms. */
const lengthOf = ({ samples }: Played): number => samples[0].length / 44.1;

/** Ten samples a ms of a sound that says its time: PCM at 44.1 kHz whose samples are the ms they are of. */
function counting(from: number, to: number): { time: number; tag: Uint8Array }[] {
  const tags: { time: number; tag: Uint8Array }[] = [];
  for (let time = from; time < to; time += 100) {
    const samples = Int16Array.from({ length: 4410 }, (_, i) => time + Math.floor(i / 44.1));
    // Little-endian PCM, 44.1 kHz, 16 bits, one channel.
    const body = new Uint8Array(1 + samples.length * 2);
    body[0] = 0x3e;
    body.set(new Uint8Array(samples.buffer), 1);
    tags.push({ time, tag: flvTag(8, body, { time }) });
  }

  return tags;
}

/** Which ms of counting() the sample `at` ms into what `played` was given is of. */
const msAt = ({ samples }: Played, at = 0): number =>
  Math.round(samples[0][Math.round(at * 44.1)] * 32768);

const file = (length: number, from = 0): Uint8Array =>
  flv(
    [...streamTags({ video: length }), ...counting(from, length)]
      .sort((a, b) => a.time - b.time)
      .map(({ tag }) => tag),
  );

/** A stage with a device, a live clock, and `bytes` playing. */
async function playing(bytes: Uint8Array, set: (device: Device) => void = () => {}) {
  const device = new Device();
  set(device);
  const stage = new Stage({ audio: device.audio, live: true });
  stage.onTime = (ms) => device.pass(ms);
  await stage.play(bytes);
  return { stage, device };
}

test("the time is what the device has played, not what the player's clock says", async () => {
  for (const speed of [0.9, 1.1]) {
    const { stage, device } = await playing(file(5000), (d) => {
      d.speed = speed;
    });
    stage.pass(2020);
    const heard = device.last.heard / 1000;
    assert.ok(Math.abs(heard - speed * 2) < 0.03, `${heard}`);
    assert.equal(stage.stream.time, Math.round(heard * 1000) / 1000);
    assert.equal(stage.picture, Math.round(heard * 10));
    assert.equal(device.streams.length, 1);
  }
});

test("the device is given two seconds ahead, in runs, and told where it ends", async () => {
  const { stage, device } = await playing(file(5000));
  let given = 0;
  let runs = 0;
  for (let ms = 0; ms < 3000; ms += 20) {
    stage.pass(20);
    if (device.last && lengthOf(device.last) !== given) {
      runs++;
      given = lengthOf(device.last);
    }

    assert.ok(given <= (device.last?.heard ?? 0) + 2100, `${given}`);
  }

  assert.ok(given >= 4700, `${given}`);
  assert.ok(runs <= 22, `${runs} runs`);
  assert.equal(device.last.finished, false);
  stage.pass(2040);
  assert.equal(device.last.finished, true);
  assert.equal(device.last.stopped, false, "it plays out");
  assert.equal(lengthOf(device.last), 5000);
  assert.equal(msAt(device.last, 4999), 4999);
  assert.match(stage.take(), /stop complete empty$/);
  // The time of the last packet, not of its end.
  assert.equal(stage.stream.time, 4.9);
});

test("while the browser holds the device the player's clock leads, and the sound joins where it is", async () => {
  const { stage, device } = await playing(file(5000), (d) => {
    d.waiting = true;
    d.blocked = true;
  });
  stage.pass(1520);
  assert.deepEqual([stage.stream.time, stage.picture], [1.5, 15]);
  assert.equal(lengthOf(device.last), 0);
  device.waiting = false;
  device.blocked = false;
  stage.pass(20);
  assert.equal(msAt(device.last), 1500);
  // Its clock leads from there.
  device.speed = 0.5;
  stage.pass(1000);
  assert.ok(Math.abs(stage.stream.time - 2) < 0.03, `${stage.stream.time}`);
  assert.equal(stage.picture, 20);

  // The browser stops it once more: the clock goes on from what was heard.
  device.waiting = true;
  device.blocked = true;
  const { time } = stage.stream;
  stage.pass(500);
  assert.ok(Math.abs(stage.stream.time - time - 0.5) < 0.03, `${stage.stream.time}`);
  device.waiting = false;
  stage.pass(20);
  assert.ok(Math.abs(msAt(device.last) - stage.stream.time * 1000) <= 2, `${msAt(device.last)}`);
});

test("a device that is opening is waited for", async () => {
  const { stage, device } = await playing(file(5000), (d) => {
    d.waiting = true;
  });
  stage.pass(300);
  assert.deepEqual([stage.stream.time, stage.picture], [0, 0]);
  device.waiting = false;
  stage.pass(520);
  assert.equal(msAt(device.last), 0);
  assert.ok(Math.abs(stage.stream.time - 0.5) < 0.03, `${stage.stream.time}`);
});

test("sound that starts late, or has a hole, takes the time along with its device", async () => {
  const tags = [
    ...streamTags({ video: 9000 }),
    ...counting(1000, 2000),
    ...counting(6000, 9000),
  ].sort((a, b) => a.time - b.time);
  const { stage } = await playing(flv(tags.map(({ tag }) => tag)));
  stage.pass(520);
  // The reader comes to the sound in a few looks.
  assert.ok(Math.abs(stage.stream.time - 1.4) < 0.05, `${stage.stream.time}`);
  stage.pass(1000);
  assert.ok(Math.abs(stage.stream.time - 6.4) < 0.05, `${stage.stream.time}`);
  assert.equal(stage.picture, Math.round(stage.stream.time * 10));
});

test("pause stops the device, and the sound goes on where it was; a seek plays from its own place", async () => {
  const { stage, device } = await playing(file(9000));
  const { stream } = stage;
  stage.pass(1000);
  stream.pause();
  const { time } = stream;
  assert.equal(device.last.stopped, true);
  stage.pass(1000);
  assert.equal(stream.time, time);
  stream.resume();
  assert.equal(device.streams.length, 2);
  stage.pass(500);
  assert.ok(Math.abs(msAt(device.last) - time * 1000) <= 2, `${msAt(device.last)}`);
  assert.ok(Math.abs(stream.time - time - 0.5) < 0.03);

  stream.seek(4);
  assert.equal(device.last.stopped, true, "silent at once");
  stage.pass(100);
  assert.equal(msAt(device.last), 4000);
  stream.close();
  assert.equal(device.last.stopped, true);
  const count = device.streams.length;
  stage.pass(1000);
  assert.equal(device.streams.length, count);
});

test("the mixer's stop silences it, and a pause brings it back where the time is by then", async () => {
  const { stage, device } = await playing(file(9000));
  stage.pass(1000);
  stopTimelineSounds(stage.sounds);
  assert.equal(device.last.stopped, true);
  stage.pass(500);
  assert.equal(device.streams.length, 1);
  const { time } = stage.stream;
  assert.ok(Math.abs(time - 1.48) < 0.03, `${time}`);
  stage.stream.pause();
  stage.stream.resume();
  stage.pass(100);
  assert.ok(Math.abs(msAt(device.last) - time * 1000) <= 2, `${msAt(device.last)}`);
});

test("its own transform and the mixer's are the device's", async () => {
  const { stage, device } = await playing(file(5000), () => {});
  stage.volume = 0.5;
  stage.pass(100);
  assert.equal(device.last.mix.volume, 0.5);
  stage.volume = 0.25;
  updateMixes(stage.sounds);
  assert.equal(device.last.mix.volume, 0.25);
});

test("without a free channel, or with a device that fails, it plays on by the clock", async () => {
  const device = new Device();
  const stage = new Stage({ audio: device.audio, live: true });
  Object.assign(stage.sounds, { scriptSounds: () => 32 });
  await stage.play(file(3000));
  stage.pass(1020);
  assert.equal(stage.stream.time, 1);
  assert.equal(device.streams.length, 0);

  const failing = await playing(file(3000), (d) => {
    d.broken = true;
  });
  failing.stage.pass(1020);
  assert.ok(Math.abs(failing.stage.stream.time - 1) < 0.03);
  assert.equal(failing.device.last.stopped, true);
});

test("a stream whose player is stepped by hand goes by the player's clock, whatever its device says", async () => {
  const device = new Device();
  device.speed = 0.1;
  const stage = new Stage({ audio: device.audio });
  stage.onTime = (ms) => device.pass(ms);
  await stage.play(file(3000));
  stage.pass(1020);
  assert.equal(stage.stream.time, 1);
  assert.ok(lengthOf(device.last) >= 2700);
});

test("and it does not wait for a device that is opening", async () => {
  const device = new Device();
  device.waiting = true;
  const stage = new Stage({ audio: device.audio });
  await stage.play(file(3000));
  stage.pass(1020);
  assert.deepEqual([stage.stream.time, stage.picture], [1, 10]);
});

test("sound too short for a buffer waits, then plays from its start", async () => {
  const { stage, device } = await playing(flv([soundTag(0), soundTag(32)]));
  stage.pass(20);
  assert.equal(stage.stream.time, 0);
  stage.pass(100);
  assert.ok(lengthOf(device.last) >= 63);
  assert.equal(device.last.finished, true);
});

/** What StreamSound gives a device of `packets`, all at once. */
function given(packets: readonly SoundPacket[]): Played {
  const device = new Device();
  const stage = new Stage({ audio: device.audio });
  const sound = new StreamSound(
    stage.sounds,
    false,
    () =>
      device.last?.mix ?? {
        volume: 1,
        leftToLeft: 1,
        leftToRight: 0,
        rightToLeft: 0,
        rightToRight: 1,
      },
  );
  for (const packet of packets) {
    sound.append(packet);
  }

  sound.finish();
  sound.play();
  while (sound.left > 0) {
    sound.advance(20);
  }

  return device.last;
}

const soundsOf = (bytes: Uint8Array): SoundPacket[] =>
  new FlvReader().feed(bytes).filter((packet) => packet.type === "sound");

const same = (got: readonly number[], expected: ArrayLike<number>, what: string) => {
  assert.equal(got.length, expected.length, what);
  assert.ok(
    got.every((sample, i) => sample === Math.fround(expected[i])),
    what,
  );
};

test("MP3's frames are decoded as the whole file's are, however its packets cut them", () => {
  const bytes = new Uint8Array(
    readFileSync(new URL("../../../format/flv/sorenson-mp3.flv", import.meta.url)),
  );
  const packets = soundsOf(bytes);
  const mp3 = Buffer.concat(packets.map(({ data }) => data));
  const whole = mp3Frames(mp3)?.whole ?? [];
  const decoder = new Mp3Decoder();
  const expected: number[][] = [[], []];
  for (let i = 0; i < whole.length; i += 2) {
    const count = decoder.read(mp3.subarray(whole[i], whole[i + 1]));
    for (let k = 0; k < count; k++) {
      expected[0].push(decoder.pcm[k * decoder.channels]);
      expected[1].push(decoder.pcm[(k + 1) * decoder.channels - 1]);
    }
  }

  assert.ok(expected[0].some((sample) => Math.abs(sample) > 0.05));
  const rate = decoder.rate;
  const all = given(packets);
  if (rate === 44_100) {
    same(all.samples[0], expected[0], "left");
    same(all.samples[1], expected[1], "right");
  } else {
    assert.ok(Math.abs(all.samples[0].length - (expected[0].length * 44_100) / rate) < 2);
  }

  // The same bytes in packets of 100.
  const pieces: SoundPacket[] = [];
  for (let at = 0; at < mp3.length; at += 100) {
    pieces.push({ ...packets[0], time: 0, data: mp3.subarray(at, at + 100) });
  }

  assert.deepEqual(given(pieces).samples, all.samples);
});

test("PCM, ADPCM and Nellymoser are decoded to two channels at the device's rate", () => {
  const left = Array.from({ length: 1000 }, (_, i) => Math.round(8000 * Math.sin(i / 20)));
  const stereo = Int16Array.from(left.flatMap((sample, i) => [sample, i]));
  const pcm16 = given(soundsOf(flv([flvTag(8, [0x3f, ...new Uint8Array(stereo.buffer)])])));
  same(
    pcm16.samples[0],
    left.map((sample) => sample / 32768),
    "left",
  );
  same(
    pcm16.samples[1],
    left.map((_, i) => i / 32768),
    "right",
  );

  // 8 bits, unsigned.
  const pcm8 = given(soundsOf(flv([flvTag(8, [0x3c, 0, 64, 128, 192, 255])])));
  same(pcm8.samples[0], [-1, -0.5, 0, 0.5, 127 / 128], "8 bits");

  // At half the device's rate there are twice as many.
  const half = given(soundsOf(flv([flvTag(8, [0x3a, ...new Uint8Array(stereo.buffer)])])));
  assert.equal(half.samples[0].length, 4000);

  const adpcm = Uint8Array.from({ length: 400 }, (_, i) => (i === 0 ? 0x80 : (i * 37) & 255));
  const decoded = decodeAdpcm(adpcm, 1);
  same(
    given(soundsOf(flv([flvTag(8, [0x1e, ...adpcm])]))).samples[0],
    Array.from(decoded, (sample) => sample / 32768),
    "ADPCM",
  );

  const nelly = new Uint8Array(
    readFileSync(new URL("../../../../player/sounds/tone22.nelly", import.meta.url)),
  ).subarray(0, 128);
  const decoder = new NellymoserDecoder();
  const blocks = [0, 64].flatMap((at) => [...decoder.decode(nelly.subarray(at, at + 64)).slice()]);
  assert.ok(blocks.some((sample) => Math.abs(sample) > 0.05));
  // 44.1 kHz by its tag, one block in each.
  const tags = [0, 64].map((at) => flvTag(8, [0x6e, ...nelly.subarray(at, at + 64)]));
  same(given(soundsOf(flv(tags))).samples[0], blocks, "Nellymoser");
});

test("of a tag of hours only what plays next is decoded", async () => {
  // Nellymoser, PCM and ADPCM at 5.5 kHz: 5 minutes and more in each tag.
  for (const flags of [0x52, 0x32, 0x12]) {
    const body = new Uint8Array(4_000_000);
    body[0] = flags;
    const [start, last] = [0, 9000].map((time) => videoTag(time, numbered(1)));
    const { stage, device } = await playing(flv([start, flvTag(8, body), last]));
    stage.pass(60);
    const first = lengthOf(device.last);
    assert.ok(first > 2000 && first < 3000, `${first} ms given`);
    stage.pass(5000);
    const then = lengthOf(device.last) - device.last.heard;
    assert.ok(then > 1500 && then < 3000, `${then} ms ahead`);
    assert.ok(stage.stream.info.sound.bytes > 3_900_000);
  }
});

test("sound whose rate changes with every packet is one run to the device, a bounded one a look", async () => {
  const rates = [0x34, 0x38, 0x3c];
  // A sample each, some 400 and 5,000 of them.
  const file = (length: number) =>
    flv([
      ...Array.from({ length }, (_, i) => flvTag(8, [rates[i % 3], 192])),
      videoTag(9000, numbered(1)),
    ]);
  const { stage, device } = await playing(file(400));
  stage.pass(60);
  assert.equal(device.last.runs, 1);
  assert.ok(Math.abs(lengthOf(device.last) - 400 * 0.0529) < 1);
  assert.ok(device.last.samples[0].slice(-200).some((sample) => sample > 0.2));

  const long = await playing(file(12_000));
  long.stage.pass(60);
  const run = lengthOf(long.device.last);
  assert.ok(run < 120, `${run} ms in the first`);
  long.stage.pass(200);
  assert.ok(lengthOf(long.device.last) > 5 * run, "the rest comes with the next looks");
});

test("a frame that is broken is as long and silent", () => {
  const bytes = new Uint8Array(
    readFileSync(new URL("../../../format/flv/sorenson-mp3.flv", import.meta.url)),
  );
  const packets = soundsOf(bytes);
  const length = given(packets).samples[0].length;
  const broken = packets.map((packet, i) =>
    i % 3 === 1
      ? { ...packet, data: packet.data.map((byte, at) => (at < 4 ? byte : 0xaa)) }
      : packet,
  );
  assert.equal(given(broken).samples[0].length, length);
});

test("what is read and not yet played is told, with its bytes", async () => {
  const tags = [videoTag(0, numbered(0)), ...counting(0, 1000).map(({ tag }) => tag)];
  const { stage } = await playing(flv(tags));
  stage.pass(570);
  const { sound, video } = stage.stream.info;
  assert.ok(Math.abs(sound.length - 0.4) < 0.01, `${sound.length}`);
  assert.equal(sound.bytes, 5 * 8820);
  assert.deepEqual(video, { length: 0, bytes: 0 });
});
