// An AVM1 movie's clock on the real clock (avm1/timers.ts): a script that
// spins on getTimer to wait has the clock skip to the time it waits for,
// as AS3's (tests/unit/player/scripting/timers.test.ts), the frames then
// held until the real clock is there; a loop that works between its
// readings runs in real time. The clock is a host's that moves a little
// at each reading, as a loop that does nothing else between them sees it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { rectPath } from "../../../player/cases/common.ts";
import * as w from "../../../swf-writer.ts";

const codegen = await createCodegen(
  await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  ),
);

/** A SWF 8 of one frame whose actions are `source`, after the tags `placed`, at `frameRate`. */
function movie(source: string, frameRate = 24, placed: Uint8Array[] = []): Uint8Array {
  return w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameRate,
    frameCount: 1,
    tags: [
      ...placed,
      w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** A host clock that moves `perRead` ms at each reading, from 0. */
function clock(perRead: number) {
  const state = {
    now: 0,
    reads: 0,
    read: () => {
      state.reads++;
      state.now += perRead;
      return state.now;
    },
  };
  return state;
}

/** `source` started on a clock that moves `perRead` ms a reading: its trace, and the clock. */
async function spinRun(source: string, perRead: number) {
  const time = clock(perRead);
  const lines: string[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push(line),
    realTime: time.read,
    audio: null,
  });
  const player = new Player(movie(source), null, avm1);
  const from = time.now;
  await player.start();
  return { lines, reads: time.reads, real: time.now - from, ahead: avm1.timers.ahead() };
}

test("a spin on getTimer has the clock skip to the time it waits for, the real clock then behind", async () => {
  // 10,000 readings a ms: a loop that only reads the clock.
  const { lines, reads, real, ahead } = await spinRun(
    "var start = getTimer(); while (getTimer() - start < 200) {} trace(getTimer() - start);",
    1e-4,
  );

  // Done within a ms past its time, without spinning through the 200 ms.
  const waited = Number(lines[0]);
  assert.ok(waited >= 200 && waited <= 201, lines.join(" "));
  assert.ok(reads < 100_000, `${reads} readings`);
  assert.ok(real < 10, `${real} ms`);
  // The clock is ahead by what was skipped, until the real clock has caught up.
  assert.ok(ahead > 190 && ahead <= 201, `${ahead} ahead`);
});

test("a loop that works between its readings of getTimer runs in real time", async () => {
  // 500 readings a ms: two microseconds of work between them.
  const { lines, reads, ahead } = await spinRun(
    "var start = getTimer(); while (getTimer() - start < 50) {} trace(getTimer() - start);",
    2e-3,
  );

  assert.equal(lines[0], "50");
  assert.ok(reads >= 25_000, `${reads} readings`);
  assert.equal(ahead, 0);
});

test("a movie that holds itself to 30 fps by spinning keeps its pace, the host's calls short", async () => {
  // A 60 fps movie whose onEnterFrame waits for 33 ms after the last, or 2,000,000 readings.
  const time = clock(1e-4);
  const lines: { line: string; real: number }[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push({ line, real: time.now }),
    realTime: time.read,
    audio: null,
  });
  const player = new Player(
    movie(
      `var hold = getTimer() + 33;
      onEnterFrame = function () {
        trace("F " + getTimer());
        var n = 0;
        while (getTimer() <= hold && n < 2000000) { n++; }
        hold = getTimer() + 33;
      };`,
      60,
    ),
    null,
    avm1,
  );
  await player.start();

  // A 60 Hz host whose calls come at the first refresh after the last call's work.
  const refresh = 1000 / 60;
  let last = time.now;
  let busiest = 0;
  const begin = time.now;
  while (time.now - begin < 3000) {
    const call = Math.ceil((time.now + 1e-9) / refresh) * refresh;
    time.now = call;
    player.advance(call - last);
    busiest = Math.max(busiest, time.now - call);
    last = call;
  }

  const frames = lines.filter((l) => l.line.startsWith("F "));
  // About 30 frames a second, as the movie asks, not 60.
  assert.ok(frames.length >= 85 && frames.length <= 95, `${frames.length} frames`);
  // Each call's work a fraction of a refresh: the spins were skipped, not run in real time.
  assert.ok(busiest < 5, `${busiest} ms in the busiest call`);
  // The movie's own cadence: about 33 ms between its frames by getTimer.
  const told = frames.map((f) => Number(f.line.slice(2)));
  const gaps = told.slice(1).map((t, i) => t - told[i]);
  gaps.sort((a, b) => a - b);
  const median = gaps[gaps.length >> 1];
  assert.ok(median >= 33 && median <= 34, `median gap ${median}`);
});

