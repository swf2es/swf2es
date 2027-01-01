// AVM1 movies an AS3 Loader holds, with the player around them: one mixer
// for both VMs' sounds, the frame an unloaded movie still plays or the
// unload handlers it runs instead, one stage and quality, and the URL its
// SharedObjects are kept under. The host is scripts/LoadedAvm1Lifecycle.as,
// the movies tests/avm1-lifecycle.ts. What each test expects was measured in
// Flash Player 32 (adl, and the Windows debug projector for the stage, the
// unload handlers and SharedObjects over HTTP) with probes that do the same.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../oracle/oracle.ts";
import type { FullScreenHost } from "../../../../packages/player/dist/index.js";
import type { AudioHost } from "../../../../packages/player/dist/media/audio.js";
import type { MediaCodecs } from "../../../../packages/player/dist/media/codecs.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import {
  fullScreenMovie,
  scrollMovie,
  sendingMovie,
  sharedMovie,
  soundMovie,
  stageMovie,
  streamMovie,
  timerMovie,
  unloadMovie,
} from "../../../avm1-lifecycle.ts";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import { scriptTag, streamFile } from "../../../stream-media.ts";
import { CODED, LateCodecs } from "../media/stream/late-codecs.ts";

const out = fileURLToPath(new URL("../../out/loaded-avm1-lifecycle/", import.meta.url));
let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/** A device that plays nothing: every sound holds a channel until stopped. */
const audio: AudioHost = {
  async decode() {
    return {
      durationMs: 1000,
      play: () => ({ stop() {}, setMix() {} }),
    };
  },
};

/** What a movie's NetStreams play. */
const STREAMS: Record<string, Uint8Array> = {
  "stream.flv": streamFile({ video: 9000, sound: 9000 }),
  "silent.flv": streamFile({ video: 9000, more: [{ time: 500, tag: scriptTag(500, "onCue") }] }),
};

async function play(
  movie: Uint8Array,
  url = "http://example.test/swf/main.swf",
  realTime: (() => number) | null = null,
  fullScreen: FullScreenHost | null = null,
  device = audio,
  codecs: MediaCodecs | null = null,
) {
  const lines: string[] = [];
  const files = codecs ? { ...STREAMS, "stream.flv": CODED } : STREAMS;
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime,
    url,
    audio: device,
    codecs,
    fullScreen,
    fetch: async (request) => ({
      bytes: files[request.url.split("/").at(-1) as string] ?? movie,
      status: 200,
      headers: [],
    }),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(
    bare(compiler(out)("LoadedAvm1Lifecycle"), 1, "LoadedAvm1Lifecycle", 200, 150),
    scripting,
  );
  await player.start();
  const host = player.root.object;
  const control = (command: string) =>
    scripting.rt.callProperty(host, scripting.rt.publicName("control"), command);
  const later = (type: "enterFrame" | "exitFrame", commands: string) =>
    scripting.rt.callProperty(host, scripting.rt.publicName("later"), type, commands);
  const tick = async () => {
    await scripting.settled();
    player.tick();
  };
  let seen = 0;
  /** Frames played until `line` comes, after the last it waited for. */
  const until = async (line: string) => {
    for (let i = 0; i < 40 && lines.indexOf(line, seen) < 0; i++) {
      await tick();
    }

    const at = lines.indexOf(line, seen);
    assert.ok(at >= 0, `no ${line}`);
    seen = at + 1;
  };
  return { player, scripting, lines, control, later, tick, until };
}

test("a loaded movie's clips are scrolled as the AS3 player renders", { skip }, async () => {
  const p = await play(scrollMovie());
  try {
    p.control("load");
    await p.until("avm1:scroll set 50");
    await p.until("avm1:scroll 15 (x=20, y=10, w=15, h=12)");
  } finally {
    p.player.destroy();
  }
});

