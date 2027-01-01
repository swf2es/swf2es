// Streamed timelines catch up with the audio device, retaining their frame
// scripts and events. Native Flash 32 likewise runs overdue stream frames
// back to back after a stall, while ordinary timelines resume at normal pace.
// And while a clip plays a stream the whole player keeps to its rate, whatever
// the stage's: what each test here expects was measured in Flash Player 32's
// projector, with the same SWFs, unless it says otherwise.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { type avm2, avm1 as R } from "@swf2es/runtime";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import { MovieClip } from "../../../../packages/player/dist/display/display.js";
import type { AudioHost, PlayingSound } from "../../../../packages/player/dist/media/audio.js";
import { liveSounds } from "../../../../packages/player/dist/media/sounds.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";

const out = fileURLToPath(new URL("../../out/player-stream-sync/", import.meta.url));
let skip: string | false = false;
try {
  containerEngine();
} catch (error) {
  skip = (error as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const actions = (source: string) =>
  w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]);

/** Ten seconds of silence at 25 fps, either on the root or a nested clip, whose End tag `ended` keeps. */
function movie(nested = false, abc?: Uint8Array, event = false, ended = true): Uint8Array {
  const frames: Uint8Array[] = [];
  if (!event) {
    frames.push(w.soundStreamHead({ rate: 1, samplesPerBlock: 441 }));
  }

  for (let i = 0; i < 250; i++) {
    if (!event) {
      frames.push(w.soundStreamBlock(new Uint8Array(441).fill(128)));
    }

    if (!abc) {
      frames.push(actions("_root.actions++;"));
    }

    frames.push(w.showFrame());
  }

  const tags: Uint8Array[] = [w.fileAttributes(!!abc)];
  if (abc) {
    tags.push(w.doAbc(abc, "StreamRoot"), w.symbolClass([[0, "StreamRoot"]]));
  } else {
    tags.push(actions("var actions=0; var events=0; onEnterFrame=function() { events++; };"));
  }

  if (event) {
    tags.push(w.defineSound(1, { rate: 1, samples: 110250 }, new Uint8Array(110250).fill(128)));
    tags.push(w.startSound(1));
  }

  if (nested) {
    tags.push(w.sprite(10, 250, ended ? [...frames, w.end()] : frames));
    tags.push(w.place({ depth: 1, character: 10, name: "streamer" }));
    for (let i = 0; i < 250; i++) {
      tags.push(w.showFrame());
    }
  } else {
    tags.push(...frames);
  }

  tags.push(w.end());
  return w.swf({ version: 8, width: 20, height: 20, frameRate: 25, frameCount: 250, tags });
}

/** The device clock can advance independently of the host's clock, or be suspended. */
function device() {
  let now = 0;
  let cursor = 0;
  let suspended = false;
  let untold = false;
  const plays: { start: number; playing: PlayingSound }[] = [];
  const audio: AudioHost = {
    async decode(sound) {
      assert.ok(!(sound instanceof Uint8Array));
      const duration = (sound.sampleCount * 1000) / sound.sampleRate;
      return {
        durationMs: duration,
        play(start, _loops, _mix, shape) {
          const began = cursor;
          const at = shape?.atMs ?? 0;
          const length = (shape?.endMs ?? duration) - start;
          let stopped = false;
          const playing: PlayingSound = {
            stop() {
              stopped = true;
            },
            setMix() {},
            get ended() {
              return stopped || at + cursor - began >= length;
            },
            get positionMs() {
              if (untold) {
                return undefined;
              }

              return suspended ? Number.NaN : Math.min(length, at + cursor - began);
            },
          };
          plays.push({ start, playing });
          return playing;
        },
      };
    },
  };

  return {
    audio,
    plays,
    realTime: () => now,
    pass(ms: number, deviceMs = ms) {
      now += ms;
      cursor += deviceMs;
    },
    suspend(value: boolean) {
      suspended = value;
    },
    /** As a host without a cursor. */
    hideCursor() {
      untold = true;
    },
  };
}

/** Whether a clip's stream no longer sounds, or it has none. */
const stopped = (clip: MovieClip): boolean =>
  (clip.stream as { stopped: boolean } | null)?.stopped !== false;

async function settle() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

async function avm1(nested = false, event = false) {
  const clock = device();
  const vm = new Avm1(await createCodegen(wasm), clock);
  const player = new Player(movie(nested, undefined, event), null, vm);
  await player.start();
  await settle();
  const clip = nested ? (player.root.children[0] as MovieClip) : player.root;
  return { clock, vm, player, clip };
}

for (const nested of [false, true]) {
  test(`AVM1 ${nested ? "nested" : "root"} stream keeps up at 10 presentations/s, without losing actions or events`, async (t) => {
    const { clock, player, clip } = await avm1(nested);
    t.mock.method(performance, "now", () => 0);
    let ticks = 0;
    for (let i = 0; i < 80; i++) {
      clock.pass(100);
      const n = player.advance(100, 100);
      assert.ok(n <= 60);
      ticks += n;
      await settle();
    }

    assert.ok(clip.currentFrame >= 200 && clip.currentFrame <= 202, `${clip.currentFrame}`);
    const root = player.root.avm1;
    assert.ok(root);
    assert.equal(R.get(root, "actions", 8), ticks + 1);
    assert.equal(R.get(root, "events", 8), ticks);
    assert.equal(clock.plays.length, 1);
    player.destroy();
  });
}

