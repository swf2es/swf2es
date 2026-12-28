import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Sound } from "../../../../packages/format/dist/index.js";
import { browserAudioHost } from "../../../../packages/player/dist/media/audio.js";

test("browser audio decodes SWF PCM and plays through its four channel coefficients", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const gains: { gain: { value: number }; connect: () => void }[] = [];
  const started: number[] = [];
  const stopped: (number | undefined)[] = [];
  let disconnected = 0;
  const channels = [new Float32Array(2), new Float32Array(2)];
  const sourceNode = {
    buffer: null as unknown,
    loop: false,
    loopStart: 0,
    loopEnd: 0,
    onended: null as (() => void) | null,
    connect: () => {},
    disconnect: () => disconnected++,
    start: (_when: number, offset: number) => started.push(offset),
    stop: (when?: number) => stopped.push(when),
  };
  const node = { connect: () => {}, disconnect: () => disconnected++ };
  class FakeAudioContext {
    currentTime = 2;
    destination = {};
    createBuffer(count: number, samples: number, rate: number) {
      assert.equal(count, 2);
      assert.equal(samples, 2);
      return {
        duration: samples / rate,
        numberOfChannels: count,
        getChannelData: (channel: number) => channels[channel],
      };
    }
    createBufferSource() {
      return sourceNode;
    }
    createChannelSplitter() {
      return node;
    }
    createChannelMerger() {
      return node;
    }
    createGain() {
      const gain = { gain: { value: 0 }, connect: () => {}, disconnect: () => disconnected++ };
      gains.push(gain);
      return gain;
    }
    async resume() {}
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host);
    const sound: Sound = {
      id: 1,
      format: 3,
      sampleRate: 11025,
      sampleSize: 16,
      channels: 2,
      sampleCount: 2,
      seekSamples: 0,
      data: new Uint8Array([0, 0x40, 0, 0xc0, 0, 0x20, 0, 0xe0]),
    };
    const clip = await host.decode(sound);
    assert.deepEqual([...channels[0]], [0.5, 0.25]);
    assert.deepEqual([...channels[1]], [-0.5, -0.25]);

    const playing = clip.play(0, 1, {
      volume: 0.5,
      leftToLeft: 1,
      leftToRight: 0.25,
      rightToLeft: 0.5,
      rightToRight: 1,
    });
    assert.ok(playing);
    assert.deepEqual(
      gains.map((g) => g.gain.value),
      [0.5, 0.125, 0.25, 0.5],
    );
    assert.deepEqual(started, [0]);
    assert.equal(sourceNode.loop, false);
    assert.equal(stopped.length, 0);
    playing.stop();
    assert.equal(stopped.length, 1);
    assert.equal(disconnected, 7);
    sourceNode.onended?.();
    assert.equal(disconnected, 7);

    const repeated = clip.play(0, 3, {
      volume: 1,
      leftToLeft: 1,
      leftToRight: 0,
      rightToLeft: 0,
      rightToRight: 1,
    });
    assert.ok(repeated);
    assert.equal(sourceNode.loop, true);
    assert.equal(stopped[1], 2 + (2 / 11025) * 3);
    sourceNode.onended?.();
    assert.equal(disconnected, 14);
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});

test("format-0 PCM is little-endian and a short tag pads missing samples with silence", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const samples = new Float32Array(3);
  class FakeAudioContext {
    createBuffer(_channels: number, count: number) {
      assert.equal(count, 3);
      return { duration: 3 / 44100, numberOfChannels: 1, getChannelData: () => samples };
    }
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host);
    await host.decode({
      id: 1,
      format: 0,
      sampleRate: 44100,
      sampleSize: 16,
      channels: 1,
      sampleCount: 3,
      seekSamples: 0,
      data: new Uint8Array([0, 1, 255]),
    });
    assert.deepEqual([...samples], [256 / 32768, 0, 0]);
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});