test("a loaded movie's short timers fire between the player's frames, one once a call", {
  skip,
}, async () => {
  let now = 0;
  const p = await play(timerMovie(), undefined, () => now);
  try {
    p.control("load");
    const counts: number[] = [];
    for (let i = 0; i < 160; i++) {
      await p.scripting.settled();
      const before = p.lines.length;
      now += 1000 / 60;
      p.player.advance(1000 / 60);
      counts.push(p.lines.slice(before).filter((line) => line === "t").length);
    }

    // Flash's 60 a second, not one a frame.
    assert.match(counts.slice(-120).join(""), /^1{120}$/);
  } finally {
    p.player.destroy();
  }
});

test("a loaded movie's sounds play under SoundMixer: one transform, one stop, 32 channels", {
  skip,
}, async () => {
  const p = await play(soundMovie());
  try {
    // Kept in hundredths, which the movie reads as whole percents.
    p.control("setMixer 0.333 0.25");
    p.control("load");
    await p.until("avm1:g 33 14 86 0 0 111");
    await p.until("avm1:setVolume 33 14 86 0 0 111");
    p.control("mixer");
    await p.until("avm1:setPan 33 -50 100 0 0 50");
    p.control("mixer");
    await p.until("avm1:setTransform 33 40 60 20 10 70");
    p.control("mixer");
    await p.until("avm1:setVolume 250 40 60 20 10 70");
    p.control("mixer");
    // An AS3 pan past 1 leaves a right to right of NaN, which Flash keeps as -2^31.
    p.control("setMixer 1.7 -2");
    p.control("mixer");
    await p.until("avm1:g 170 -73 173 0 0 -2147483648");
    p.control("setMixer 1 0");

    // The movie's 32 sounds leave AS3 none, until its global Sound stops them.
    await p.until("avm1:started");
    p.control("play");
    await p.until("avm1:stop");
    p.control("play");
    p.control("position");
    // The global Sound's stop, and stopAllSounds, stop AS3's channels too.
    await p.until("avm1:started");
    await p.until("avm1:stopAllSounds");
    p.control("position");
    await p.tick();
    p.control("position");
    // And SoundMixer.stopAll stops the movie's.
    await p.until("avm1:started");
    p.control("play");
    p.control("stopAll");
    p.control("play");
    assert.deepEqual(p.lines, [
      "avm1:g 33 14 86 0 0 111",
      "avm1:setVolume 33 14 86 0 0 111",
      "as3:mixer 0.33 0.86 0 0 1.11",
      "avm1:setPan 33 -50 100 0 0 50",
      "as3:mixer 0.33 1 0 0 0.5",
      // lr is right to left, rl left to right.
      "avm1:setTransform 33 40 60 20 10 70",
      "as3:mixer 0.33 0.6 0.1 0.2 0.7",
      "avm1:setVolume 250 40 60 20 10 70",
      "as3:mixer 2.5 0.6 0.1 0.2 0.7",
      "as3:mixer 1.7 1.73 0 0 -21474836.48",
      "avm1:g 170 -73 173 0 0 -2147483648",
      "avm1:started",
      "as3:play null",
      "avm1:stop",
      "as3:play channel",
      "as3:position on",
      "avm1:started",
      "avm1:stopAllSounds",
      "as3:position on",
      "as3:position stopped",
      "avm1:started",
      "as3:play null",
      "as3:play channel",
    ]);
  } finally {
    p.player.destroy();
  }
});

test("a loaded movie's stream plays between the player's frames under SoundMixer, until its unload", {
  skip,
}, async () => {
  for (const command of ["unloadAndStop", "unload"]) {
    let now = 0;
    const log: string[] = [];
    const device: AudioHost = {
      ...audio,
      stream(mix) {
        log.push(`volume ${mix.volume}`);
        return {
          positionMs: 0,
          append() {},
          finish() {},
          stop: () => log.push("stop"),
          setMix: (mix) => log.push(`volume ${mix.volume}`),
        };
      },
    };
    const p = await play(streamMovie(), undefined, () => now, null, device);
    /** A call of advance too short for a frame. */
    const between = async () => {
      await p.scripting.settled();
      now += 1;
      assert.equal(p.player.advance(1), 0);
    };
    try {
      p.control("load");
      await p.until("avm1:asked");
      assert.deepEqual(p.lines.splice(0), ["avm1:asked"]);
      for (let i = 0; i < 4; i++) {
        await between();
      }

      assert.deepEqual(p.lines, [
        "avm1:NetStream.Play.Start",
        "avm1:NetStream.Buffer.Full",
        "avm1:width 16",
      ]);
      p.control("setMixer 0.5 0");
      assert.deepEqual(log, ["volume 1", "volume 0.5", "volume 0.25"]);
      if (command === "unload") {
        p.control(command);
      } else {
        // The movie plays that frame, and its streams tell nothing more in it.
        p.later("enterFrame", command);
        await p.scripting.settled();
        now += 600;
      }

      await p.tick();
      assert.equal(log.at(-1), "stop", command);
      assert.ok(!p.lines.includes("avm1:cue"), command);
    } finally {
      p.player.destroy();
    }
  }
});