test("an event sound does not change ordinary timeline pacing", async () => {
  const { clock, player } = await avm1(false, true);
  for (let i = 0; i < 80; i++) {
    clock.pass(100);
    assert.equal(player.advance(100, 100), 1);
  }

  assert.equal(player.root.currentFrame, 81);
  assert.equal(clock.plays.length, 1);
  player.destroy();
});

test("even a stream that has ended catches up in bounded batches without restarting", async () => {
  const { clock, player, clip } = await avm1();
  clock.pass(10000);
  assert.equal(clock.plays[0].playing.ended, true);
  const n = player.advance(10000);
  assert.ok(n > 0 && n <= 60);
  for (let i = 0; i < 3; i++) {
    assert.ok(player.advance(0) <= 60);
  }

  assert.ok(clip.currentFrame > 1 && clip.currentFrame <= 241);
  assert.equal(clock.plays.length, 1);
  player.destroy();
});

test("cheap stream frames keep up even when more than five are needed per presentation", async (t) => {
  const { clock, player, clip } = await avm1();
  t.mock.method(performance, "now", () => 0);
  for (let i = 0; i < 20; i++) {
    clock.pass(250);
    player.advance(250);
  }

  assert.ok(clip.currentFrame >= 125 && clip.currentFrame <= 127, `${clip.currentFrame}`);
  assert.equal(clock.plays.length, 1);
  player.destroy();
});

test("costly stream catch-up yields when its CPU budget is spent", async () => {
  const { clock, player, clip } = await avm1();
  const previous = Object.getOwnPropertyDescriptor(performance, "now");
  let cost = 0;
  Object.defineProperty(performance, "now", { configurable: true, value: () => cost });
  const advance = clip.advance.bind(clip);
  clip.advance = () => {
    cost += 5;
    advance();
  };
  try {
    clock.pass(2000);
    assert.equal(player.advance(2000), 10);
    assert.equal(player.advance(0), 2, "the remaining debt survives for another bounded turn");
  } finally {
    if (previous) {
      Object.defineProperty(performance, "now", previous);
    } else {
      Reflect.deleteProperty(performance, "now");
    }

    player.destroy();
  }
});

test("render lag gives affordable catch-up frames a larger CPU budget", async (t) => {
  const { clock, player, clip } = await avm1();
  let cost = 0;
  t.mock.method(performance, "now", () => cost);
  const advance = clip.advance.bind(clip);
  clip.advance = () => {
    cost += 3;
    advance();
  };
  for (let i = 0; i < 20; i++) {
    clock.pass(250);
    player.advance(250);
  }

  assert.ok(clip.currentFrame >= 125 && clip.currentFrame <= 127, `${clip.currentFrame}`);
  assert.equal(clock.plays.length, 1);
  player.destroy();
});

test("stopping the stream in a catch-up frame cancels the rest of the batch", async () => {
  const { clock, player, clip } = await avm1();
  const frame = clip.advance.bind(clip);
  clip.advance = () => {
    frame();
    clip.playing = false;
  };
  clock.pass(1000);
  assert.equal(player.advance(1000), 1);
  assert.equal(clip.stream, null);
  player.destroy();
});

test("a suspended audio device does not request catch-up for time it has not played", async () => {
  const { clock, player } = await avm1();
  clock.suspend(true);
  clock.pass(5000, 0);
  assert.equal(player.advance(5000), 1);
  clock.suspend(false);
  assert.equal(player.advance(0), 0);
  clock.pass(100);
  assert.ok(player.advance(100) <= 2);
  player.destroy();
});

test("seeking starts a new stream cursor and discards the old catch-up target", async () => {
  const { clock, vm, player, clip } = await avm1();
  clock.pass(4000);
  player.advance(4000);
  vm.timeline(clip).goto(101, true);
  await settle();
  assert.equal(clock.plays.length, 2);
  assert.equal(clock.plays[1].start, 4000);
  assert.equal(player.advance(0), 0);
  clock.pass(80);
  assert.equal(player.advance(80), 2);
  player.destroy();
});

test("a host without a device cursor retains ordinary pacing without restarting an ended stream", async () => {
  const { clock, player } = await avm1();
  Object.defineProperty(clock.plays[0].playing, "positionMs", { value: undefined });
  for (let i = 0; i < 120; i++) {
    clock.pass(100);
    assert.equal(player.advance(100), 1);
  }

  assert.equal(clock.plays[0].playing.ended, true);
  assert.equal(clock.plays.length, 1);
  player.destroy();
});

