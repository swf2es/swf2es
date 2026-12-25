// When AVM1's setInterval and setTimeout fire on the real clock, the movie
// played by Player.advance as a page plays it: 60 calls a second, each up
// to 3 ms late. Flash Player 32 looks at its timers some 60 times a second
// and fires each that is due once: one as long as a frame or longer only
// with a frame, from which it counts anew, a shorter one at its own pace.
// The rates in the comments are Flash's for the same movies.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import * as w from "../../../swf-writer.ts";

const codegen = await createCodegen(
  await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  ),
);

const REFRESH = 1000 / 60;

/** A SWF 8 of one frame whose actions are `source`, played on a clock that only the test moves. */
async function played(source: string, frameRate: number, slow: (line: string) => number = () => 0) {
  const state = { now: 0, due: 0, seed: 7 };
  /** What was traced, by the call of advance it came in, -1 at the start. */
  const lines: { line: string; call: number; at: number }[] = [];
  let call = -1;
  let called = 0;
  const avm1 = new Avm1(codegen, {
    print: (line) => {
      lines.push({ line, call, at: state.now });
      state.now += slow(line);
    },
    realTime: () => state.now,
    audio: null,
  });
  const player = new Player(
    w.swf({
      version: 8,
      width: 10,
      height: 10,
      frameRate,
      frameCount: 1,
      tags: [
        w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
        w.showFrame(),
        w.end(),
      ],
    }),
    null,
    avm1,
  );
  await player.start();

  /** `ms` pass in calls `every` ms apart. */
  const pass = (ms: number, every = REFRESH) => {
    for (const end = state.due + ms - 1e-6; state.due < end; ) {
      state.due += every;
      state.seed = (state.seed * 1103515245 + 12345) & 0x7fffffff;
      const at = state.due + (state.seed / 0x7fffffff) * 3;
      // No call while a script holds the page.
      if (at < state.now) {
        continue;
      }

      const dt = at - called;
      called = at;
      state.now = at;
      call++;
      player.advance(dt);
    }
  };
  const count = (line: string) => lines.filter((l) => l.line === line).length;
  /** The most times `line` came in one call. */
  const most = (line: string) => {
    const calls = new Map<number, number>();
    for (const l of lines) {
      if (l.line === line) {
        calls.set(l.call, (calls.get(l.call) ?? 0) + 1);
      }
    }

    return Math.max(0, ...calls.values());
  };
  return { pass, lines, count, most };
}

/** How often "t" came in each frame "F" of `lines`, a digit a frame. */
function perFrame(lines: { line: string }[]): string {
  const frames = lines.map((l) => (l.line === "F" ? "|" : l.line === "t" ? "t" : "")).join("");
  return frames
    .split("|")
    .slice(1, -1)
    .map((f) => f.length)
    .join("");
}

test("many long timers each keep their pace, and a clock beside them its own", async () => {
  // 120 calls a second and the clock at 8 after nine seconds, one lost as the movie starts.
  const p = await played(
    `for (var i = 0; i < 20; i++) { setInterval(function () { trace("t"); }, 100); }
setInterval(function () { trace("second"); }, 1000);`,
    12,
  );
  p.pass(2000);
  const before = p.count("t");
  p.pass(7000);

  assert.equal(p.count("t") - before, 7 * 120);
  assert.ok(p.count("second") >= 8, `${p.count("second")} seconds in nine`);
});

test("a timer as long as a frame comes once in every frame, however the calls jitter", async () => {
  // In Flash it is never twice, and in some frames not at all: 61, 50 and 70 in 100.
  for (const [frameRate, ms] of [
    [25, 40],
    [40, 25],
    [20, 50],
  ]) {
    // Set during a frame, and again later: each call comes a while after its frame fell due.
    const p = await played(
      `var fr = 0;
onEnterFrame = function () {
  trace("F"); fr++;
  if (fr % 37 == 10) { clearInterval(id); id = setInterval(function () { trace("t"); }, ${ms}); }
};`,
      frameRate,
    );
    p.pass(6000);

    assert.match(perFrame(p.lines).slice(10), /^1{100,}$/, `${ms} ms at ${frameRate}`);
  }
});

test("a timer as long as a frame that sets itself again keeps to the frames too", async () => {
  const p = await played(
    `var fr = 0;
function step() { clearInterval(id); trace("t"); id = setInterval(step, 40); }
onEnterFrame = function () { trace("F"); fr++; if (fr % 37 == 10) { clearInterval(id); id = setInterval(step, 40); } };`,
    25,
  );
  p.pass(6000);

  assert.match(perFrame(p.lines).slice(10), /^1{100,}$/);
});