test("Nellymoser decodes to mono PCM at its format's rate, cut to the sound's count", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const made: { channels: number; count: number; rate: number; samples: Float32Array }[] = [];
  class FakeAudioContext {
    createBuffer(channels: number, count: number, rate: number) {
      const samples = new Float32Array(count);
      made.push({ channels, count, rate, samples });
      return { duration: count / rate, numberOfChannels: channels, getChannelData: () => samples };
    }
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host);
    const data = new Uint8Array(
      readFileSync(new URL("../../../player/sounds/tone22.nelly", import.meta.url)),
    );
    const sound: Omit<Sound, "format" | "sampleRate"> = {
      id: 1,
      sampleSize: 16,
      channels: 1,
      sampleCount: 5000,
      seekSamples: 0,
      data,
    };
    // Format 6 at its flags' rate; 4 and 5 at 16 and 8 kHz whatever they say.
    await host.decode({ ...sound, format: 6, sampleRate: 22050 });
    await host.decode({ ...sound, format: 4, sampleRate: 5512 });
    await host.decode({ ...sound, format: 5, sampleRate: 44100, sampleCount: 1e6 });
    assert.deepEqual(
      made.map(({ channels, count, rate }) => [channels, count, rate]),
      [
        [1, 5000, 22050],
        [1, 5000, 16000],
        [1, 22 * 256, 8000],
      ],
    );
    // FFmpeg's tones are an eighth of full scale, its decode peaking at 0.09.
    assert.ok(made[0].samples.some((v) => Math.abs(v) > 0.05));
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});

test("MP3 playback gives the browser the original file for its own gapless decode", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const bytes = new Uint8Array(
    readFileSync(new URL("../../../player/sounds/tone-tagged.mp3", import.meta.url)),
  );
  const decoded: Uint8Array[] = [];
  class FakeAudioContext {
    async decodeAudioData(data: ArrayBuffer) {
      decoded.push(new Uint8Array(data));
      return { duration: 0.25 };
    }
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host);
    assert.equal((await host.decode(bytes)).durationMs, 250);
    assert.deepEqual(decoded, [new Uint8Array(bytes)]);

    // Firefox refuses one with other bytes before its first frame, so it gets none.
    const padded = new Uint8Array(417 + bytes.length);
    padded.set(bytes, 417);
    await host.decode(padded);
    assert.deepEqual(decoded[1], new Uint8Array(bytes));
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});

test("a closed browser audio host closes its context and decodes nothing more", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  let made = 0;
  let closed = 0;
  class FakeAudioContext {
    constructor() {
      made++;
    }
    createBuffer(count: number, samples: number, rate: number) {
      return {
        duration: samples / rate,
        numberOfChannels: count,
        getChannelData: () => new Float32Array(samples),
      };
    }
    async close() {
      closed++;
    }
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host?.close);
    const sound: Sound = {
      id: 1,
      format: 3,
      sampleRate: 11025,
      sampleSize: 8,
      channels: 1,
      sampleCount: 1,
      seekSamples: 0,
      data: new Uint8Array([128]),
    };
    await host.decode(sound);
    host.close();
    assert.equal(closed, 1);
    await assert.rejects(host.decode(sound), /closed/);
    // No second context to outlive the player.
    assert.equal(made, 1);
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});

