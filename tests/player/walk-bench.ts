// Times the player's per-frame walks of the display list in node: a tree
// of some 13,000 objects, clips bound to a class with a frame script,
// plain sprites, shapes and a few buttons, as a busy scene has them, on a
// root whose two frames each run a script, so that a frame's scripts take
// two rounds. Prints the median of a whole tick (the collect walk, every
// clip's advance and the frame's scripts' rounds) and of a lone
// runFrameScripts that finds nothing to run (one walk), in microseconds,
// over --reps runs of --frames frames each. Run with --expose-gc, it also
// prints what the player's objects hold of the heap once played.
//
// --orphans N has a script make N panels, rigs bound to a class, and keep
// them off the display list, each held by a listener for a frame's events,
// as a game keeps its hidden panels: thousands of clips the frames' walks
// may visit. --menu K then times a script that builds a menu of K rows, as
// one a click opens: each row a clip whose first frame holds a button whose
// states are clips, each such button made running the frame scripts due, as
// Flash does (Scripting.construct). Each build is timed alone, the menu then
// dropped and played till it is no orphan, --reps times after two to warm up.
//
// --old N loads a SWF of version 9 of N rigs onto the stage, as a game
// loads its older asset SWFs: clips whose gotos run no cycle.
//
// --gotos N times a script that sends N clips on the stage to another frame
// one after the other, each goto running a round of frame scripts over the
// whole stage, as a message that starts an animation on many avatars does:
// with --old, on a stage of older asset SWFs.
//
// --playing N places N clips of 8 frames that play on, each moving a shape
// every frame, beside the rigs, whose clips have one frame: with --orphans,
// a frame of a large still scene, much of it off the list, where a few
// things move, as a game's when a list of hundreds of rows was rebuilt on
// each keystroke. The tick then times mostly the frame's advance walk.
//
// --figures N places N figures, each a clip holding 12 clips of 8 frames that
// play on, each moving a shape every frame, none with a script: a crowd, all
// of whose clips enter a frame each frame, with nothing to run there.
// --acting N places N such figures more whose clips have a script on their
// last frame, as clips with a stop() or a loop of their own do.
//
// --churn N places N clips whose timelines place and take off a clip and a
// shape every frame, each listening for ADDED and REMOVED, as a game's
// avatars do: scripts that run among the frame's advances. It prints how
// many ticks had the advances find their clips again (display/advance.ts).
//
// --list N has a script open a panel listing N rows, each three text
// fields, two SimpleButtons and a sprite in buttonMode, in a scrollRect,
// with a shape turning beside it each frame, and puts the pointer still
// over a button in it: an idle UI list, whose every frame's end asks what
// is under the pointer (PointerInput.frameEnded). --moving K slides K of
// the rows each frame, --scroll scrolls the list a pixel a frame.
//
// --state N times a script that has a button on the stage show a state of N
// clips, each sent back to its first frame with a goto's own frame: all of
// them there already, then each from its third, whose script then runs.
//
//   node --expose-gc tests/player/walk-bench.ts [--rigs N] [--frames N] [--reps N]
//     [--orphans N] [--menu K] [--old N] [--gotos N] [--playing N] [--figures N]
//     [--acting N] [--churn N] [--list N [--moving K] [--scroll]] [--state N]
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { avm2 } from "@swf2es/runtime";
import { Player } from "../../packages/player/dist/player.js";
import { Scripting } from "../../packages/player/dist/scripting.js";
import * as w from "../swf-writer.ts";
import { libraryAbcs } from "./libraries.ts";
import { compiler } from "./scripts.ts";

const args = process.argv.slice(2);
const option = (name: string, fallback: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : fallback;
};
const rigs = option("rigs", 400);
const frames = option("frames", 200);
const reps = option("reps", 5);
const orphans = option("orphans", 0);
const menu = option("menu", 0);
const old = option("old", 0);
const gotos = option("gotos", 0);
const playing = option("playing", 0);
const figures = option("figures", 0);
const acting = option("acting", 0);
const churn = option("churn", 0);
const list = option("list", 0);
const moving = option("moving", 0);
const scroll = args.includes("--scroll");
const state = option("state", 0);

