// Short MP3 slices rendered by the browser's real decoder and Web Audio
// graph: the SWF's seek offset must reach tone rather than encoder silence.
// And MP3s an AVM1 movie loads (Sound.loadSound), heard as it plays them.
import assert from "node:assert/strict";
import { flashAssembler, script } from "../avm1-script.ts";
import * as w from "../swf-writer.ts";
import { withPage } from "./chrome.ts";

await withPage("runSwf", async (evaluate) => {
  const result = await evaluate<{
    silent: number[];
    shifted: number[];
    tagged: number[];
    loadedDuration: number;
  }>(`(async () => {
    const { browserAudioHost } = await import('/player/media/audio.js');
    const NativeContext = globalThis.AudioContext;
    const mix = { volume: 1, leftToLeft: 1, leftToRight: 0, rightToLeft: 0, rightToRight: 1 };
    async function render(file, seek, rate, count, loops, endMs, windows) {
      const bytes = new Uint8Array(await (await fetch('/page/sounds/' + file)).arrayBuffer());
      const context = new OfflineAudioContext(2, 24000, 48000);
      globalThis.AudioContext = class { constructor() { return context; } };
      const host = browserAudioHost();
      const sound = await host.decode(seek === null ? bytes : {
        id: 1, format: 2, sampleRate: rate, sampleSize: 16,
        channels: rate === 22050 ? 1 : 2, sampleCount: count, seekSamples: seek, data: bytes
      });
      if (seek === null) return sound.durationMs;
      sound.play(0, loops, mix, { endMs });
      const output = (await context.startRendering()).getChannelData(0);
      return [sound.durationMs, ...windows.map(([start, end]) => {
        let peak = 0;
        for (let i = Math.ceil(start * 48); i < Math.floor(end * 48); i++) {
          peak = Math.max(peak, Math.abs(output[i]));
        }
        return peak;
      })];
    }
    try {
      const silent = await render('tone22.mp3', 0, 22050, 5513, 8, 1000 / 44.1, [[0, 180]]);
      const shifted = await render('tone22.mp3', 1661, 22050, 5513, 8, 1000 / 44.1,
        [[0, 20], [150, 170], [190, 220]]);
      const tagged = await render('tone-tagged.mp3', 2257, 44100, 11025, 1, 250,
        [[0, 20], [230, 245], [260, 300]]);
      const loadedDuration = await render('tone-tagged.mp3', null);
      return { silent, shifted, tagged, loadedDuration };
    } finally {
      globalThis.AudioContext = NativeContext;
    }
  })()`);
  assert.equal(result.exception, null);
  const audio = result.value;
  assert.ok(audio);
  assert.ok(
    audio.silent[1] < 0.001,
    "without the seek offset the short loops contain only encoder silence",
  );
  assert.ok(audio.shifted[1] > 0.005, "the first short loop is audible");
  assert.ok(audio.shifted[2] > 0.005, "later loops are audible");
  assert.equal(audio.shifted[3], 0, "the loops end at the requested out point");
  assert.equal(audio.tagged[0], 250);
  assert.ok(audio.tagged[1] > 0.005);
  assert.ok(audio.tagged[2] > 0.005, "gapless metadata must not trim the SWF twice");
  assert.equal(audio.tagged[3], 0);
  assert.equal(audio.loadedDuration, 250, "external MP3 files keep browser gapless decoding");
});

console.log("browser MP3 seek offsets and short loops: pass");

// An MP3 decoder is made for each sound played or extracted, each with a wasm memory of its own,
// of which Chrome reserves some 128 a process: those let go of in the job that made them must be
// collectable before it ends, for many sounds started in one frame. A KeptInstance dropped after
// each call, as a module let go of once a texture, must be too.
await withPage("runSwf", async (evaluate) => {
  const result = await evaluate<{
    decoders: number;
    dropped: number;
    first: string;
  }>(`(async () => {
    const mp3 = await import('/native/mp3/index.js');
    const { KeptInstance } = await import('/native/instance.js');
    const { binary } = await import('/native/compress/binary.js');
    await mp3.prepareMp3();
    let first = '';
    let decoders = 0;
    for (let i = 0; i < 300; i++) {
      try {
        new mp3.Mp3Decoder();
      } catch (e) {
        decoders++;
        first ||= String(e);
      }
    }
    let dropped = 0;
    const kept = new KeptInstance(binary);
    for (let i = 0; i < 300; i++) {
      try {
        kept.call((x) => x.memory.buffer.byteLength);
        kept.drop();
      } catch (e) {
        dropped++;
        first ||= String(e);
      }
    }
    return { decoders, dropped, first };
  })()`);
  assert.equal(result.exception, null);
  const made = result.value;
  assert.ok(made);
  assert.equal(made.decoders, 0, `MP3 decoders refused in one job: ${made.first}`);
  assert.equal(made.dropped, 0, `instances refused in one job: ${made.first}`);
});

console.log("native instances made and let go of in one job: pass");

