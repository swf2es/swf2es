// The picture a script's shape tests go by (display/picture.ts), as frames,
// timers and inputs draw it: with nothing that draws attached, and however many
// frames a host catches up at once. What the tests find of each kind of
// object and change is the player's cases', `hit-drawn` and
// `avm1-hit-drawn`, against Flash's traces.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { square } from "../../../player/cases/common.ts";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-picture/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const sources = Object.fromEntries(
  ["HitFirst", "HitFrames", "HitInput", "HitOff", "HitRoot"].map((name) => [
    name,
    readFileSync(new URL(`./${name}.as`, import.meta.url), "utf8"),
  ]),
);

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const codegen = await createCodegen(wasm);

/** What `hits(clip)` gives: the points of the row 10 that are on the clip's shape. */
const HITS = `function hits(clip) {
  var from = -1;
  for (var i = 0; i < 200; i++) {
    var hit = clip.hitTest(i, 10, true);
    if (hit && from < 0) { from = i; }
    if (!hit && from >= 0) { return from + "-" + (i - 1); }
  }
  return "none";
}
`;

/** A SWF 8 of 20 fps with "clip", a square 20 pixels wide at 40, on its one frame, which runs `source`. */
async function played(source: string): Promise<{ player: Player; lines: string[] }> {
  const lines: string[] = [];
  const avm1 = new Avm1(codegen, { print: (line) => lines.push(line), realTime: null });
  const swf = w.swf({
    version: 8,
    width: 200,
    height: 100,
    frameRate: 20,
    frameCount: 1,
    tags: [
      square(1, 0xff0000, 400),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 2, name: "clip", matrix: { tx: 800, ty: 0 } }),
      w.doAction([
        ...script(
          HITS + source,
          8,
        )(flashAssembler())
          .end()
          .bytes(),
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const player = new Player(swf, null, avm1);
  await player.start();
  return { player, lines };
}

/** An AS3 SWF of the class `name`, its document, at `rate` frames a second. */
async function started(
  name: string,
  rate: number,
  realTime: (() => number) | null,
): Promise<{ player: Player; lines: string[] }> {
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const swf = bare(compiler(out)(name, sources[name]), 1, name, 400, 100);
  const player = new Player(swf, scripting);
  player.frameRate = rate;
  await player.start();
  return { player, lines };
}

const MOVING = "onEnterFrame = function () { clip._x += 5; trace(clip._x + ': ' + hits(clip)); };";
/** Each frame's test finds the square where the last frame left it, but for the 5 pixels it has moved. */
const MOVED = ["45: 45-60", "50: 50-65", "55: 55-70", "60: 60-75", "65: 65-80", "70: 70-85"];

test("a clip moved every frame is hit where the last frame drew it, in frames caught up at once too", async () => {
  const single = await played(MOVING);
  for (let i = 0; i < MOVED.length; i++) {
    single.player.tick();
  }

  assert.deepEqual(single.lines, MOVED);

  // Faster than the display, several frames a call.
  const batched = await played(MOVING);
  batched.player.frameRate = 120;
  while (batched.lines.length < MOVED.length) {
    batched.player.advance(1000 / 30);
  }

  assert.equal(batched.player.advance(1000 / 30), 4);
  assert.deepEqual(batched.lines.slice(0, MOVED.length), MOVED);
});

test("an interval's test goes by the last frame, or by the updateAfterEvent before it", async () => {
  const plain = await played(
    "setInterval(function () { clip._x += 5; trace(clip._x + ': ' + hits(clip)); }, 20);",
  );
  plain.player.advance(50);
  plain.player.advance(50);
  // Two in the time of each frame, the first moved on from what the frame drew.
  assert.deepEqual(plain.lines.slice(0, 2), ["45: 45-60", "50: 50-60"]);

  const updated = await played(
    "setInterval(function () { clip._x += 5; trace(clip._x + ': ' + hits(clip)); updateAfterEvent(); }, 20);",
  );
  updated.player.advance(50);
  updated.player.advance(50);
  assert.deepEqual(updated.lines.slice(0, 2), ["45: 45-60", "50: 50-65"]);
});

test("the root moved with a clip in the picture is asked where it was, its points where it is", async () => {
  // Flash Player 32's answers, the root moved in the frame of the test; adl's harness holds
  // an AVM1 root apart from the points.
  const { player, lines } = await played(`onEnterFrame = function () {
  _root._x = 5; trace("moved " + hits(clip));
  _root._xscale = 200; trace("and twice as wide " + hits(clip));
  _root._x = 0; _root._xscale = 100; trace("and back " + hits(clip));
  onEnterFrame = null;
};`);
  player.tick();
  assert.deepEqual(lines, ["moved 40-55", "and twice as wide none", "and back 41-60"]);
});

test("AVM1's first frame, nothing drawn yet, tests everything where it is", async () => {
  const { lines } = await played(`trace(hits(clip));
clip._x += 5; trace(hits(clip));
_root._x = 5; trace(hits(clip));`);
  // Flash Player 32's.
  assert.deepEqual(lines, ["41-60", "46-65", "46-65"]);
});

test("AS3's first test makes its picture before the first frame is drawn, in the document's constructor too", {
  skip,
}, async () => {
  const { player, lines } = await started("HitFirst", 20, null);
  // Flash Player 32's.
  assert.deepEqual(lines, [
    "constructor: made 41-60, moved 45-60, put back 51-70, kept 101-120, moved 105-120",
    "first frame: made 41-60, moved 45-60, put back 51-70, kept 105-120, moved 110-120",
  ]);
  player.destroy();
});

test("a test without the shape, and the pointer's own, go by where a clip is", async () => {
  const { player, lines } = await played(
    `clip.onPress = function () { trace("pressed"); };
onMouseDown = function () { trace("down " + clip.hitTest(_xmouse, _ymouse) + " " + clip.hitTest(_xmouse, _ymouse, true)); };`,
  );
  player.tick();
  const clip = player.root.children[0];
  clip.setMatrix({ ...clip.matrix, tx: 100 });
  player.pointer?.handle("down", { x: 110, y: 10, buttons: 1 });
  assert.deepEqual(lines, ["down true false", "pressed"]);
  player.pointer?.handle("up", { x: 110, y: 10, buttons: 0 });
  lines.length = 0;
  player.tick();
  player.pointer?.handle("down", { x: 110, y: 10, buttons: 1 });
  assert.deepEqual(lines, ["down true true", "pressed"]);
});

test("an AS3 sprite's test goes by the last frame, or by a timer's updateAfterEvent, however frames fall", {
  skip,
}, async () => {
  const frames = ["frame 45: 45-60", "frame 50: 50-65", "frame 55: 55-70", "frame 60: 60-75"];
  const timers = ["timer 65: 65-80", "timer 70: 70-80", "timer 75: 75-90"];
  const run = async (rate: number, step: number) => {
    const { player, lines } = await started("HitFrames", rate, null);
    for (let at = 0; at < 1000; at += step) {
      player.advance(step);
    }

    player.destroy();
    return lines;
  };

  // A frame a call, and calls between the frames, where the timers fire too.
  assert.deepEqual(await run(24, 1000 / 24), [...frames, ...timers]);
  assert.deepEqual(await run(24, 10), [...frames, ...timers]);
  // Four frames a call, drawn once.
  assert.deepEqual((await run(120, 1000 / 30)).slice(0, 4), frames);
});

/** HitInput at 20 frames a second, its first played, and what it traces as its host's time passes. */
async function inputs() {
  let now = 0;
  const { player, lines } = await started("HitInput", 20, () => now);
  const advance = (ms: number) => {
    now += ms;
    player.advance(ms);
    return lines.splice(0);
  };
  assert.deepEqual(advance(50), ["enterFrame 40: 41-60"]);
  return { player, lines, advance };
}

test("an input's updateAfterEvent draws before the frame due with it, and before its next event", {
  skip,
}, async () => {
  const { player, lines, advance } = await inputs();
  // A move the host holds until the call that plays the frame.
  player.pointer?.post({ x: 10, y: 50 });
  assert.deepEqual(advance(50), ["enterFrame 70: 71-90"]);

  player.keyboard?.handle("down", { keyCode: 65, charCode: 97 });
  player.keyboard?.handle("up", { keyCode: 65, charCode: 97 });
  assert.deepEqual(advance(50), ["enterFrame 130: 131-150"]);

  // A release's click comes after its mouseUp.
  player.pointer?.handle("down", { x: 10, y: 50, buttons: 1 });
  player.pointer?.handle("up", { x: 10, y: 50, buttons: 0 });
  assert.deepEqual(lines, ["click 160: 161-180"]);
  player.destroy();
});

test("a timer that asks for no draw is not drawn by what an input or a timer before it asked", {
  skip,
}, async () => {
  const { player, advance } = await inputs();
  player.keyboard?.handle("down", { keyCode: 65, charCode: 97, altKey: true });
  assert.deepEqual(advance(20), ["timer 75: 75-90"]);
  assert.deepEqual(advance(30), ["enterFrame 75: 75-90"]);

  // One timer asks and the next does not, in one call between frames.
  player.keyboard?.handle("down", { keyCode: 65, charCode: 97, ctrlKey: true });
  assert.deepEqual(advance(20), ["timer 140: 140-155"]);
  assert.deepEqual(advance(30), ["enterFrame 140: 140-155"]);
  player.destroy();
});

test("the picture a first test makes stands for the next, whichever root it asks by, until it is let go of", {
  skip,
}, async () => {
  const { player, lines } = await started("HitRoot", 20, null);
  for (let frame = 0; frame < 9; frame++) {
    player.tick();
  }

  // Flash Player 32's.
  assert.deepEqual(lines, [
    "stage first true root 101-120",
    "root first true stage true true false",
    "root moved on, by it 100-110",
    "hidden, stage first true root 201-220",
    "then by the root first true stage true true",
    "moved 205-220, and the quality set since 206-225",
    // The root's own point is in its space wherever it is put.
    "the root itself 101-120",
    "as it moves on 100-110",
    "and drawn there 101-120",
    "twice as wide 101-120",
  ]);
  player.destroy();
});

test("getObjectsUnderPoint finds what is off the stage too, where its container is in its parent", {
  skip,
}, async () => {
  const { player, lines } = await started("HitOff", 20, null);
  // Flash Player 32's, which takes the mask by all above it; AIR finds nothing off the stage.
  assert.deepEqual(lines, [
    "off, circle 127-187",
    "masked 158-207",
    "hidden none",
    "on the stage 108-207",
  ]);
  player.destroy();
});