test("an MP3 stream's gap is silence, and its next block starts it again from its own samples", async (t) => {
  const frames = [w.soundStreamHead({ format: 2, rate: 1, samplesPerBlock: 441 })];
  for (let i = 0; i < 100; i++) {
    if (i < 10 || (i >= 40 && i < 50)) {
      frames.push(w.soundStreamBlock(new Uint8Array([185, 1, 0, 0])));
    }

    frames.push(w.showFrame());
  }

  const clock = device();
  const vm = new Avm1(await createCodegen(wasm), clock);
  const player = new Player(
    w.swf({
      version: 8,
      width: 20,
      height: 20,
      frameRate: 25,
      frameCount: 100,
      tags: [...frames, w.end()],
    }),
    null,
    vm,
  );
  await player.start();
  await settle();
  t.mock.method(performance, "now", () => 0);
  clock.pass(400);
  player.advance(400);
  assert.equal(player.root.currentFrame, 11);
  assert.ok(stopped(player.root), "the stream ends where its blocks do");
  const tick = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      clock.pass(40);
      player.advance(40);
    }
  };
  // No jump past the gap's frames: its silence is the timeline's own, a frame a tick.
  tick(10);
  assert.equal(player.root.currentFrame, 21);
  tick(20);
  assert.equal(player.root.currentFrame, 41);
  // A stream plays once its sound is decoded, a promise's turn later.
  await settle();
  assert.equal(clock.plays.length, 2, "the block after the gap starts the stream again");
  // From the samples its block starts at, not from where the first run left the device.
  assert.equal(clock.plays[1].start, (10 * 441 * 1000) / 11025);
  tick(9);
  assert.equal(player.root.currentFrame, 50);
  assert.ok(!stopped(player.root), "the second run lasts through its last block");
  tick(1);
  assert.ok(stopped(player.root));
  player.destroy();
});

/** An AS3 movie, `movie`'s or of `spec`, that loads `loads` where `loaded`; without a real clock for `realTime` null. */
async function as3(
  nested = false,
  loaded = false,
  ended = true,
  loads = movie(true),
  spec: MovieSpec | null = null,
  realTime?: null,
) {
  const clock = device();
  const compile = compiler(out);
  const abc = compile(
    "StreamRoot",
    `package {
      import flash.display.MovieClip;
      import flash.events.Event;
      public dynamic class StreamRoot extends MovieClip {
        public var events:int = 0;
        public var renders:int = 0;
        public var failFrame:Boolean = false;
        public var failRender:Boolean = false;
        public function StreamRoot() {
          addEventListener(Event.ENTER_FRAME, function(event:Event):void {
            events++; if (stage) stage.invalidate(); if (failFrame) throw new Error("frame");
          });
          addEventListener(Event.RENDER, function(event:Event):void {
            renders++; if (failRender) throw new Error("render");
          });
        }
      }
    }`,
  );
  const host = realTime === null ? { audio: clock.audio } : clock;
  const scripting = new Scripting(await createCodegen(wasm), host);
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  let bytes = loaded ? bare(abc, 1, "StreamRoot", 20, 20) : movie(nested, abc, false, ended);
  if (spec) {
    bytes = movieOf({ ...spec, abc });
  }

  const player = new Player(bytes, scripting);
  player.frameRate = scripting.frameRate = spec?.fps ?? 25;
  await player.start();
  let clip = nested ? (player.root.children[0] as MovieClip) : player.root;
  if (loaded) {
    const rt = scripting.rt;
    const loader = rt.construct(rt.classNamed("flash.display::Loader")) as avm2.AsObject;
    rt.callProperty(player.root.object, rt.publicName("addChild"), loader);
    scripting.loads.requestLoad(loader, loads);
    await scripting.settled();
    player.tick();
    const content = rt.getProperty(loader, rt.publicName("content")) as avm2.AsObject;
    clip = (content.$display as MovieClip).children[0] as MovieClip;
  }

  await settle();
  return { clock, player, clip, scripting, bytes };
}

test("stream catch-up dispatches RENDER only after the last frame", {
  skip,
}, async (t) => {
  const { clock, player, scripting } = await as3();
  t.after(() => player.destroy());
  t.mock.method(performance, "now", () => 0);
  const rt = scripting.rt;
  const get = (name: string) => rt.getProperty(player.root.object, rt.publicName(name)) as number;
  const events = get("events");
  const renders = get("renders");
  clock.pass(800);
  const n = player.advance(800);
  assert.ok(n > 1);
  assert.equal(get("events"), events + n);
  assert.equal(get("renders"), renders + 1);
  assert.equal(scripting.invalidated, false);
  assert.equal(player.advance(0), 0);
  assert.equal(get("renders"), renders + 1);
  player.tick();
  assert.equal(get("renders"), renders + 2, "a standalone tick still presents its frame");
});

test("catch-up still renders once when its CPU budget ends early", {
  skip,
}, async (t) => {
  const { clock, player, scripting } = await as3();
  t.after(() => player.destroy());
  let cost = 0;
  t.mock.method(performance, "now", () => cost);
  const tick = player.tick.bind(player);
  player.tick = (render = true) => {
    cost += 6;
    tick(render);
  };
  clock.pass(800);
  const n = player.advance(800);
  assert.ok(n > 1 && n < 20);
  const rt = scripting.rt;
  assert.equal(rt.getProperty(player.root.object, rt.publicName("events")), n);
  assert.equal(rt.getProperty(player.root.object, rt.publicName("renders")), 1);
});

test("a catch-up frame and its RENDER report both errors in the same call", {
  skip,
}, async (t) => {
  const { clock, player, scripting } = await as3();
  t.after(() => player.destroy());
  t.mock.method(performance, "now", () => 0);
  const rt = scripting.rt;
  rt.setProperty(player.root.object, rt.publicName("failFrame"), true);
  rt.setProperty(player.root.object, rt.publicName("failRender"), true);
  clock.pass(800);
  assert.throws(
    () => player.advance(800),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(
        error.errors.map((e) => rt.toString(e)),
        ["Error: frame", "Error: render"],
      );
      return true;
    },
  );
  assert.equal(rt.getProperty(player.root.object, rt.publicName("renders")), 1);
  rt.setProperty(player.root.object, rt.publicName("failFrame"), false);
  rt.setProperty(player.root.object, rt.publicName("failRender"), false);
  assert.doesNotThrow(() => player.advance(0));
});