const SOURCE = readFileSync(new URL("./scripts/WalkBench.as", import.meta.url), "utf8");

const square = (id: number) =>
  w.shape({
    id,
    bounds: [0, 200, 0, 200],
    fills: [0xff000000 | ((id * 0x2a6f3d) & 0xffffff)],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [200, 0] },
          { line: [200, 200] },
          { line: [0, 200] },
          { line: [0, 0] },
        ],
      },
    ],
  });

/** A rig's parts: 12 clips of character 10, 4 shapes and the sprite 11, and a button 12 too if `button`. */
function rig(button: boolean): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let i = 0; i < 12; i++) {
    parts.push(w.place({ depth: i + 1, character: 10, matrix: { tx: i * 100, ty: 0 } }));
  }

  for (let i = 0; i < 4; i++) {
    parts.push(w.place({ depth: 20 + i, character: 1 + (i % 2), matrix: { tx: i * 100 } }));
  }

  parts.push(w.place({ depth: 30, character: 11 }));
  if (button) {
    parts.push(w.place({ depth: 31, character: 12 }));
  }

  return [...parts, w.showFrame(), w.end()];
}

/** The characters rig() places: two squares, a clip of one, a sprite of both and a button. */
function rigParts(): Uint8Array[] {
  return [
    square(1),
    square(2),
    w.sprite(10, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
    w.sprite(11, 1, [
      w.place({ depth: 1, character: 1 }),
      w.place({ depth: 2, character: 2 }),
      w.showFrame(),
      w.end(),
    ]),
    w.button2(12, 2),
  ];
}

/** `count` rigs in a SWF of version 9 with no code: every clip a MovieClip of its own SWF's version. */
function oldSwf(count: number): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), ...rigParts(), w.sprite(20, 1, rig(false))];
  for (let i = 0; i < count; i++) {
    tags.push(w.place({ depth: i + 1, character: 20, matrix: { tx: (i % 20) * 40, ty: 300 } }));
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ version: 9, width: 800, height: 600, frameRate: 24, frameCount: 1, tags });
}

/**
 * `rigs` rigs, each a sprite of 12 parts, clips of the class WalkPart that
 * hold a shape, 4 shapes and a plain sprite of 2 shapes: 32 objects; every
 * 25th has a button too. With --old, the SWF of version 9 it loads (WalkOld).
 */