test("a loop's end is never past its buffer's last frame, however its length rounds", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const node = { connect() {}, disconnect() {} };
  let length = 0;
  let loopEnd = Number.NaN;
  class FakeAudioContext {
    currentTime = 0;
    destination = {};
    async decodeAudioData() {
      return { duration: length / 48000, length, sampleRate: 48000, numberOfChannels: 2 };
    }
    createBufferSource() {
      return {
        ...node,
        start() {},
        stop() {},
        set loopEnd(value: number) {
          loopEnd = value;
        },
      };
    }
    createChannelSplitter() {
      return node;
    }
    createChannelMerger() {
      return node;
    }
    createGain() {
      return { ...node, gain: { value: 0 } };
    }
    async resume() {}
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host);
    const mix = { volume: 1, leftToLeft: 1, leftToRight: 0, rightToLeft: 0, rightToRight: 1 };
    let rounded = 0;
    // Around a real track's, whose own length is one of those that round up.
    for (length = 1846900; length <= 1847000; length++) {
      rounded += (length / 48000) * 48000 > length ? 1 : 0;
      const clip = await host.decode(new Uint8Array(1));
      assert.ok(clip.play(0, 9999, mix));
      assert.ok(loopEnd * 48000 <= length, `${length} frames end at ${loopEnd * 48000}`);
      assert.ok(loopEnd * 48000 > length - 1e-6, `${length} frames end at ${loopEnd * 48000}`);
    }

    assert.equal(rounded, 15);
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});

test("embedded MP3 loops and cursors use the SWF origin at the source sample rate", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const starts: number[][] = [];
  const stops: number[] = [];
  const buffer = { duration: 1.2, sampleRate: 48000, numberOfChannels: 1 };
  const node = { connect() {}, disconnect() {} };
  const sources: {
    buffer: unknown;
    loop: boolean;
    loopStart: number;
    loopEnd: number;
    onended: (() => void) | null;
  }[] = [];
  class FakeAudioContext {
    currentTime = 2;
    destination = {};
    async decodeAudioData() {
      return buffer;
    }
    createBufferSource() {
      const source = {
        ...node,
        buffer: null as unknown,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        onended: null as (() => void) | null,
        start: (...args: number[]) => starts.push(args),
        stop: (when: number) => stops.push(when),
      };
      sources.push(source);
      return source;
    }
    createChannelSplitter() {
      return node;
    }
    createChannelMerger() {
      return node;
    }
    createGain() {
      return { ...node, gain: { value: 0 } };
    }
    async resume() {}
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host);
    const clip = await host.decode({
      id: 1,
      format: 2,
      sampleRate: 11025,
      sampleSize: 16,
      channels: 1,
      sampleCount: 11025,
      seekSamples: 1661,
      data: new Uint8Array(),
    });
    assert.equal(clip.durationMs, 1000);
    const mix = { volume: 1, leftToLeft: 1, leftToRight: 0, rightToLeft: 0, rightToRight: 1 };
    const origin = 1661 / 11025;
    const playing = clip.play(10, 8, mix, { endMs: 70, atMs: 150 });
    assert.ok(playing);
    assert.equal(sources[0].buffer, buffer);
    assert.equal(sources[0].loopStart, origin + 0.01);
    assert.equal(sources[0].loopEnd, origin + 0.07);
    assert.ok(Math.abs(starts[0][1] - (origin + 0.04)) < 1e-12);
    assert.ok(Math.abs(stops[0] - 2.33) < 1e-12);
    assert.equal(playing.positionMs, 150);

    assert.ok(clip.play(0, 1, mix));
    assert.deepEqual(starts[1], [0, origin, 1]);
    assert.equal(sources[1].buffer, buffer);
    assert.equal(clip.play(1001, 1, mix), null);
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});