// An AVM1 movie loads two MP3s: the stream plays by itself, at 22.05 kHz and in mono; its end
// starts the event sound twice over, turned to the right alone; and the end of that starts the
// stream again, which a tenth of a second later is stopped. The movie's frames are played as the
// device's time reaches them, and what the device then played is read back.
const SECONDS = 1.6;
const STEP = 0.02;
/** Below the tones' peaks there, 0.04 and 0.03. */
const HEARD = 0.02;
const source = `
var stream = new Sound();
var event = new Sound();
event.onLoad = function (success) {
  trace("event loaded " + success + " " + event.getBytesLoaded() + "/" + event.getBytesTotal());
  event.setTransform({ll: 0, lr: 0, rl: 0, rr: 100});
};
stream.onLoad = function (success) { trace("stream loaded " + success); };
stream.onSoundComplete = function () { trace("stream complete"); event.start(0, 2); };
event.onSoundComplete = function () {
  trace("event complete");
  stream.start();
  setTimeout(function () { stream.stop(); trace("stopped"); }, 100);
};
event.loadSound("tone.mp3", false);
stream.loadSound("tone22.mp3", true);`;
const movie = w.swf({
  version: 8,
  width: 10,
  height: 10,
  frameRate: 50,
  frameCount: 1,
  tags: [
    w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
    w.showFrame(),
    w.end(),
  ],
});
await withPage("runSwf", async (evaluate) => {
  const result = await evaluate<{
    trace: string[];
    times: Record<string, number>;
    uncaught: string[];
    peaks: [left: number, right: number][];
  }>(`(async () => {
    const { createCodegen } = await import('@swf2es/codegen');
    const { Avm1, Player } = await import('@swf2es/player');
    const { browserAudioHost } = await import('/player/media/audio.js');
    const NativeContext = globalThis.AudioContext;
    const native = OfflineAudioContext.prototype;
    // Offline, it stands wherever the test has it wait, and only the test has it go on.
    const context = new (class extends OfflineAudioContext {
      get state() { return 'running'; }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    })(2, ${SECONDS} * 48000, 48000);
    globalThis.AudioContext = class { constructor() { return context; } };
    try {
      const audio = browserAudioHost();
      const decode = audio.decode;
      let decoding = 0;
      audio.decode = (sound) => {
        decoding++;
        return decode(sound).finally(() => { decoding--; });
      };
      const trace = [];
      const times = {};
      const uncaught = [];
      const now = () => context.currentTime * 1000;
      const codegen = await createCodegen(
        await WebAssembly.compileStreaming(fetch('/codegen/codegen.wasm')));
      const avm1 = new Avm1(codegen, {
        print: (line) => { trace.push(line); times[line] = Math.round(now()); },
        onUncaught: (error) => uncaught.push(String(error)),
        realTime: now,
        audio,
        url: new URL('/page/sounds/movie.swf', location.href).href,
        fetch: async ({ url }, signal, progress) => {
          const response = await fetch(url, { signal });
          progress?.open({ status: response.status, headers: [] },
            Number(response.headers.get('content-length') ?? 0));
          const bytes = new Uint8Array(await response.arrayBuffer());
          for (let i = 0; i < bytes.length; i += 500) progress?.data(bytes.slice(i, i + 500));
          return { bytes: response.ok ? bytes : null, status: response.status, headers: [] };
        },
      });
      const player = new Player(new Uint8Array(${JSON.stringify([...movie])}), null, avm1);
      await player.start();
      await avm1.settled();
      const later = () => new Promise((resolve) => setTimeout(resolve, 0));
      for (let i = 0; i * ${STEP} < ${SECONDS}; i++) {
        void context.suspend(i * ${STEP}).then(async () => {
          avm1.network();
          player.tick();
          do { await later(); } while (decoding > 0);
          await native.resume.call(context);
        });
      }
      const played = await context.startRendering();
      player.destroy();
      const peaks = [];
      const size = ${STEP} * 48000;
      for (let at = 0; at < played.length; at += size) {
        peaks.push([0, 1].map((channel) =>
          played.getChannelData(channel).subarray(at, at + size)
            .reduce((peak, x) => Math.max(peak, Math.abs(x)), 0)));
      }
      return { trace, times, uncaught, peaks };
    } finally {
      globalThis.AudioContext = NativeContext;
    }
  })()`);
  assert.equal(result.exception, null);
  const heard = result.value;
  assert.ok(heard);
  assert.deepEqual(heard.uncaught, []);
  assert.deepEqual([...heard.trace].sort(), [
    "event complete",
    "event loaded true 3448/3448",
    "stopped",
    "stream complete",
    "stream loaded true",
  ]);
  /** The loudest of a channel over some of the steps from one time to another, in ms. */
  const loudest = (channel: 0 | 1, from: number, to: number) => {
    const steps = heard.peaks.slice(Math.ceil(from / 1000 / STEP), Math.floor(to / 1000 / STEP));
    assert.ok(steps.length > 0, `${from} to ${to}`);
    return Math.max(...steps.map((peak) => peak[channel]));
  };
  const { times } = heard;
  const [first, second] = [times["stream complete"], times["event complete"]];
  const { stopped } = times;
  // Each lasts as long as its frames: 11 of 1152 samples at 44.1 kHz, or 12 of 576 at half that.
  assert.ok(first >= 280 && first <= 360, `the stream ended at ${first}`);
  assert.ok(second - first >= 574 && second - first <= 640, `the event ended at ${second}`);
  for (const [from, to] of [
    [0, 100],
    [100, 200],
  ]) {
    assert.ok(loudest(0, from, to) > HEARD, `the stream is heard on the left from ${from}`);
    assert.ok(loudest(1, from, to) > HEARD, `the stream is heard on the right from ${from}`);
  }

  for (const [from, to] of [
    [first + 60, first + 260],
    [first + 340, second - 20],
  ]) {
    assert.ok(loudest(0, from, to) < 0.001, `the event is not heard on the left from ${from}`);
    assert.ok(loudest(1, from, to) > HEARD, `the event is heard on the right from ${from}`);
  }

  assert.ok(loudest(0, second + 20, stopped) > HEARD, "the stream is heard again");
  assert.equal(loudest(0, stopped + 40, SECONDS * 1000), 0, "nothing is heard once it stopped");
  assert.equal(loudest(1, stopped + 40, SECONDS * 1000), 0, "nothing is heard once it stopped");
});

console.log("MP3s an AVM1 movie loads: heard");