test("a loaded movie's stream decodes H.264 with what the player is given", { skip }, async () => {
  const kit = new LateCodecs();
  const p = await play(streamMovie(), undefined, null, null, undefined, kit.codecs);
  try {
    p.control("load");
    await p.until("avm1:NetStream.Play.Stop");
    const pictures = kit.decoded.filter((n) => n < 100);
    assert.deepEqual(pictures, [0, 1, 2, 3, 4, 5, 6, 7]);
  } finally {
    p.player.destroy();
  }
});

/** The lines but the interval's, which logs while the movie runs. */
const framed = (lines: string[]) => lines.filter((line) => line !== "avm1:interval");

test("a movie unloadAndStop takes before its frame plays it, its sounds and interval stopped", {
  skip,
}, async () => {
  const p = await play(unloadMovie(true));
  try {
    p.control("load");
    await p.until("avm1:ef 3");
    p.lines.splice(0);
    p.later("enterFrame", "unloadAndStop;play;connect lifecycle");
    await p.tick();
    await p.tick();
    p.control("connect lifecycle");
    // Its LocalConnection's name is its until the frame's end; its unload handlers never run.
    assert.deepEqual(p.lines, [
      "as3:unloadAndStop",
      "as3:play channel",
      "as3:connect lifecycle 2082",
      "avm1:ef 4",
      "as3:connect lifecycle",
    ]);
  } finally {
    p.player.destroy();
  }
});

test("a movie unload takes before its frame with an interval to come plays no more", {
  skip,
}, async () => {
  const p = await play(unloadMovie(true));
  try {
    p.control("load");
    await p.until("avm1:ef 3");
    p.lines.splice(0);
    p.later("enterFrame", "unload");
    await p.tick();
    await p.tick();
    assert.deepEqual(p.lines, ["as3:unload"]);
  } finally {
    p.player.destroy();
  }
});

test("a movie unload takes before its frame plays it, its sounds' channels held to the frame's end", {
  skip,
}, async () => {
  const p = await play(unloadMovie(false));
  try {
    p.control("load");
    await p.until("avm1:ef 3");
    p.lines.splice(0);
    p.later("enterFrame", "unload;play");
    await p.tick();
    p.control("play");
    await p.tick();
    assert.deepEqual(p.lines, ["as3:unload", "as3:play null", "avm1:ef 4", "as3:play channel"]);
  } finally {
    p.player.destroy();
  }
});

test("a movie unloaded after its frame with an interval to come runs no unload handler", {
  skip,
}, async () => {
  const p = await play(unloadMovie(true));
  try {
    p.control("load");
    await p.until("avm1:ef 3");
    p.lines.splice(0);
    p.later("exitFrame", "unload");
    await p.tick();
    await p.tick();
    assert.deepEqual(framed(p.lines), ["avm1:ef 4", "as3:unload"]);
    assert.equal(p.lines.lastIndexOf("avm1:interval") < p.lines.indexOf("as3:unload"), true);
  } finally {
    p.player.destroy();
  }
});