test("a method's timer calls what is at its clip's path as it fires, and stops where nothing is", async () => {
  // Flash 32's: a and the field replaced at once, b only after its timer found none, c's
  // replacement without the method until later.
  const lines: string[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push(line),
    realTime: null,
    audio: null,
  });
  const player = new Player(
    movie(
      `var r = _root; var fr = 0;
function ping() { trace(fr + " " + this._name + " " + this.getDepth()); }
function mk(n, d) { var c = r.createEmptyMovieClip(n, d); c.ping = ping; return c; }
function field(d) { r.createTextField("t", d, 0, 0, 5, 5); r.t.ping = ping; }
var a = mk("a1", 10), b = mk("b1", 11), c = mk("c1", 12); field(13);
setInterval(a, "ping", 400); setInterval(b, "ping", 400); setInterval(c, "ping", 400); setInterval(r.t, "ping", 400);
r.onEnterFrame = function () {
  fr++;
  if (fr == 2) {
    a.removeMovieClip(); mk("a1", 20); b.removeMovieClip(); c.removeMovieClip(); r.createEmptyMovieClip("c1", 22);
    r.t.removeTextField(); field(23);
  }
  if (fr == 6) { mk("b1", 21); r.c1.ping = ping; r.t.removeTextField(); }
};`,
      10,
    ),
    null,
    avm1,
  );
  await player.start();
  for (let i = 0; i < 9; i++) {
    player.tick();
  }

  assert.deepEqual(lines, ["3 a1 20", "3 t 23", "7 a1 20", "7 c1 22"]);
});

/** The trace of `source` in a SWF 8 with `placed`, after `ticks` frames at 10 a second, on the frames' clock. */
async function ticked(source: string, placed: Uint8Array[], ticks: number): Promise<string[]> {
  const lines: string[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push(line),
    realTime: null,
    audio: null,
  });
  const player = new Player(movie(source, 10, placed), null, avm1);
  await player.start();
  for (let i = 0; i < ticks; i++) {
    player.tick();
  }

  return lines;
}

const actions = (source: string) =>
  w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]);
const SQUARE = w.shape({
  id: 1,
  bounds: [0, 400, 0, 400],
  fills: [0xff0000],
  paths: [{ fill1: 1, commands: rectPath(0, 0, 20, 20) }],
});

test("timers due together run one after another and then what they queued, a later one after that", async () => {
  // Flash 32's, which looks for timers due some 60 times a second.
  const lines = await ticked(
    `var r = _root; r.n = 0;
function once(ms, body) { var i = setInterval(function () { clearInterval(i); body(); }, ms); }
r.onEnterFrame = function () { trace("ef"); };
once(20, function () { r.attachMovie("s", "a", 10); trace("one"); });
once(20, function () { r.attachMovie("s", "b", 11); trace("two " + r.a.ran); });
once(60, function () { trace("three " + r.a.ran); });`,
    [
      w.sprite(2, 1, [actions("trace(this._name); this.ran = true;"), w.showFrame(), w.end()]),
      w.exportAssets([[2, "s"]]),
    ],
    1,
  );
  assert.deepEqual(lines, ["one", "two undefined", "a", "b", "three true", "ef"]);
});