for (const [nested, loaded] of [
  [false, false],
  [true, false],
  [true, true],
]) {
  test(`AS3 stream catches up: nested=${nested}, loaded AVM1=${loaded}`, { skip }, async (t) => {
    const { clock, player, clip, scripting } = await as3(nested, loaded);
    t.mock.method(performance, "now", () => 0);
    const rt = scripting.rt;
    const eventsBefore = rt.getProperty(player.root.object, rt.publicName("events")) as number;
    let ticks = 0;
    for (let i = 0; i < 60; i++) {
      clock.pass(100);
      ticks += player.advance(100, 100);
      await settle();
    }

    assert.ok(clip.currentFrame >= 150 && clip.currentFrame <= 152, `${clip.currentFrame}`);
    assert.equal(rt.getProperty(player.root.object, rt.publicName("events")), eventsBefore + ticks);
    assert.equal(clock.plays.length, 1);
    player.destroy();
  });
}

test("an AS3 movie and its clock keep to the stream of an AVM1 movie it loads, and to its own rate once unloaded", {
  skip,
}, async (t) => {
  const { clock, player, clip, scripting } = await as3(true, true);
  t.after(() => player.destroy());
  player.frameRate = scripting.frameRate = 40;
  const rt = scripting.rt;
  const events = () => rt.getProperty(player.root.object, rt.publicName("events")) as number;
  const play = async (seconds: number) => {
    const from = { frame: clip.currentFrame, events: events(), now: scripting.timers.now };
    for (let i = 0; i < seconds * 60; i++) {
      clock.pass(1000 / 60);
      player.advance(1000 / 60);
      await settle();
    }

    return {
      frames: clip.currentFrame - from.frame,
      events: events() - from.events,
      // What an event sound's end and a channel's position go by.
      ms: Math.round(scripting.timers.now - from.now),
    };
  };
  await play(0.2);
  assert.deepEqual(await play(4), { frames: 100, events: 100, ms: 4000 });
  const loader =
    player.root.object && rt.callProperty(player.root.object, rt.publicName("getChildAt"), 0);
  rt.callProperty(loader, rt.publicName("unload"));
  await play(0.2);
  assert.deepEqual(await play(2), { frames: 0, events: 80, ms: 2000 });
});

test("an AS3 stream keeps the frames to its rate whatever stage.frameRate is set to", {
  skip,
}, async (t) => {
  const { clock, player, clip, scripting } = await as3();
  t.mock.method(performance, "now", () => 0);
  const second = () => {
    const from = clip.currentFrame;
    for (let i = 0; i < 60; i++) {
      clock.pass(1000 / 60);
      player.advance(1000 / 60);
    }

    return clip.currentFrame - from;
  };
  assert.equal(second(), 25);
  for (const rate of [60, 10]) {
    player.frameRate = scripting.frameRate = rate;
    assert.equal(second(), 25, `stage.frameRate = ${rate}`);
  }

  assert.equal(clock.plays.length, 1);
  clip.playing = false;
  assert.equal(player.playRate, 10, "stopped, the stage's rate is back");
  player.destroy();
});

// A clip without an End tag stays on its last frame, still playing, as adl
// has it; its stream stops there, as a stopped clip's does (unmeasured).
test("an AS3 clip that stays on its last frame stops its stream", { skip }, async () => {
  const { clock, player, clip } = await as3(true, false, false);
  for (let i = 0; i < 260; i++) {
    clock.pass(40);
    player.advance(40);
  }

  assert.equal(clip.currentFrame, 250);
  assert.ok(clip.playing);
  assert.equal(clip.stream, null);
  player.destroy();
});

test("an ended stream still supplies catch-up without holding an audio channel", {
  skip,
}, async () => {
  const { clock, player, clip, scripting } = await as3();
  clock.pass(10000);
  player.advance(10000);
  assert.ok(clip.stream);
  assert.equal(liveSounds(scripting), 0);
  player.destroy();
});

test("a load begun during stream catch-up holds further frames until its content is ready", {
  skip,
}, async () => {
  const { clock, player, scripting, bytes } = await as3();
  const rt = scripting.rt;
  const loader = rt.construct(rt.classNamed("flash.display::Loader")) as avm2.AsObject;
  const tick = player.tick.bind(player);
  let requested = false;
  player.tick = (render = true) => {
    tick(render);
    if (!requested) {
      requested = true;
      scripting.loads.requestLoad(loader, bytes);
    }
  };
  clock.pass(2000);
  assert.equal(player.advance(2000), 1);
  assert.equal(player.advance(0), 0);
  await scripting.settled();
  assert.equal(player.advance(40), 1, "the ready content gets its own resume frame");
  assert.ok(player.advance(0) > 1, "the old stream can catch up again after the load's frame");
  player.destroy();
});

/** One of a movie's streams: blocks of 11025 Hz silence, a frame each, on frames `from` to `to` of 1000. */
interface StreamSpec {
  fps: number;
  from?: number;
  to?: number;
  /** Frames from the first to the last of these have none. */
  gap?: [number, number];
  /** The samples its head says a block has; its blocks' by default. */
  head?: number;
  frames?: number;
}

