// AVM1's Sound.loadSound in node: a server that answers as the test says, a
// device that logs what it is given, and a clock the test moves. What is
// expected is what Flash Player 32's debug projector and adl do with the
// same calls over HTTP.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { prepareMp3 } from "../../../../packages/native/dist/mp3/index.js";
import type {
  FetchProgress,
  FetchRequest,
  FetchResult,
} from "../../../../packages/player/dist/hosts.js";
import type { AudioHost, SoundMix } from "../../../../packages/player/dist/media/audio.js";
import * as w from "../../../swf-writer.ts";
import { play, take } from "./network.ts";

await prepareMp3();

const sound = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../player/sounds/${name}`, import.meta.url)));
/** 11 frames, 287 ms. */
const tone = sound("tone.mp3");
const TONE_MS = 287;
/** A frame's bytes, all of tone's the same or one more. */
const FRAME = 313;
const times = (n: number) =>
  new Uint8Array(Buffer.concat(Array.from({ length: n }, () => Buffer.from(tone))));

/** A request the movie made, answered as the test goes. */
class Asked {
  readonly request: FetchRequest;
  readonly signal: AbortSignal;
  private readonly progress: FetchProgress | undefined;
  private readonly settle: (result: FetchResult) => void;
  private readonly fail: (error: Error) => void;

  constructor(
    request: FetchRequest,
    signal: AbortSignal,
    progress: FetchProgress | undefined,
    settle: (result: FetchResult) => void,
    fail: (error: Error) => void,
  ) {
    this.request = request;
    this.signal = signal;
    this.progress = progress;
    this.settle = settle;
    this.fail = fail;
  }

  open(total: number, status = 200): void {
    this.progress?.open({ status, headers: [] }, total);
  }

  data(bytes: Uint8Array): void {
    this.progress?.data(bytes);
  }

  end(bytes: Uint8Array | null, status = 200): void {
    this.settle({ bytes, status, headers: [] });
  }

  all(bytes: Uint8Array): void {
    this.open(bytes.length);
    this.data(bytes);
    this.end(bytes);
  }

  cut(): void {
    this.fail(new Error("cut"));
  }
}

const show = (m: SoundMix) =>
  `${m.volume} ${m.leftToLeft},${m.leftToRight},${m.rightToLeft},${m.rightToRight}`;

interface Device {
  log: string[];
  /** Whether it is still opening. */
  waiting: boolean;
  blocked: boolean;
  /** The ms each stream was given. */
  given: number[];
}

/** A device by `clock` that logs its plays and stops, and what streams it is given, in ms. */
function deviceOf(clock: { now: number }, streams = true): { device: Device; audio: AudioHost } {
  const device: Device = { log: [], waiting: false, blocked: false, given: [] };
  let ids = 0;
  const audio: AudioHost = {
    get blocked() {
      return device.blocked;
    },
    async decode(source) {
      const length =
        source instanceof Uint8Array
          ? source.length
          : Math.round((source.sampleCount * 1000) / source.sampleRate);
      return {
        durationMs: 0,
        play(start, loops, mix) {
          const id = ids++;
          device.log.push(
            `play ${id}: ${length} from ${Math.round(start)} x${loops} at ${show(mix)}`,
          );
          return {
            stop: () => device.log.push(`stop ${id}`),
            setMix: (m) => device.log.push(`mix ${id} ${show(m)}`),
          };
        },
      };
    },
  };
  if (streams) {
    audio.stream = (mix) => {
      const id = ids++;
      const nth = device.given.push(0) - 1;
      let until = clock.now;
      let finished = false;
      device.log.push(`stream ${id} at ${show(mix)}`);
      return {
        positionMs: 0,
        get waiting() {
          return device.waiting;
        },
        get ended() {
          return finished && clock.now >= until;
        },
        append(channels) {
          assert.equal(channels.length, 2);
          const ms = channels[0].length / 44.1;
          until = Math.max(until, clock.now) + ms;
          device.given[nth] += ms;
        },
        finish() {
          finished = true;
        },
        stop: () => device.log.push(`stop ${id}`),
        setMix: (m) => device.log.push(`mix ${id} ${show(m)}`),
      };
    };
  }

  return { device, audio };
}

/** Helpers every script has: what a Sound tells of itself, and its handlers traced. */
const HEAD = `
function tell(o) { return o.getBytesLoaded() + "/" + o.getBytesTotal() + " at " + o.position + " of " + o.duration; }
function hear(name, o) {
  o.onLoad = function (ok) { trace(name + " onLoad " + ok + " " + arguments.length + " " + tell(o)); };
  o.onID3 = function (ok) { trace(name + " onID3 " + ok + " of " + o.duration); };
  o.onSoundComplete = function () { trace(name + " complete " + tell(o)); };
  return o;
}
`;

/** A movie played on a scripted server, device and clock. */
async function session(
  source: string,
  options: { version?: number; audio?: "streams" | "whole" | "none"; placed?: Uint8Array[] } = {},
) {
  const { version = 8, audio = "streams", placed = [] } = options;
  const clock = { now: 0 };
  const { device, audio: host } = deviceOf(clock, audio === "streams");
  const asked: Asked[] = [];
  const played = await play(
    HEAD + source,
    {
      audio: audio === "none" ? null : host,
      realTime: () => clock.now,
      url: "http://a.example/games/main.swf",
      fetch: (request, signal, progress) =>
        new Promise((resolve, reject) => {
          asked.push(new Asked(request, signal, progress, resolve, reject));
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    },
    version,
    placed,
  );
  const turn = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };
  await turn();
  return {
    asked,
    device,
    played,
    /** What was answered delivered, and `ms` passed in frames of 10 ms: what they traced. */
    async pass(ms: number): Promise<string[]> {
      await turn();
      played.avm1.network();
      for (let left = ms; left > 0; left -= 10) {
        clock.now += Math.min(10, left);
        played.player.tick();
        if (left % 100 === 0) {
          await turn();
        }
      }

      await turn();
      return take(played);
    },
    /** The script's function `name`, called between frames: what it traced. */
    call(name: string): string[] {
      const root = played.avm1.root.avm1;
      assert.ok(root);
      played.avm1.callback(root, name, []);
      return take(played);
    },
    log: () => device.log.splice(0),
  };
}

test("an event sound and a streaming one load, and the streaming one plays by itself", async () => {
  const s = await session(`
    var event = hear("event", new Sound()); var stream = hear("stream", new Sound());
    trace("before " + tell(event));
    trace(event.loadSound("event.mp3", false)); stream.loadSound("sub/stream.mp3", true);
    trace("asked " + tell(event));
    function start() { event.start(0.1, 3); trace("started " + tell(event)); }
    function look() { trace(tell(event) + " | " + tell(stream)); }`);
  assert.deepEqual(take(s.played), [
    "before undefined/undefined at undefined of undefined",
    "undefined",
    "asked 0/undefined at 0 of 0",
  ]);
  // From the main movie's URL, as the content a movie is made of.
  assert.deepEqual(
    s.asked.map(({ request }) => [request.url, request.method, request.purpose]),
    [
      ["http://a.example/games/event.mp3", "GET", "content"],
      ["http://a.example/games/sub/stream.mp3", "GET", "content"],
    ],
  );
  for (const asked of s.asked) {
    asked.all(tone);
  }

  assert.deepEqual(await s.pass(0), [
    `event onLoad true 1 ${tone.length}/${tone.length} at 0 of ${TONE_MS}`,
    `stream onLoad true 1 ${tone.length}/${tone.length} at 0 of ${TONE_MS}`,
  ]);
  await s.pass(100);
  assert.deepEqual(s.log(), ["stream 0 at 1 1,0,0,1"]);
  assert.equal(Math.round(s.device.given[0]), TONE_MS);
  assert.deepEqual(s.call("look"), [
    `${tone.length}/${tone.length} at 0 of ${TONE_MS} | ${tone.length}/${tone.length} at 90 of ${TONE_MS}`,
  ]);
  // It completes once; the event sound plays only once a script starts it, from its offset each time.
  assert.deepEqual(await s.pass(400), [
    `stream complete ${tone.length}/${tone.length} at ${TONE_MS} of ${TONE_MS}`,
  ]);
  assert.deepEqual(s.call("start"), [`started ${tone.length}/${tone.length} at 100 of ${TONE_MS}`]);
  assert.deepEqual(await s.pass(560), []);
  assert.deepEqual(s.log(), ["stop 0", `play 1: ${TONE_MS} from 100 x3 at 1 1,0,0,1`]);
  assert.deepEqual(await s.pass(10), [
    `event complete ${tone.length}/${tone.length} at ${TONE_MS} of ${TONE_MS}`,
  ]);
  assert.deepEqual(await s.pass(500), []);
});

test("a stream plays what has come, waits for _soundbuftime of it once it ran out, and goes on", async () => {
  const s = await session(`
    _root._soundbuftime = 1;
    var s = hear("s", new Sound()); s.loadSound("long.mp3", true); s.start();
    function look() { trace(tell(s)); }
    function seek() { s.start(0.1); }`);
  const long = times(12); // 3448 ms
  const [asked] = s.asked;
  asked.open(long.length);
  asked.data(long.subarray(0, 10 * FRAME));
  // start() asked it to wait for a second of it.
  await s.pass(100);
  assert.deepEqual(s.call("look"), [`${10 * FRAME}/${long.length} at 0 of 235`]);
  asked.data(long.subarray(10 * FRAME, 50 * FRAME));
  await s.pass(500);
  assert.deepEqual(s.call("look"), [`${50 * FRAME}/${long.length} at 490 of 1280`]);
  // It runs out at the end of what came, and has less than a second to go on with, then more.
  await s.pass(1000);
  assert.deepEqual(s.call("look"), [`${50 * FRAME}/${long.length} at 1280 of 1280`]);
  asked.data(long.subarray(50 * FRAME, 60 * FRAME));
  await s.pass(300);
  assert.deepEqual(s.call("look"), [`${60 * FRAME}/${long.length} at 1280 of 1541`]);
  asked.data(long.subarray(60 * FRAME, 100 * FRAME));
  await s.pass(200);
  assert.deepEqual(s.call("look"), [`${100 * FRAME}/${long.length} at 1470 of 2586`]);
  assert.deepEqual(s.log(), ["stream 0 at 1 1,0,0,1"]);
  assert.equal(Math.round(s.device.given[0]), 2586);
  // A start elsewhere, and all of it: no more waiting.
  s.call("seek");
  assert.deepEqual(s.call("look"), [`${100 * FRAME}/${long.length} at 100 of 2586`]);
  asked.data(long.subarray(100 * FRAME));
  asked.end(long);
  assert.deepEqual(await s.pass(3340), [
    `s onLoad true 1 ${long.length}/${long.length} at 100 of 3448`,
  ]);
  assert.deepEqual(await s.pass(20), [`s complete ${long.length}/${long.length} at 3448 of 3448`]);
  assert.deepEqual(s.log(), ["stop 0", "stream 1 at 1 1,0,0,1", "stop 1"]);
});

test("a stream plays at once from its first frames, and runs on through a busy page", async () => {
  const s = await session(`
    var s = hear("s", new Sound()); s.loadSound("long.mp3", true);
    function look() { trace(tell(s)); }`);
  const long = times(12);
  s.asked[0].open(long.length);
  // Too little to tell its frames by, then enough.
  s.asked[0].data(long.subarray(0, 200));
  await s.pass(50);
  assert.deepEqual(s.log(), []);
  s.asked[0].data(long.subarray(200, 20 * FRAME));
  await s.pass(50);
  assert.deepEqual(s.log(), ["stream 0 at 1 1,0,0,1"]);
  assert.deepEqual(s.call("look"), [`${20 * FRAME}/${long.length} at 40 of 496`]);
  s.asked[0].data(long.subarray(20 * FRAME));
  s.asked[0].end(long);
  await s.pass(20);
  // Two seconds ahead of where it plays, no more.
  const given = s.device.given[0];
  assert.ok(given >= 2000 && given < 2100, `given ${given} ms`);
});

test("a load takes the place of one under way, which fails at once and is heard no more", async () => {
  const s = await session(`
    var s = hear("s", new Sound()); s.loadSound("a.mp3", true);
    function next() { trace("next"); s.loadSound("b.mp3", false); trace("asked " + tell(s)); }
    function over() { s.loadSound("c.mp3", true); }`);
  const [first] = s.asked;
  first.open(tone.length);
  first.data(tone.subarray(0, 5 * FRAME));
  await s.pass(50);
  assert.deepEqual(s.call("next"), [
    "next",
    `s onLoad false 1 ${tone.length}/${tone.length} at 40 of 104`,
    "asked 0/undefined at 40 of 0",
  ]);
  assert.equal(first.signal.aborted, true);
  assert.deepEqual(s.log(), ["stream 0 at 1 1,0,0,1", "stop 0"]);
  first.data(tone.subarray(5 * FRAME));
  first.end(tone);
  assert.deepEqual(await s.pass(100), []);
  s.asked[1].all(tone);
  assert.deepEqual(await s.pass(10), [
    `s onLoad true 1 ${tone.length}/${tone.length} at 40 of ${TONE_MS}`,
  ]);
  // One that has loaded goes quietly.
  assert.deepEqual(s.call("over"), []);
  assert.deepEqual(s.log(), []);
});

test("a load asked for inside onLoad(false) gives way to the one that failed it", async () => {
  const s = await session(`
    var s = new Sound(); s.loadSound("a.mp3", true);
    s.onLoad = function (ok) { trace("onLoad " + ok); if (!ok) { s.loadSound("inner.mp3", true); } };
    function next() { s.loadSound("b.mp3", true); }`);
  assert.deepEqual(s.call("next"), ["onLoad false"]);
  assert.deepEqual(
    s.asked.map((a) => [a.request.url.slice(-9), a.signal.aborted]),
    [
      ["mes/a.mp3", true],
      ["inner.mp3", true],
      ["mes/b.mp3", false],
    ],
  );
});

test("a missing file fails, one that is no MP3 loads silent, one cut short is what came", async () => {
  const s = await session(`
    var names = ["gone", "text", "empty", "cut", "refused"]; var all = [];
    for (var i = 0; i < 5; i++) {
      for (var k = 0; k < 2; k++) {
        var o = hear(names[i] + (k ? " stream" : ""), new Sound());
        o.loadSound(names[i], k == 1); all.push(o);
      }
    }
    function start() { for (var i in all) { all[i].start(); } }`);
  assert.equal(s.asked.length, 10);
  const text = new TextEncoder().encode("<html>no sound here, whatever its name says</html>");
  for (const [i, asked] of s.asked.entries()) {
    switch (i >> 1) {
      case 0:
        asked.open(9, 404);
        asked.end(null, 404);
        break;
      case 1:
        asked.all(text);
        break;
      case 2:
        asked.all(new Uint8Array(0));
        break;
      case 3:
        asked.open(tone.length);
        asked.data(tone.subarray(0, 4 * FRAME));
        asked.cut();
        break;
      default:
        asked.cut();
    }
  }

  const lines = (await s.pass(0)).sort();
  const cut = `1 ${4 * FRAME}/${4 * FRAME} at 0 of`;
  assert.deepEqual(lines, [
    `cut onLoad true ${cut} 104`,
    // Its fourth frame lacks a byte or two: an event sound counts it, a stream does not.
    `cut stream onLoad true ${cut} 78`,
    "empty onLoad true 1 0/undefined at 0 of 0",
    "empty stream onLoad true 1 0/undefined at 0 of 0",
    "gone onLoad false 1 0/undefined at 0 of 0",
    "gone stream onLoad false 1 0/undefined at 0 of 0",
    "refused onLoad false 1 0/undefined at 0 of 0",
    "refused stream onLoad false 1 0/undefined at 0 of 0",
    `text onLoad true 1 ${text.length}/${text.length} at 0 of 0`,
    `text stream onLoad true 1 ${text.length}/${text.length} at 0 of 0`,
  ]);
  s.call("start");
  assert.deepEqual((await s.pass(300)).sort(), [
    `cut complete ${4 * FRAME}/${4 * FRAME} at 104 of 104`,
    `cut stream complete ${4 * FRAME}/${4 * FRAME} at 78 of 78`,
  ]);
});

test("a load without a length tells -1 of it until it has all come", async () => {
  const s = await session(`
    var s = hear("s", new Sound()); s.loadSound("a.mp3", true);
    function look() { trace(tell(s)); }`);
  s.asked[0].open(0);
  s.asked[0].data(tone.subarray(0, 5 * FRAME));
  await s.pass(10);
  assert.deepEqual(s.call("look"), ["-1/-1 at 0 of 104"]);
  s.asked[0].data(tone.subarray(5 * FRAME));
  s.asked[0].end(tone);
  assert.deepEqual(await s.pass(0), [
    `s onLoad true 1 ${tone.length}/${tone.length} at 0 of ${TONE_MS}`,
  ]);
});

test("what a Sound loaded takes its own transform and the global one, never its clip's", async () => {
  const s = await session(`
    createEmptyMovieClip("c", 1);
    var s = new Sound(c); var o = new Sound(c); var g = new Sound();
    s.setVolume(40); s.setPan(-100); s.loadSound("a.mp3", true);
    trace(s.getVolume() + " " + s.getPan() + " " + o.getVolume());
    function own() { s.setVolume(50); trace(s.getVolume() + " " + o.getVolume()); }
    function clip() { o.setVolume(10); trace(s.getVolume() + " " + o.getVolume()); }
    function all() { g.setVolume(20); trace(s.getVolume() + " " + g.getVolume()); }
    function turned() { s.setTransform({ll: 0, lr: 100, rr: 0, rl: 0}); }
    function again() { s.loadSound("b.mp3", true); trace(s.getVolume() + " " + s.getPan()); }`);
  assert.deepEqual(take(s.played), ["100 0 40"]);
  const long = times(4);
  s.asked[0].all(long);
  await s.pass(10);
  assert.deepEqual(s.log(), ["stream 0 at 1 1,0,0,1"]);
  assert.deepEqual(s.call("own"), ["50 40"]);
  assert.deepEqual(s.log(), ["mix 0 0.5 1,0,0,1"]);
  assert.deepEqual(s.call("clip"), ["50 10"]);
  assert.deepEqual(s.log(), ["mix 0 0.5 1,0,0,1"]);
  assert.deepEqual(s.call("all"), ["50 20"]);
  assert.deepEqual(s.log(), ["mix 0 0.1 1,0,0,1"]);
  // lr is the right heard on the left.
  s.call("turned");
  assert.deepEqual(s.log(), ["mix 0 0.1 0,0,1,0"]);
  assert.deepEqual(s.call("again"), ["100 0"]);
  s.asked[1].all(long);
  await s.pass(10);
  assert.deepEqual(s.log(), ["stop 0", "stream 1 at 0.2 1,0,0,1"]);
});

test("stop() reaches what the object loaded alone, the global Sound's all, and a clip's removal none", async () => {
  const s = await session(
    `createEmptyMovieClip("c", 1); createEmptyMovieClip("d", 2);
    var a = hear("a", new Sound(c)); var b = hear("b", new Sound(c)); var m = new Sound(c); var g = new Sound();
    a.loadSound("a.mp3", true); b.loadSound("b.mp3", false); m.attachSound("beep"); m.start(0, 99);
    function stopNone() { new Sound(d).stop(); new Sound(c).stop(); }
    function startB() { b.start(); b.start(0.1); }
    function stopA() { a.stop(); }
    function remove() { c.removeMovieClip(); trace("removed " + tell(b)); b.start(); trace(b.getVolume()); }
    function stopB() { b.stop(); }
    function startA() { a.start(1); }
    function stopAll() { g.stop(); trace(tell(a)); }
    function onceMore() { a.start(3.4); }`,
    {
      placed: [
        w.defineSound(2, { rate: 0, samples: 551 }, new Uint8Array(551).fill(128)),
        w.exportAssets([[2, "beep"]]),
      ],
    },
  );
  const long = times(12);
  s.asked[0].all(long);
  s.asked[1].all(tone);
  await s.pass(100);
  assert.deepEqual(s.log(), ["play 0: 100 from 0 x99 at 1 1,0,0,1", "stream 1 at 1 1,0,0,1"]);
  // One that has loaded nothing stops what its clip attached.
  s.call("stopNone");
  assert.deepEqual(s.log(), ["stop 0"]);
  s.call("startB");
  await s.pass(10);
  assert.deepEqual(s.log(), [
    `play 2: ${TONE_MS} from 0 x1 at 1 1,0,0,1`,
    `play 3: ${TONE_MS} from 100 x1 at 1 1,0,0,1`,
  ]);
  s.call("stopA");
  assert.deepEqual(s.log(), ["stop 1"]);
  assert.deepEqual(s.call("remove"), [
    `removed ${tone.length}/${tone.length} at 110 of ${TONE_MS}`,
    "100",
  ]);
  await s.pass(10);
  assert.deepEqual(s.log(), [`play 4: ${TONE_MS} from 0 x1 at 1 1,0,0,1`]);
  s.call("stopB");
  assert.deepEqual(s.log(), ["stop 2", "stop 3", "stop 4"]);
  s.call("startA");
  await s.pass(100);
  assert.deepEqual(s.call("stopAll"), [`${long.length}/${long.length} at 1100 of 3448`]);
  assert.deepEqual(s.log(), ["stream 5 at 1 1,0,0,1", "stop 5"]);
  // None of those stopped completes; one that plays to its end does.
  assert.deepEqual(await s.pass(500), []);
  s.call("onceMore");
  assert.deepEqual(await s.pass(60), [`a complete ${long.length}/${long.length} at 3448 of 3448`]);
});

test("an object that loaded plays that, whatever it attaches, and starts nothing before it has loaded", async () => {
  const s = await session(
    `var s = hear("s", new Sound()); s.loadSound("a.mp3", false); s.start();
    var gone = new Sound(); gone.loadSound("gone.mp3");
    function attach() { s.attachSound("beep"); trace(tell(s)); s.start(); gone.attachSound("beep"); gone.start(); }
    function past() { s.start(9); trace(tell(s)); }`,
    {
      placed: [
        w.defineSound(2, { rate: 0, samples: 551 }, new Uint8Array(551).fill(128)),
        w.exportAssets([[2, "beep"]]),
      ],
    },
  );
  s.asked[0].all(tone);
  s.asked[1].end(null, 404);
  assert.equal((await s.pass(100)).length, 1);
  assert.deepEqual(s.log(), []);
  assert.deepEqual(s.call("attach"), [`${tone.length}/${tone.length} at 0 of ${TONE_MS}`]);
  assert.equal((await s.pass(300)).length, 1);
  assert.deepEqual(s.log(), [`play 0: ${TONE_MS} from 0 x1 at 1 1,0,0,1`]);
  // Past its end there is nothing to play, nor an end to hear of.
  assert.deepEqual(s.call("past"), [`${tone.length}/${tone.length} at ${TONE_MS} of ${TONE_MS}`]);
  assert.deepEqual(await s.pass(200), []);
  assert.deepEqual(
    s.log().filter((line) => line.startsWith("play")),
    [],
  );
});

test("without a device sounds go on by the clock, and one the browser holds joins in where it is", async () => {
  const source = `
    var s = hear("s", new Sound()); s.loadSound("s.mp3", true);
    var e = hear("e", new Sound()); e.loadSound("e.mp3"); 
    function start() { e.start(); }
    function look() { trace(tell(s)); }`;
  const none = await session(source, { audio: "none" });
  none.asked[0].all(tone);
  none.asked[1].all(tone);
  assert.equal((await none.pass(0)).length, 2);
  none.call("start");
  const done = `complete ${tone.length}/${tone.length} at ${TONE_MS} of ${TONE_MS}`;
  assert.deepEqual((await none.pass(310)).sort(), [`e ${done}`, `s ${done}`]);

  const held = await session(source);
  const long = times(12);
  held.device.waiting = true;
  held.asked[0].all(long);
  // A device that opens is waited for: nothing of the sound is lost.
  await held.pass(200);
  assert.deepEqual(held.call("look"), [`${long.length}/${long.length} at 0 of 3448`]);
  held.device.blocked = true;
  await held.pass(1010);
  assert.deepEqual(held.call("look"), [`${long.length}/${long.length} at 1000 of 3448`]);
  assert.equal(held.device.given[0], 0);
  held.device.waiting = false;
  held.device.blocked = false;
  await held.pass(1000);
  assert.equal(Math.round(held.device.given[0]), 3448 - 1010);
});

test("a host that plays whole sounds alone plays a stream once it has all come", async () => {
  const s = await session(
    `var s = hear("s", new Sound()); s.loadSound("a.mp3", true);
    function look() { trace(tell(s)); }`,
    { audio: "whole" },
  );
  s.asked[0].open(tone.length);
  s.asked[0].data(tone.subarray(0, 5 * FRAME));
  await s.pass(100);
  assert.deepEqual(s.call("look"), [`${5 * FRAME}/${tone.length} at 0 of 104`]);
  assert.deepEqual(s.log(), []);
  s.asked[0].data(tone.subarray(5 * FRAME));
  s.asked[0].end(tone);
  assert.equal((await s.pass(100)).length, 1);
  assert.deepEqual(s.log(), [`play 0: ${tone.length} from 0 x1 at 1 1,0,0,1`]);
  assert.equal((await s.pass(300)).length, 1);
});

test("a player destroyed as sounds load and play stops them, and hears no more", async () => {
  const s = await session(`
    var a = hear("a", new Sound()); a.loadSound("a.mp3", true);
    var b = hear("b", new Sound()); b.loadSound("b.mp3", false);
    var c = hear("c", new Sound()); c.loadSound("c.mp3", false);
    function start() { c.start(); }`);
  const long = times(12);
  s.asked[0].open(long.length);
  s.asked[0].data(long.subarray(0, 60 * FRAME));
  s.asked[1].open(tone.length);
  s.asked[2].all(tone);
  assert.equal((await s.pass(50)).length, 1);
  s.call("start");
  await s.pass(10);
  assert.deepEqual(s.log(), ["stream 0 at 1 1,0,0,1", `play 1: ${TONE_MS} from 0 x1 at 1 1,0,0,1`]);
  s.asked[1].data(tone);
  s.played.player.destroy();
  assert.deepEqual(s.log().sort(), ["stop 0", "stop 1"]);
  assert.deepEqual(
    s.asked.map((a) => a.signal.aborted),
    [true, true, false],
  );
  s.asked[0].data(long.subarray(60 * FRAME));
  s.asked[0].end(long);
  s.asked[1].end(tone);
  await new Promise<void>((resolve) => setImmediate(resolve));
  s.played.avm1.network();
  assert.deepEqual(take(s.played), []);
  assert.deepEqual(s.log(), []);
});

/** An ID3v2.3 tag of text frames, and an ID3v1.1. */
const v2 = (frames: [string, string][]) => {
  const body = Buffer.concat(
    frames.flatMap(([id, text]) => {
      const bytes = Buffer.from(`\0${id === "COMM" ? "eng\0" : ""}${text}`, "latin1");
      return [Buffer.from(id), Buffer.from([0, 0, 0, bytes.length, 0, 0]), bytes];
    }),
  );
  return Buffer.concat([Buffer.from("ID3\x03\0\0\0\0"), Buffer.from([0, body.length]), body]);
};
const v1 = Buffer.alloc(128);
v1.write("TAGold title");
v1.write("old artist", 33);
v1.write("1999", 93);
v1[126] = 7;
v1[127] = 12;

test("id3 and onID3: an ID3v2 as a stream's first bytes come, an ID3v1 at the end, each read anew", async () => {
  const s = await session(`
    function id3(o) { var a = []; for (var k in o.id3) { a.push(k + "=" + o.id3[k]); } return typeof o.id3 + " " + a.join(" "); }
    var s = hear("s", new Sound()); var e = hear("e", new Sound());
    trace(id3(s)); s.loadSound("s.mp3", true); e.loadSound("e.mp3");
    function look() { trace(id3(s)); trace(id3(e)); }
    function change() { s.id3.TIT2 = "mine"; trace(s.id3 + " " + s.id3.TIT2 + " " + (s.id3 == s.id3) + " " + (s.id3.COMM instanceof Array)); }
    function again() { s.loadSound("n.mp3", true); trace(typeof s.id3); }`);
  assert.deepEqual(take(s.played), ["undefined "]);
  const tagged = new Uint8Array(
    Buffer.concat([
      v2([
        ["TIT2", "title"],
        ["COMM", "one"],
        ["COMM", "two"],
        ["TPE2", "band"],
      ]),
      tone,
      v1,
    ]),
  );
  for (const asked of s.asked) {
    asked.open(tagged.length);
    asked.data(tagged.subarray(0, 40));
    asked.data(tagged.subarray(40, 1000));
  }

  assert.deepEqual(await s.pass(0), ["s onID3 true of 0"]);
  const newer = "TPE2=band COMM=one,two comment=two TIT2=title songname=title";
  assert.deepEqual(s.call("look"), [`object ${newer}`, "undefined "]);
  for (const asked of s.asked) {
    asked.data(tagged.subarray(1000));
    asked.end(tagged);
  }

  const all = `${tagged.length}/${tagged.length} at 0 of ${TONE_MS}`;
  assert.deepEqual(await s.pass(0), [
    // A stream leaves out a last frame that anything but sound follows, as an ID3v1 tag does.
    "s onID3 true of 261",
    `s onLoad true 1 ${tagged.length}/${tagged.length} at 0 of 261`,
    "e onID3 true of 0",
    `e onLoad true 1 ${all}`,
  ]);
  const both =
    "object TPE2=band COMM=one,two TIT2=title genre=12 track=7 comment=two year=1999 album= artist=old artist songname=title";
  assert.deepEqual(s.call("look"), [both, both]);
  assert.deepEqual(s.call("change"), ["undefined title false true"]);
  assert.deepEqual(s.call("again"), ["undefined"]);
});

test("Sound.prototype has position, duration and id3 from the first sound on, once", async () => {
  const s = await session(`
    function own(o) { var a = []; for (var k in o) { a.push(k); } return a.join(); }
    var mine = new Sound(); mine.position = "mine"; var other = new Sound();
    mine.loadSound(); trace("none " + own(Sound.prototype));
    var nowhere = new Sound("nowhere"); nowhere.loadSound("a.mp3"); trace("nowhere " + own(Sound.prototype) + tell(nowhere));
    mine.loadSound("");
    trace(own(Sound.prototype) + " " + mine.position + " " + mine.duration + " " + other.position);
    other.duration = 5; trace(own(other) + " " + other.duration);
    delete Sound.prototype.duration; other.loadSound("b.mp3");
    trace(own(Sound.prototype) + " " + other.duration + " " + other.getDuration());
    trace(other.checkPolicyFile); other.checkPolicyFile = 1; trace(other.checkPolicyFile + " " + mine.checkPolicyFile);`);
  assert.deepEqual(take(s.played), [
    "none ",
    "nowhere undefined/undefined at undefined of undefined",
    "position,duration,id3 mine 0 undefined",
    // The object's own is not made: the set reached the accessor, which ignores it.
    "position,duration,id3 undefined",
    "position,id3 undefined 0",
    "false",
    "true false",
  ]);
  assert.deepEqual(
    s.asked.map((a) => a.request.url),
    ["http://a.example/games/", "http://a.example/games/b.mp3"],
  );
});

test("a SWF 5 movie has no loadSound, a SWF 6 one has", async () => {
  const source = `var s = new Sound(); s.loadSound("a.mp3", true);
    trace(typeof s.loadSound + " " + typeof s.getBytesLoaded + " " + typeof s.attachSound);`;
  const five = await play(source, { url: "http://a.example/main.swf" }, 5);
  assert.deepEqual(take(five), ["undefined undefined function"]);
  const six = await session(source, { version: 6 });
  assert.deepEqual(take(six.played), ["function function function"]);
  assert.equal(six.asked.length, 1);
});