test("a sound looped near forever plays, takes its mix and stops where a browser refuses far stop times", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  // As Firefox: a stop time past 2^23 s is a RangeError.
  const stopped: (number | undefined)[] = [];
  let disconnected = 0;
  const gains: { gain: { value: number }; connect: () => void; disconnect: () => void }[] = [];
  const sourceNode = {
    buffer: null as unknown,
    loop: false,
    loopStart: 0,
    loopEnd: 0,
    onended: null as (() => void) | null,
    connect: () => {},
    disconnect: () => disconnected++,
    start: () => {},
    stop: (when?: number) => {
      if (when !== undefined && when > 2 ** 23) {
        throw new RangeError("The value for the stop time is outside the valid range.");
      }

      stopped.push(when);
    },
  };
  const node = { connect: () => {}, disconnect: () => disconnected++ };
  class FakeAudioContext {
    currentTime = 5;
    destination = {};
    createBuffer(count: number, samples: number, rate: number) {
      return {
        duration: samples / rate,
        numberOfChannels: count,
        getChannelData: () => new Float32Array(samples),
      };
    }
    createBufferSource() {
      return sourceNode;
    }
    createChannelSplitter() {
      return node;
    }
    createChannelMerger() {
      return node;
    }
    createGain() {
      const gain = { gain: { value: 0 }, connect: () => {}, disconnect: () => disconnected++ };
      gains.push(gain);
      return gain;
    }
    async resume() {}
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host);
    // 18.375 s of silence at 5512 Hz, mono.
    const samples = 101283;
    const clip = await host.decode({
      id: 1,
      format: 3,
      sampleRate: 5512,
      sampleSize: 16,
      channels: 1,
      sampleCount: samples,
      seekSamples: 0,
      data: new Uint8Array(samples * 2),
    });
    const mix = (volume: number) => ({
      volume,
      leftToLeft: 1,
      leftToRight: 0,
      rightToLeft: 0,
      rightToRight: 1,
    });
    const playing = clip.play(0, 999999, mix(0.24));
    assert.ok(playing, "it plays, though no stop time could be set for its last loop");
    assert.equal(sourceNode.loop, true);
    assert.deepEqual(stopped, []);

    playing.setMix(mix(1));
    assert.equal(gains[0].gain.value, 1);

    playing.stop();
    assert.deepEqual(stopped, [undefined]);
    assert.equal(playing.ended, true);
    assert.ok(disconnected > 0);

    // A loop that ends within the browser's range still has its stop time set.
    stopped.length = 0;
    const short = clip.play(0, 3, mix(1));
    assert.ok(short);
    assert.equal(stopped.length, 1);
    assert.ok(Math.abs((stopped[0] ?? 0) - (5 + 3 * (samples / 5512))) < 1e-6);
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      delete (globalThis as Record<string, unknown>).AudioContext;
    }
  }
});

test("the browser host's warm opens its context once, which decodes use, and none once closed", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  let made = 0;
  let refuse = false;
  class FakeAudioContext {
    constructor() {
      if (refuse) {
        throw new Error("no more contexts");
      }

      made++;
    }
    createBuffer(count: number, samples: number, rate: number) {
      return {
        duration: samples / rate,
        numberOfChannels: count,
        getChannelData: () => new Float32Array(samples),
      };
    }
    async close() {}
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host?.warm);
    host.warm();
    assert.equal(made, 1);
    host.warm();
    await host.decode({
      id: 1,
      format: 3,
      sampleRate: 5512,
      sampleSize: 8,
      channels: 1,
      sampleCount: 4,
      seekSamples: 0,
      data: new Uint8Array(4).fill(128),
    });
    assert.equal(made, 1, "a decode after warming opens no second context");

    host.close?.();
    host.warm();
    assert.equal(made, 1, "a closed host opens nothing more");

    // A browser that refuses a context leaves warm quiet; the decode asks again and fails there.
    refuse = true;
    const refused = browserAudioHost();
    assert.ok(refused?.warm);
    refused.warm();
    await assert.rejects(refused.decode(new Uint8Array(4).fill(128)), /no more contexts/);
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});