function treeSwf(): Uint8Array {
  const abc = compiler()("WalkBench", SOURCE);
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff), ...rigParts()];
  if (old > 0) {
    tags.push(w.binaryData(40, oldSwf(old)));
  }

  tags.push(w.sprite(20, 1, rig(false)), w.sprite(21, 1, rig(true)), w.sprite(22, 1, rig(false)));
  // A clip that plays: a shape moved every one of its 8 frames.
  const moves: Uint8Array[] = [w.place({ depth: 1, character: 1 }), w.showFrame()];
  for (let f = 1; f < 8; f++) {
    moves.push(w.place({ depth: 1, move: true, matrix: { tx: f * 20, ty: 0 } }), w.showFrame());
  }

  tags.push(w.sprite(25, 8, [...moves, w.end()]), w.sprite(28, 8, [...moves, w.end()]));
  // A figure of 12 of them, and one of 12 with a script on their last frame.
  for (const [id, part] of [
    [29, 25],
    [30, 28],
  ]) {
    const parts = Array.from({ length: 12 }, (_, i) =>
      w.place({ depth: i + 1, character: part, matrix: { tx: 0, ty: i * 20 } }),
    );
    tags.push(w.sprite(id, 1, [...parts, w.showFrame(), w.end()]));
  }

  // A clip whose children come and go every frame: a part, then a shape.
  tags.push(
    w.sprite(26, 2, [
      w.place({ depth: 1, character: 10 }),
      w.showFrame(),
      w.remove(1),
      w.place({ depth: 2, character: 2 }),
      w.showFrame(),
      w.end(),
    ]),
  );
  // A clip of three frames for a button's state, a shape on them all.
  tags.push(
    w.sprite(27, 3, [
      w.place({ depth: 1, character: 1 }),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ]),
  );
  // A menu's row: a shape, and a button whose every state is a WalkPart.
  tags.push(
    w.button2(24, 10),
    w.sprite(23, 1, [
      w.place({ depth: 1, character: 1 }),
      w.place({ depth: 2, character: 24, matrix: { tx: 200 } }),
      w.showFrame(),
      w.end(),
    ]),
  );
  tags.push(
    w.doAbc(abc, "WalkBench"),
    w.symbolClass([
      [0, "WalkMain"],
      [10, "WalkPart"],
      [22, "WalkPanel"],
      [23, "WalkRow"],
      [26, "WalkChurn"],
      [27, "WalkStep"],
      [28, "WalkActed"],
      ...(old > 0 ? ([[40, "WalkOld"]] as [number, string][]) : []),
    ]),
  );
  for (let i = 0; i < rigs; i++) {
    tags.push(w.place({ depth: i + 1, character: i % 25 === 0 ? 21 : 20 }));
  }

  for (let i = 0; i < playing; i++) {
    tags.push(w.place({ depth: rigs + i + 1, character: 25, matrix: { tx: i * 10, ty: 400 } }));
  }

  for (let i = 0; i < churn; i++) {
    tags.push(
      w.place({ depth: rigs + playing + i + 1, character: 26, matrix: { tx: i * 10, ty: 500 } }),
    );
  }

  for (let i = 0; i < figures + acting; i++) {
    tags.push(
      w.place({
        depth: rigs + playing + churn + i + 1,
        character: i < figures ? 29 : 30,
        matrix: { tx: i * 10, ty: 200 },
      }),
    );
  }

  tags.push(w.showFrame(), w.showFrame(), w.end());
  return w.swf({ width: 800, height: 600, frameRate: 24, frameCount: 2, tags });
}

const swf = treeSwf();
const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const scripting = new Scripting(await createCodegen(wasm), { print: () => {} });
await scripting.loadLibraries(libraryAbcs());
const gc = (globalThis as { gc?: () => void }).gc;
gc?.();
const heapBefore = process.memoryUsage().heapUsed;
const player = new Player(swf, scripting);
await player.start();

const main = player.root.object as avm2.AsObject;
const call = (name: string, ...args: avm2.Value[]) =>
  scripting.rt.call(scripting.rt.getProperty(main, avm2.qname(avm2.publicNs, name)), main, ...args);
if (old > 0) {
  call("loadOld");
  const loaded = avm2.qname(avm2.publicNs, "oldLoaded");
  for (let i = 0; i < 200 && scripting.rt.getProperty(main, loaded) !== true; i++) {
    await scripting.settled();
    player.tick();
  }

  if (scripting.rt.getProperty(main, loaded) !== true) {
    throw new Error("the SWF of version 9 did not load");
  }
}

if (list > 0) {
  call("list", list, moving, scroll);
  player.tick();
  // Still over the first button of the list's twelfth row.
  player.pointer?.handle("move", { x: 310, y: 20 + 11 * 24 + 10 });
  player.tick();
}

if (orphans > 0) {
  call("keep", orphans);
  // Orphans once the frame that made them ends.
  player.tick();
}