function streamed(
  frames: number,
  stream: StreamSpec | null,
  each: (frame: number) => Uint8Array[],
) {
  const tags: Uint8Array[] = [];
  const samples = stream ? Math.round(11025 / stream.fps) : 0;
  if (stream) {
    tags.push(w.soundStreamHead({ rate: 1, samplesPerBlock: stream.head ?? samples }));
  }

  for (let frame = 1; frame <= frames; frame++) {
    tags.push(...each(frame));
    const [off, on] = stream?.gap ?? [0, 0];
    const within = frame < off || frame > on;
    if (stream && frame >= (stream.from ?? 1) && frame <= (stream.to ?? frames) && within) {
      tags.push(w.soundStreamBlock(new Uint8Array(samples).fill(128)));
    }

    tags.push(w.showFrame());
  }

  return tags;
}

interface MovieSpec {
  /** The header's rate. */
  fps: number;
  root?: StreamSpec | null;
  /** Clips a, b, ..., on the root from frame 1, or `at`, until `until`. */
  clips?: (StreamSpec & { at?: number; until?: number })[];
  frames?: number;
  script?: string;
  /** Its AS3, whose class `main` is the root's. */
  abc?: Uint8Array;
  main?: string;
}

function movieOf(spec: MovieSpec) {
  const { fps, root = null, clips = [], frames = 1000, script: source, abc } = spec;
  const { main = "StreamRoot" } = spec;
  const tags: Uint8Array[] = [w.fileAttributes(!!abc)];
  clips.forEach((clip, i) => {
    const length = clip.frames ?? 1000;
    tags.push(w.sprite(i + 1, length, [...streamed(length, clip, () => []), w.end()]));
  });
  if (abc) {
    tags.push(w.doAbc(abc, main), w.symbolClass([[0, main]]));
  }

  const placed = (frame: number) =>
    clips.flatMap((clip, i) => {
      const depth = i + 1;
      if (frame === (clip.at ?? 1)) {
        return [w.place({ depth, character: depth, name: "abc"[i] })];
      }

      return frame === clip.until ? [w.remove(depth)] : [];
    });
  tags.push(...(source ? [actions(source)] : []), ...streamed(frames, root, placed), w.end());
  return w.swf({ version: 8, width: 20, height: 20, frameRate: fps, frameCount: frames, tags });
}

/** A movie in AVM1 at a display of 60 Hz: its clips' frames, and a second of it at a time. */
async function playing(spec: MovieSpec, device_ = device()) {
  const vm = new Avm1(await createCodegen(wasm), device_);
  const player = new Player(movieOf(spec), null, vm);
  await player.start();
  await settle();
  return { ...driven(player, device_), vm };
}

function driven(player: Player, clock: ReturnType<typeof device>) {
  const clip = (name: string) =>
    player.root.children.find((c): c is MovieClip => c instanceof MovieClip && c.name === name);
  return {
    clock,
    player,
    clip,
    /** Plays `seconds`, and tells how many frames a second the root and the clips named went on by. */
    async pace(seconds: number, ...names: string[]): Promise<number[]> {
      const clips = [player.root, ...names.map((name) => clip(name) as MovieClip)];
      const from = clips.map((c) => c.currentFrame);
      for (let i = 0; i < seconds * 60; i++) {
        clock.pass(1000 / 60);
        player.advance(1000 / 60);
        await settle();
      }

      return clips.map((c, i) => Math.round((c.currentFrame - from[i]) / seconds));
    },
  };
}

for (const fps of [40, 25, 20]) {
  test(`the whole player keeps to a stream of 25 fps on a stage of ${fps}`, async () => {
    const { player, pace } = await playing({
      fps,
      clips: [{ fps: 25 }, { fps: 25, from: 1001 }],
      script: "var n = 0; onEnterFrame = function () { n++; };",
    });
    // The clip with the stream, the one without, the root and its script alike.
    assert.deepEqual(await pace(4, "a", "b"), [25, 25, 25]);
    const root = player.root.avm1;
    assert.ok(root);
    assert.equal(R.get(root, "n", 8), player.root.currentFrame - 1);
    assert.equal(player.frameRate, fps, "the stage's own rate is as it was");
    player.destroy();
  });
}

test("a stream's frames are as even as a movie's of its own rate", async () => {
  const gaps = async (spec: MovieSpec) => {
    const { clock, player } = await playing(spec);
    const played: number[] = [];
    for (let i = 0; i < 600; i++) {
      clock.pass(1000 / 60);
      played.push(player.advance(1000 / 60));
    }

    player.destroy();
    return played.join("");
  };
  assert.equal(await gaps({ fps: 40, root: { fps: 25 } }), await gaps({ fps: 25, root: null }));
});

test("a movie whose stream is of its stage's rate paces as one without, drift and jitter alike", async () => {
  // The device's clock runs 0.1% slow, as no real one does, and the display's calls jitter.
  const run = async (root: StreamSpec | null) => {
    const { clock, player } = await playing({ fps: 24, root });
    const played: number[] = [];
    let seed = 1;
    for (let i = 0; i < 2000; i++) {
      seed = (seed * 48271) % 2147483647;
      const ms = 1000 / 60 + (seed / 2147483647 - 0.5) * 6;
      clock.pass(ms, ms * 0.999);
      played.push(player.advance(ms, 2));
    }

    player.destroy();
    return played.join("");
  };
  // A head of 459 samples, which 459.375 was rounded to, is 24 frames a second, not 24.02.
  assert.equal(await run({ fps: 24, head: 459 }), await run(null));
});