test("updateAfterEvent draws a timer's changes before the next timer, and before what it queued", async () => {
  // Flash 32's: a shape is hit where it was drawn last and is now.
  const hits = (clip: string) =>
    `${clip}.hitTest(5, 5, true) + " " + ${clip}.hitTest(105, 5, true)`;
  const lines = await ticked(
    `var r = _root; r.attachMovie("still", "c", 10); r.stop();
function once(ms, body) { var i = setInterval(function () { clearInterval(i); body(); }, ms); }
once(20, function () { r.c._x = 100; trace("moved " + ${hits("r.c")}); updateAfterEvent(); });
once(20, function () { trace("drawn " + ${hits("r.c")}); });
once(50, function () { r.attachMovie("mover", "m", 11); trace("made " + ${hits("r.m")}); updateAfterEvent(); });
once(80, function () { trace("moved since " + ${hits("r.m")}); });`,
    [
      SQUARE,
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.sprite(3, 1, [
        w.place({ depth: 1, character: 1 }),
        actions("this._x = 100;"),
        w.showFrame(),
        w.end(),
      ]),
      w.exportAssets([
        [2, "still"],
        [3, "mover"],
      ]),
    ],
    0,
  );
  assert.deepEqual(lines, [
    "moved false false",
    "drawn false true",
    "made true false",
    "moved since false false",
  ]);
});

test("a timer of a frame or longer comes with one, its clips played on, its queue after the frame's", async () => {
  // Flash 32's, whatever shorter timers fire in between.
  const lines = await ticked(
    `var r = _root; var fr = 0; r.two.stop();
r.onEnterFrame = function () { fr++; trace("ef " + fr); };
var short = 0; var s = setInterval(function () { short++; }, 40);
var i = setInterval(function () {
  clearInterval(i); clearInterval(s);
  trace("long " + (short > 1) + " " + r.plays._currentframe + " " + r.two._currentframe);
  r.attachMovie("s", "made", 10); r.two.gotoAndStop(2);
}, 100);
var j = setInterval(function () { clearInterval(j); trace("next " + r.made.ran); }, 100);`,
    [
      w.sprite(2, 2, [
        w.showFrame(),
        actions("trace(this._name + ' frame 2'); this.ran = true;"),
        w.showFrame(),
        w.end(),
      ]),
      w.sprite(3, 1, [actions("trace('made'); this.ran = true;"), w.showFrame(), w.end()]),
      w.exportAssets([[3, "s"]]),
      w.place({ depth: 1, character: 2, name: "two" }),
      w.place({ depth: 2, character: 2, name: "plays" }),
    ],
    2,
  );
  assert.deepEqual(lines, [
    "long true 2 1",
    "next undefined",
    "plays frame 2",
    "ef 1",
    "made",
    "two frame 2",
    "ef 2",
  ]);
});

test("an onEnterFrame set during a frame comes from the next, one put in another's place at once", async () => {
  // Flash 32's: whether there is one is seen as the frame's events are queued. The root's comes last.
  const lines = await ticked(
    `var r = _root; var fr = 0;
r.a.onEnterFrame = function () {
  fr++; trace("a " + fr);
  if (fr == 1) { r.onEnterFrame = function () { trace("first"); }; }
  if (fr == 3) { r.onEnterFrame = function () { trace("second"); }; }
  if (fr == 4) { delete r.onEnterFrame; }
};
var i = setInterval(function () {
  clearInterval(i); trace("timer");
  MovieClip.prototype.onEnterFrame = function () { if (this == r.b) { trace("b"); } };
}, 100);`,
    [
      w.sprite(2, 1, [w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 2, name: "a" }),
      w.place({ depth: 2, character: 2, name: "b" }),
    ],
    4,
  );
  assert.deepEqual(lines, ["timer", "a 1", "b", "a 2", "first", "b", "a 3", "second", "b", "a 4"]);
});