test("a sound on a context the browser holds is told as blocked, and the context's run as unblocked", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const contexts: FakeAudioContext[] = [];
  const node = { connect: () => {}, disconnect: () => {} };
  class FakeAudioContext extends EventTarget {
    state = "suspended";
    /** Whether the page's gesture lets a resume run it. */
    allowed = false;
    resumes = 0;
    currentTime = 0;
    destination = {};
    constructor() {
      super();
      contexts.push(this);
    }
    createBuffer(count: number, samples: number, rate: number) {
      return {
        duration: samples / rate,
        numberOfChannels: count,
        getChannelData: () => new Float32Array(samples),
      };
    }
    createBufferSource() {
      return { ...node, buffer: null, start: () => {}, stop: () => {} };
    }
    createChannelSplitter() {
      return node;
    }
    createChannelMerger() {
      return node;
    }
    createGain() {
      return { ...node, gain: { value: 0 } };
    }
    async resume() {
      this.resumes++;
      if (this.allowed && this.state !== "running") {
        this.state = "running";
        this.dispatchEvent(new Event("statechange"));
      }
    }
    async close() {}
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host?.resume);
    const told: boolean[] = [];
    host.onBlocked = (blocked) => told.push(blocked);
    // Opened as the movie loads, the context waits, but no sound has asked for it yet.
    host.warm?.();
    t.mock.timers.tick(5000);
    assert.deepEqual(told, []);

    const clip = await host.decode({
      id: 1,
      format: 3,
      sampleRate: 5512,
      sampleSize: 8,
      channels: 1,
      sampleCount: 5512,
      seekSamples: 0,
      data: new Uint8Array(5512).fill(128),
    });
    const mix = { volume: 1, leftToLeft: 1, leftToRight: 0, rightToLeft: 0, rightToRight: 1 };
    assert.ok(clip.play(0, 1, mix, { atMs: 0 }));
    // A context may take a while to open its device: not held yet.
    t.mock.timers.tick(500);
    assert.deepEqual(told, []);
    t.mock.timers.tick(500);
    assert.deepEqual(told, [true]);
    assert.equal(host.blocked, true);

    // A resume without the user's gesture leaves it held; one within it runs it.
    host.resume();
    await Promise.resolve();
    assert.deepEqual(told, [true]);
    contexts[0].allowed = true;
    host.resume();
    await Promise.resolve();
    assert.deepEqual(told, [true, false]);
    assert.equal(host.blocked, false);

    // Running, a sound asks nothing more.
    assert.ok(clip.play(0, 1, mix));
    t.mock.timers.tick(5000);
    assert.deepEqual(told, [true, false]);
    assert.equal(contexts.length, 1);
    host.close?.();
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});

test("a context the browser runs a moment after the sound asks is never told as blocked", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const node = { connect: () => {}, disconnect: () => {} };
  class FakeAudioContext extends EventTarget {
    state = "suspended";
    currentTime = 0;
    destination = {};
    createBuffer(count: number, samples: number, rate: number) {
      return {
        duration: samples / rate,
        numberOfChannels: count,
        getChannelData: () => new Float32Array(samples),
      };
    }
    createBufferSource() {
      return { ...node, buffer: null, start: () => {}, stop: () => {} };
    }
    createChannelSplitter() {
      return node;
    }
    createChannelMerger() {
      return node;
    }
    createGain() {
      return { ...node, gain: { value: 0 } };
    }
    async resume() {
      // The device opens a moment later, as a browser that allows autoplay opens it.
      setTimeout(() => {
        this.state = "running";
        this.dispatchEvent(new Event("statechange"));
      }, 300);
    }
    async close() {}
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  try {
    const host = browserAudioHost();
    assert.ok(host);
    const told: boolean[] = [];
    host.onBlocked = (blocked) => told.push(blocked);
    const clip = await host.decode({
      id: 1,
      format: 3,
      sampleRate: 5512,
      sampleSize: 8,
      channels: 1,
      sampleCount: 5512,
      seekSamples: 0,
      data: new Uint8Array(5512).fill(128),
    });
    const mix = { volume: 1, leftToLeft: 1, leftToRight: 0, rightToLeft: 0, rightToRight: 1 };
    assert.ok(clip.play(0, 1, mix, { atMs: 0 }));
    await Promise.resolve();
    t.mock.timers.tick(5000);
    assert.deepEqual(told, []);
    assert.equal(host.blocked, false);
    host.close?.();
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "AudioContext", previous);
    } else {
      Reflect.deleteProperty(globalThis, "AudioContext");
    }
  }
});