for (const [name, prepare] of [
  ["that tells no cursor", (clock) => clock.hideCursor()],
  ["the browser holds until a click", (clock) => clock.suspend(true)],
  [
    "whose decode never comes",
    (clock) => {
      clock.audio.decode = () => new Promise(() => {});
    },
  ],
  [
    "that cannot decode it",
    (clock) => {
      clock.audio.decode = () => Promise.reject(new Error("no such format"));
    },
  ],
] as [string, (clock: ReturnType<typeof device>) => void][]) {
  // Flash's device always runs: what matters here is that nothing waits for one that does not.
  test(`a stream on a device ${name} keeps its rate by the player's time`, async () => {
    const clock = device();
    prepare(clock);
    const { player, pace } = await playing({ fps: 40, root: { fps: 25 } }, clock);
    assert.deepEqual(await pace(4), [25]);
    player.destroy();
  });
}

test("without a device a stream leaves the stage its rate, as in Flash without one", async () => {
  const clock = device();
  const { player, pace } = await playing({ fps: 40, root: { fps: 25 } }, {
    ...clock,
    audio: null,
  } as unknown as ReturnType<typeof device>);
  assert.deepEqual(await pace(4), [40]);
  player.destroy();
});

test("the rate is the head's samples a block, whatever the blocks hold, and the SWF's where it says none", async () => {
  for (const [head, rate] of [
    [220, 11025 / 220],
    [882, 12.5],
    // 40 frames a second are 275.6 samples each.
    [275, 40],
    [279, 11025 / 279],
    // Flash stays on the second frame for good here.
    [0, 40],
    // And gives this one up after a burst of ten frames.
    [1, 40],
  ]) {
    const { player, pace } = await playing({ fps: 40, root: { fps: 25, head } });
    assert.deepEqual(await pace(4), [Math.round(rate)], `a head of ${head}`);
    assert.equal(player.playRate, rate);
    player.destroy();
  }
});

test("a head without blocks paces nothing, and one whose blocks come later paces from the first", async () => {
  const none = await playing({ fps: 40, root: { fps: 25, from: 1001 } });
  assert.deepEqual(await none.pace(2), [40]);
  none.player.destroy();

  const late = await playing({ fps: 40, root: { fps: 25, from: 81 } });
  assert.deepEqual(await late.pace(2), [40]);
  assert.deepEqual(await late.pace(2), [25]);
  late.player.destroy();
});

test("a stream paces on past its last block and over a gap, until its clip stops", async () => {
  const { player, pace, clip } = await playing({
    fps: 40,
    clips: [{ fps: 25, to: 25 }],
  });
  const a = clip("a");
  assert.ok(a);
  assert.deepEqual(await pace(4, "a"), [25, 25]);
  assert.ok(stopped(a));
  a.playing = false;
  assert.deepEqual(await pace(2), [40]);
  a.playing = true;
  assert.deepEqual(await pace(1), [40], "no block of its is left to start it again");
  player.destroy();
});

test("a stream that is over paces no more once its clip is gone, and does not hold it", async () => {
  const { player, pace, clip } = await playing({
    fps: 40,
    clips: [{ fps: 25, to: 25, until: 51 }],
  });
  const stream = clip("a")?.stream as { clip: unknown; owner: unknown };
  assert.deepEqual(await pace(2.2), [25]);
  assert.equal(clip("a"), undefined);
  assert.ok(stream.clip === null && stream.owner === null);
  assert.deepEqual(await pace(1), [40]);
  player.destroy();
});

test("a stream paces again after a stop, a goto and a loop, and no more once its clip is gone", async () => {
  const { clock, vm, player, pace, clip } = await playing({
    fps: 40,
    clips: [{ fps: 25, frames: 50, until: 400 }],
  });
  const a = clip("a");
  assert.ok(a);
  // The fourth second and a bit has it loop twice.
  assert.deepEqual(await pace(5), [25]);
  assert.equal(clock.plays.length, 3);
  a.playing = false;
  assert.deepEqual(await pace(1), [40]);
  a.playing = true;
  assert.deepEqual(await pace(1), [25]);
  vm.timeline(a).goto(10, true);
  assert.deepEqual(await pace(1), [25]);
  while (player.root.currentFrame < 400) {
    await pace(0.1);
  }

  assert.equal(clip("a"), undefined);
  assert.deepEqual(await pace(1), [40]);
  player.destroy();
});

test("of two streams the last started paces the player; the slower of the others waits, the faster lags and catches up", async () => {
  const { player, pace } = await playing({
    fps: 40,
    clips: [{ fps: 25 }, { fps: 15, at: 51, until: 81 }],
  });
  assert.deepEqual(await pace(2, "a"), [25, 25]);
  // 15 frames a second while b, the last to start, plays its 30.
  await pace(0.2);
  assert.deepEqual(await pace(1, "a", "b"), [15, 15, 15]);
  await pace(0.8);
  // Then a's frames run until they are where its sound is: 4 s in, and a tenth.
  await pace(0.3);
  assert.ok(Math.abs(player.root.currentFrame - 4.3 * 25) <= 2, `${player.root.currentFrame}`);
  assert.deepEqual(await pace(1, "a"), [25, 25]);
  player.destroy();

  const slow = await playing({ fps: 40, clips: [{ fps: 15 }, { fps: 25, at: 16 }] });
  await slow.pace(1.1);
  assert.deepEqual(await slow.pace(4, "a", "b"), [25, 15, 25], "b's rate, but a waits for its own");
  slow.player.destroy();
});