let objects = 0;
const count = (o: { children?: readonly unknown[] }) => {
  objects++;
  for (const c of o.children ?? []) {
    count(c as { children?: readonly unknown[] });
  }
};
count(player.stage);

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
const time = async (f: () => void) => {
  const runs: number[] = [];
  for (let rep = 0; rep < reps; rep++) {
    // V8 keeps what a WeakRef was made of or read till the job ends: with
    // no pause between them, every object --churn placed and dropped.
    await new Promise((resolve) => setImmediate(resolve));
    const start = performance.now();
    for (let i = 0; i < frames; i++) {
      f();
    }

    runs.push(((performance.now() - start) * 1000) / frames);
  }

  return runs;
};

// How many ticks found their clips again, where this checkout counts them (display/advance.ts).
const advance = (await import("../../packages/player/dist/display/advance.js").catch(
  () => null,
)) as { walkChecks?: { refound: number } } | null;
// Warmed up first, so that the JIT has settled on both.
await time(() => player.tick());
await time(() => scripting.runFrameScripts(player.stage));
const refound = advance?.walkChecks?.refound ?? 0;
const ticks = await time(() => player.tick());
const refoundIn = (advance?.walkChecks?.refound ?? 0) - refound;
const walks = await time(() => scripting.runFrameScripts(player.stage));
const show = (runs: number[]) =>
  `median ${median(runs).toFixed(0)} us  (${runs.map((r) => r.toFixed(0)).join(", ")})`;
console.log(
  `${objects} objects under the stage, ${rigs} rigs, ${old} of version 9, ${playing} playing, ` +
    `${figures} figures, ${acting} acting, ${orphans} orphan panels, ${frames} frames x ${reps}`,
);
if (gc) {
  gc();
  const kb = (process.memoryUsage().heapUsed - heapBefore) / 1024;
  console.log(`  heap  ${kb.toFixed(0)} KB, ${((kb * 1024) / objects).toFixed(0)} bytes an object`);
}

console.log(`  tick  ${show(ticks)}`);
if (churn > 0) {
  const churning = scripting.rt.classNamed("WalkChurn", scripting.mainDomain);
  const heard = scripting.rt.getProperty(churning, avm2.qname(avm2.publicNs, "heard"));
  console.log(`  ADDED and REMOVED heard ${heard} times`);
}

if (advance?.walkChecks) {
  console.log(`  found again in ${refoundIn} of ${frames * reps} ticks`);
}

if (list > 0) {
  const overs = scripting.rt.getProperty(main, avm2.qname(avm2.publicNs, "overs"));
  console.log(
    `  list of ${list} rows, ${moving} moving${scroll ? ", scrolled" : ""}: ${overs} overs`,
  );
}

console.log(`  walk  ${show(walks)}`);

if (menu > 0) {
  const builds: number[] = [];
  for (let rep = 0; rep < reps + 2; rep++) {
    const start = performance.now();
    call("build", menu);
    const ms = performance.now() - start;
    if (rep >= 2) {
      builds.push(ms * 1000);
    }

    call("drop");
    // Played till the dropped menu is no orphan (Lifecycle's ORPHAN_FRAMES), as each build was
    // made in a player whose earlier menus had gone.
    for (let i = 0; i < 121; i++) {
      player.tick();
    }
  }

  console.log(`  menu of ${menu} rows, ${orphans} orphan panels  ${show(builds)}`);
}

if (gotos > 0) {
  call("steps", gotos);
  player.tick();
  let frame = 1;
  const sends = await time(() => {
    // Its first and last frames have a script to run.
    frame = 4 - frame;
    call("send", frame);
  });
  console.log(`  ${gotos} gotos, ${old} rigs of version 9  ${show(sends)}`);
}

if (state > 0) {
  call("state", state);
  player.tick();
  for (const frame of [1, 3]) {
    const shows: number[] = [];
    for (let rep = 0; rep < reps + 2; rep++) {
      call("away", frame);
      const start = performance.now();
      call("show");
      const ms = performance.now() - start;
      if (rep >= 2) {
        shows.push(ms * 1000);
      }
    }

    console.log(`  state of ${state} clips shown from frame ${frame}  ${show(shows)}`);
  }
}