test("a movie unloaded after its frame runs its unload handlers at the frame's end", {
  skip,
}, async () => {
  const p = await play(unloadMovie(false));
  try {
    p.control("load");
    await p.until("avm1:ef 3");
    p.lines.splice(0);
    p.later("exitFrame", "unload;connect lifecycle");
    await p.tick();
    await p.tick();
    p.control("connect lifecycle");
    p.control("play");
    assert.deepEqual(p.lines, [
      "avm1:ef 4",
      "as3:unload",
      "as3:connect lifecycle 2082",
      "avm1:kid onUnload",
      "avm1:onUnload 4",
      "as3:connect lifecycle",
      "as3:play channel",
    ]);
  } finally {
    p.player.destroy();
  }
});

test("a movie unloaded between frames runs its unload handlers as the next starts", {
  skip,
}, async () => {
  const p = await play(unloadMovie(false));
  try {
    p.control("load");
    await p.until("avm1:ef 3");
    p.lines.splice(0);
    p.control("unload");
    await p.tick();
    await p.tick();
    assert.deepEqual(p.lines, ["as3:unload", "avm1:kid onUnload", "avm1:onUnload 3"]);
  } finally {
    p.player.destroy();
  }
});

test("a movie with no unload handler keeps its LocalConnection after unloadAndStop", {
  skip,
}, async () => {
  const p = await play(unloadMovie(false, false));
  try {
    p.control("load");
    await p.until("avm1:ef 3");
    p.lines.splice(0);
    p.control("unloadAndStop");
    p.control("play");
    for (let i = 0; i < 4; i++) {
      await p.tick();
    }
    p.control("connect lifecycle");
    // One with a handler frees it as the frame ends (the tests above).
    assert.deepEqual(p.lines, [
      "as3:unloadAndStop",
      "as3:play channel",
      "as3:connect lifecycle 2082",
    ]);
  } finally {
    p.player.destroy();
  }
});

test("what a movie's onUnload sends is delivered, its onStatus untold", { skip }, async () => {
  const p = await play(sendingMovie());
  try {
    p.control("listen hostlc");
    p.control("load");
    await p.until("avm1:ef 3");
    p.lines.splice(0);
    p.later("exitFrame", "unload");
    await p.tick();
    assert.deepEqual(p.lines.splice(0), ["avm1:ef 4", "as3:unload", "avm1:onUnload"]);
    // The next frame, as adl delivers it; the projector delivers it in the same.
    await p.tick();
    await p.tick();
    assert.deepEqual(p.lines, ["as3:pong 99"]);
  } finally {
    p.player.destroy();
  }
});

test("a movie taken off the display list plays on, its interval too", { skip }, async () => {
  const p = await play(unloadMovie(true));
  try {
    p.control("load");
    await p.until("avm1:ef 3");
    p.control("remove");
    p.lines.splice(0);
    await p.tick();
    await p.tick();
    assert.deepEqual(framed(p.lines), ["avm1:ef 4", "avm1:ef 5"]);
    assert.ok(p.lines.includes("avm1:interval"));
  } finally {
    p.player.destroy();
  }
});

test("a loaded movie's Stage and quality are the AS3 stage's, onResize with its RESIZE", {
  skip,
}, async () => {
  const p = await play(stageMovie());
  // A page's layout: in noScale the stage takes the box it is shown in, else its own size.
  p.scripting.onStageLayout = () => {
    const noScale = p.scripting.stageScaleMode === "noScale";
    p.scripting.resizeStage(noScale ? 260 : 200, noScale ? 170 : 150);
  };
  try {
    p.control("load");
    await p.until("avm1:_quality LOW 200x150 showAll  true LOW 0");
    p.control("stage");
    p.control("quality medium");
    await p.until("avm1:_highquality 2 200x150 showAll  true BEST 2");
    p.control("stage");
    await p.until("avm1:align 200x150 showAll RB false LOW 0");
    p.control("stage");
    await p.until("avm1:noScale 260x170 noScale RB false LOW 0");
    p.control("scaleMode showAll");
    p.control("scaleMode noScale");
    p.control("stage");
    await p.until("avm1:stage 260x170 noScale RB false LOW 0");
    assert.deepEqual(p.lines, [
      "avm1:stage 200x150 showAll  true HIGH 1",
      "avm1:_quality LOW 200x150 showAll  true LOW 0",
      "as3:stage 200x150 showAll  true LOW",
      "avm1:stage 200x150 showAll  true MEDIUM 0",
      "avm1:_highquality 2 200x150 showAll  true BEST 2",
      "as3:stage 200x150 showAll  true BEST",
      "avm1:stage 200x150 showAll  true BEST 2",
      "avm1:_highquality 0 200x150 showAll  true LOW 0",
      // Read as L, T, R and B, as AS3's T, B, L and R.
      "avm1:align 200x150 showAll RB false LOW 0",
      "as3:stage 200x150 showAll BR false LOW",
      "avm1:onResize 260x170 noScale RB false LOW 0",
      "avm1:noScale 260x170 noScale RB false LOW 0",
      // No onResize out of noScale.
      "avm1:onResize 260x170 noScale RB false LOW 0",
      "as3:stage 260x170 noScale BR false LOW",
      "avm1:stage 260x170 noScale RB false LOW 0",
    ]);
  } finally {
    p.player.destroy();
  }
});