test("of two streams of the main SWF's first frame, the clip made first paces the player", async () => {
  for (const [a, b] of [
    [25, 15],
    [15, 25],
  ]) {
    const { player, pace } = await playing({ fps: 40, clips: [{ fps: a }, { fps: b }] });
    assert.deepEqual(await pace(4, "a", "b"), [a, a, Math.min(a, b)]);
    player.destroy();
  }
});

// Who starts last, as Flash Player 32 has it: clips play on newest first, then the root, and what a
// frame places starts as it is placed. An AS3 root whose own stream starts as it places a clip with
// one is the exception: Flash starts the root's last there too, here the clip's.
for (const [name, rate, spec] of [
  [
    "two clips' blocks",
    25,
    {
      clips: [
        { fps: 25, from: 30 },
        { fps: 15, from: 30 },
      ],
    },
  ],
  [
    "the root's and a clip's blocks",
    25,
    { root: { fps: 25, from: 30 }, clips: [{ fps: 15, from: 30 }] },
  ],
  [
    "two clips placed",
    15,
    {
      clips: [
        { fps: 25, at: 30 },
        { fps: 15, at: 30 },
      ],
    },
  ],
  [
    "a clip's blocks and a clip placed",
    15,
    {
      clips: [
        { fps: 25, from: 30 },
        { fps: 15, at: 30 },
      ],
    },
  ],
  [
    "a clip of the first frame and one placed on the second",
    15,
    { clips: [{ fps: 25 }, { fps: 15, at: 2 }] },
  ],
] as [string, number, Omit<MovieSpec, "fps">][]) {
  test(`of two streams a later frame starts, the last does the pacing: ${name}`, async () => {
    const { player, pace } = await playing({ fps: 40, ...spec });
    await pace(1);
    assert.equal(player.playRate, rate);
    player.destroy();
  });

  test(`and in AS3: ${name}`, { skip }, async () => {
    const { player, clock } = await as3(false, false, true, undefined, { fps: 40, ...spec });
    await driven(player, clock).pace(1);
    assert.equal(player.playRate, rate);
    player.destroy();
  });
}

test("a clip far slower than the stream that paces the player paces it again after", async () => {
  const { player, pace, clip } = await playing({
    fps: 40,
    clips: [{ fps: 5 }, { fps: 50, at: 6, until: 106 }],
  });
  await pace(1.2);
  assert.deepEqual(await pace(1, "a", "b"), [50, 5, 50]);
  while (clip("b")) {
    await pace(1 / 60);
  }

  assert.equal(player.playRate, 5, "as soon as the other goes");
  const [root, a] = await pace(2, "a");
  assert.ok(root === a && root <= 6, `${root} and ${a}`);
  player.destroy();
});

test("an AS3 clip waits for its stream at the rate of another, not at the stage's", {
  skip,
}, async () => {
  const { player, clock } = await as3(false, false, true, undefined, {
    fps: 20,
    clips: [{ fps: 25 }, { fps: 50, at: 16 }],
  });
  const { pace } = driven(player, clock);
  await pace(1);
  const names = player.root.children.map((c) => (c as MovieClip).name ?? "");
  assert.deepEqual(await pace(2, ...names), [50, 25, 50]);
  player.destroy();
});

test("of an AS3 movie's stream and that of an AVM1 movie it loads, the last to start paces both", {
  skip,
}, async () => {
  const { player, clock, clip } = await as3(false, true, true, undefined, {
    fps: 20,
    root: { fps: 50 },
  });
  const { pace } = driven(player, clock);
  assert.equal(player.playRate, 25, "the loaded movie's, which started after the root's");
  player.root.playing = false;
  await pace(0.2);
  player.root.playing = true;
  await pace(0.2);
  assert.equal(Math.round(player.playRate), 50, "the root's, started again");
  const from = clip.currentFrame;
  assert.deepEqual(await pace(2), [50]);
  const frames = clip.currentFrame - from;
  assert.ok(Math.abs(frames - 50) <= 1, `the loaded clip waits for its own: ${frames}`);
  player.destroy();
});

test("a frame clock moves by the stream's frames from the one it starts on to the one its clip stops on", async () => {
  const vm = new Avm1(await createCodegen(wasm), { audio: device().audio, realTime: null });
  const source = "onEnterFrame = function () { if (_currentframe == 8) { stop(); } };";
  const spec = { fps: 50, root: { fps: 25, from: 4 }, script: source };
  const player = new Player(movieOf(spec), null, vm);
  await player.start();
  const lasted: number[] = [];
  for (let frame = 2; frame <= 10; frame++) {
    const from = vm.timers.now();
    player.tick();
    lasted.push(vm.timers.now() - from);
  }

  // Frames 2 and 3 take the stage's 20 ms, 4 to 7 the stream's 40, and 8 the stage's again.
  assert.deepEqual(lasted, [20, 20, 40, 40, 40, 40, 20, 20, 20]);
  player.destroy();
});