test("a timer longer than a frame waits for the next frame, and counts from it", async () => {
  // 100 ms at 12 frames a second: every second frame, 6 a second. 42 ms at 24: 12.
  for (const [frameRate, ms] of [
    [12, 100],
    [24, 42],
  ]) {
    const p = await played(
      `onEnterFrame = function () { trace("F"); };
setInterval(function () { trace("t"); }, ${ms});`,
      frameRate,
    );
    p.pass(8000);

    assert.match(perFrame(p.lines).slice(2), /^1?(01){40,}0?$/, `${ms} ms at ${frameRate}`);
  }
});

test("a shorter timer keeps its pace over frames of any length, once a look at the most", async () => {
  // 60, 49 and 30 a second in Flash at 12, 24 and 30 frames a second alike.
  for (const frameRate of [12, 24, 30]) {
    for (const [ms, least, greatest] of [
      [10, 59, 61],
      [20, 48, 51],
      [33, 29, 31],
    ]) {
      const p = await played(`setInterval(function () { trace("t"); }, ${ms});`, frameRate);
      p.pass(10_000);

      const rate = p.count("t") / 10;
      assert.ok(rate >= least && rate <= greatest, `${ms} ms at ${frameRate}: ${rate}`);
      assert.equal(p.most("t"), 1);
    }
  }
});

test("a short timer that a long one sets counts from there", async () => {
  // "Wait, then step": the first step some 15 ms on in Flash, then one a look.
  const p = await played(
    `var wait = setInterval(function () {
  clearInterval(wait); trace("wait");
  setInterval(function () { trace("t"); }, 10);
}, 1000);`,
    24,
  );
  p.pass(1500);

  const [set] = p.lines.filter((l) => l.line === "wait");
  const steps = p.lines.filter((l) => l.line === "t");
  assert.ok(steps.length > 20, `${steps.length} steps`);
  assert.ok(steps[0].at - set.at >= 10 && steps[0].at - set.at < 25, `${steps[0].at - set.at} ms`);
  assert.equal(p.most("t"), 1);
});

test("a timer counts from the time it is set, however long the script ran before", async () => {
  // Flash: 120 ms set after 250 ms of work come 129 to 268 ms on.
  const p = await played(
    `var fr = 0;
onEnterFrame = function () {
  fr++;
  if (fr == 5) { trace("work"); setTimeout(function () { trace("long"); }, 120); trace("set"); }
};`,
    10,
    (line) => (line === "work" ? 250 : 0),
  );
  p.pass(2000);

  const at = (line: string) => p.lines.find((l) => l.line === line)?.at ?? Number.NaN;
  assert.ok(at("long") - at("set") >= 100, `${at("long") - at("set")} ms`);
  assert.ok(at("long") - at("set") < 270, `${at("long") - at("set")} ms`);
});

test("back from a hidden page the timers go on, the times they missed lost", async () => {
  const p = await played(
    `setInterval(function () { trace("t"); }, 100); setInterval(function () { trace("s"); }, 20);`,
    12,
  );
  p.pass(2000);
  // A minute of a call a second.
  p.pass(60_000, 1000);
  assert.equal(p.most("t"), 1);
  assert.equal(p.most("s"), 1);

  const [t, s] = [p.count("t"), p.count("s")];
  p.pass(2000);
  assert.ok(p.count("t") - t <= 13, `${p.count("t") - t} in two seconds, 12 as usual`);
  assert.ok(p.count("s") - s <= 101, `${p.count("s") - s} in two seconds, 100 as usual`);
});

test("a look fires what is due in the order it was set, not what is cleared or set in it", async () => {
  // Flash's "a A b B" whatever falls due first; the ones a set for no time come with the next look.
  const p = await played(
    `var say = function (s) { trace(s); };
setInterval(function () { trace("|"); }, 1);
var first = setInterval(function () {
  clearInterval(first); clearInterval(gone); trace("first");
  setTimeout(say, 0, "timeout"); setInterval(say, 1, "set");
}, 200);
var gone = setInterval(say, 200, "gone");
var late = setInterval(function () { clearInterval(late); setTimeout(say, 160, "A"); setTimeout(say, 150, "B"); }, 30);`,
    10,
  );
  p.pass(1000);

  const looks = p.lines
    .map((l) => l.line)
    .join(" ")
    .split("| ");
  const at = looks.findIndex((look) => look.startsWith("first"));
  assert.equal(looks[at].trim(), "first A B");
  assert.equal(looks[at + 1].trim(), "timeout set");
  assert.equal(p.count("gone"), 0);
});

test("a timeout of no time that sets itself again runs once a look", async () => {
  const p = await played(`function again() { trace("t"); setTimeout(again, 0); } again();`, 24);
  p.pass(3000);

  assert.equal(p.most("t"), 1);
  assert.ok(p.count("t") > 170 && p.count("t") <= 181, `${p.count("t")} in three seconds`);
});