test("a loaded movie's displayState is the AS3 stage's, its onFullScreen after the event", {
  skip,
}, async () => {
  const asked: string[] = [];
  let refused = false;
  const p = await play(fullScreenMovie(), undefined, null, {
    allowed: () => !refused,
    request: (interactive) => {
      asked.push(interactive ? "interactive" : "request");
      return true;
    },
    exit: () => asked.push("exit"),
  });
  try {
    p.control("load");
    await p.until("avm1:loaded normal");
    p.control("fullScreen fullScreenInteractive");
    await p.until("avm1:set normal");
    await p.until("avm1:set fullScreen");
    await p.until("avm1:set normal");
    // As Flash Player 32's projector told a host and a movie of the same kind.
    assert.deepEqual(p.lines.splice(0), [
      "avm1:loaded normal",
      "as3:event true fullScreenInteractive",
      "avm1:onFullScreen true fullScreen",
      "as3:fullScreen fullScreenInteractive",
      "as3:event false normal",
      "avm1:onFullScreen false normal",
      "avm1:set normal",
      "as3:event true fullScreen",
      "avm1:onFullScreen true fullScreen",
      "avm1:set fullScreen",
      "as3:event false normal",
      "avm1:onFullScreen false normal",
      "avm1:set normal",
    ]);
    assert.deepEqual(asked, ["interactive", "exit", "request", "exit"]);
  } finally {
    p.player.destroy();
  }

  // What AS3 would throw for changes nothing here.
  refused = true;
  assert.equal(p.scripting.fullScreen.ask("fullScreen"), false);
});

test("a movie from bytes has its loader's URL, which its SharedObjects are kept under", {
  skip,
}, async () => {
  const p = await play(sharedMovie());
  try {
    p.control("bytes");
    await p.until("avm1:flush true");
    p.control("url");
    p.control("shared x");
    // What it has not flushed yet is its own.
    p.control("shared z /");
    p.control("unload");
    await p.tick();
    p.control("bytes");
    await p.until("avm1:read x v=avm1; y v=avm1; z v=avm1;");
    assert.deepEqual(p.lines, [
      "avm1:url http://example.test/swf/main.swf",
      "avm1:read x  y  z ",
      "avm1:flush true",
      "as3:url http://example.test/swf/main.swf http://example.test/swf/main.swf/[[DYNAMIC]]/1",
      "as3:shared x v=avm1;",
      "as3:shared z ",
      "as3:unload",
      "avm1:url http://example.test/swf/main.swf",
      "avm1:read x v=avm1; y v=avm1; z v=avm1;",
    ]);
  } finally {
    p.player.destroy();
  }
});

test("a movie from a URL keeps its SharedObjects under its own", { skip }, async () => {
  const p = await play(sharedMovie());
  try {
    p.control("load");
    await p.until("avm1:flush true");
    p.control("shared x");
    assert.deepEqual(p.lines, [
      "avm1:url http://example.test/swf/movie.swf",
      "avm1:read x  y  z ",
      "avm1:flush true",
      "as3:shared x ",
    ]);
  } finally {
    p.player.destroy();
  }
});