test("and in AS3, whose clock moves as the next frame begins", { skip }, async () => {
  const spec = { fps: 50, root: { fps: 25, from: 4 } };
  const { player, scripting } = await as3(false, false, true, undefined, spec, null);
  const lasted: number[] = [];
  for (let frame = 1; frame <= 9; frame++) {
    const from = scripting.timers.now;
    player.tick();
    lasted.push(scripting.timers.now - from);
    player.root.playing &&= player.root.currentFrame < 8;
  }

  assert.deepEqual(lasted, [20, 20, 20, 40, 40, 40, 40, 20, 20]);
  player.destroy();
});

for (const [name, source] of [
  ["stopAllSounds", "stopAllSounds();"],
  ["the global Sound's stop", "var g = new Sound(); g.stop();"],
]) {
  test(`${name} in the main SWF's first frame leaves its streams, which Flash has yet to start`, async () => {
    for (const spec of [{ root: { fps: 25 } }, { clips: [{ fps: 25 }] }]) {
      const { clock, player, pace } = await playing({ fps: 40, ...spec, script: source });
      assert.deepEqual(await pace(2), [25]);
      assert.deepEqual(
        clock.plays.map(({ playing }) => playing.ended),
        [false],
      );
      player.destroy();
      assert.ok(clock.plays[0].playing.ended, "but the player's end stops them");
    }
  });
}

test("stopAllSounds in the first frame stops an event sound", async () => {
  const clock = device();
  const vm = new Avm1(await createCodegen(wasm), clock);
  const sound = new Uint8Array(110250).fill(128);
  const tags = [
    w.defineSound(1, { rate: 1, samples: 110250 }, sound),
    w.startSound(1),
    actions("stopAllSounds();"),
    w.showFrame(),
    w.end(),
  ];
  const size = { version: 8, width: 20, height: 20, frameRate: 25, frameCount: 1 };
  const player = new Player(w.swf({ ...size, tags }), null, vm);
  await player.start();
  await settle();
  assert.ok(clock.plays.every(({ playing }) => playing.ended));
  player.destroy();
});

test("SoundMixer.stopAll in the main SWF's first frame leaves its streams", { skip }, async () => {
  const compile = compiler(out);
  for (const [name, body] of [
    ["StopsAsMade", "SoundMixer.stopAll();"],
    ["StopsInFrame", "addFrameScript(0, function():void { SoundMixer.stopAll(); });"],
  ]) {
    const abc = compile(
      name,
      `package {
        import flash.display.MovieClip;
        import flash.media.SoundMixer;
        public dynamic class ${name} extends MovieClip {
          public function ${name}() { ${body} }
        }
      }`,
    );
    const clock = device();
    const scripting = new Scripting(await createCodegen(wasm), clock);
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(movieOf({ fps: 40, root: { fps: 25 }, abc, main: name }), scripting);
    await player.start();
    await settle();
    assert.deepEqual(await driven(player, clock).pace(2), [25], name);
    assert.equal(clock.plays.length, 1);
    player.destroy();
    assert.ok(clock.plays[0].playing.ended);
  }
});

test("stopAllSounds in the first frame of a movie an AS3 one loads silences its stream", {
  skip,
}, async () => {
  const content = movieOf({ fps: 25, clips: [{ fps: 25 }], script: "stopAllSounds();" });
  const { player, clock, clip, scripting } = await as3(false, true, true, content);
  player.frameRate = scripting.frameRate = 30;
  // Its actions run in the frame after the one it comes in.
  await driven(player, clock).pace(0.2);
  assert.ok(clock.plays.every(({ playing }) => playing.ended));
  assert.ok(clip.playing && clip.currentFrame > 2);
  assert.equal(player.playRate, 30);
  player.destroy();
});

test("stopAllSounds in a gap of a stream silences the blocks after it", async () => {
  const { clock, player, pace } = await playing({
    fps: 40,
    root: { fps: 25, gap: [26, 50] },
    script: "onEnterFrame = function () { if (_currentframe == 40) { stopAllSounds(); } };",
  });
  await pace(1.8);
  assert.deepEqual(await pace(2), [40]);
  assert.ok(player.root.currentFrame > 60);
  assert.equal(clock.plays.length, 1);
  player.destroy();
});

test("stopAllSounds silences a stream until its clip loops, and gives the stage its rate back", async () => {
  const { clock, player, pace } = await playing({
    fps: 40,
    root: { fps: 25 },
    frames: 120,
    script: "onEnterFrame = function () { if (_currentframe == 50) { stopAllSounds(); } };",
  });
  await pace(2.1);
  assert.ok(stopped(player.root));
  assert.deepEqual(await pace(1), [40]);
  assert.equal(clock.plays.length, 1, "no block after it starts the stream again");
  await pace(1);
  assert.equal(clock.plays.length, 2, "the loop's first does");
  assert.equal(player.playRate, 25);
  player.destroy();
});

test("a Sound of a clip stops its sounds, not its stream", async () => {
  const { clock, player, pace } = await playing({
    fps: 40,
    root: { fps: 25 },
    script:
      "onEnterFrame = function () { if (_currentframe == 50) { var s = new Sound(_root); s.stop(); } };",
  });
  assert.deepEqual(await pace(4), [25]);
  assert.ok(!stopped(player.root));
  assert.equal(clock.plays.length, 1);
  player.destroy();
});
