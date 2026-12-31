// What the rounds of frame scripts go by: only clips with a script to run,
// however many play on without one. Counted, not timed; and random scripts
// that run the same whether the rounds walk what is marked or everything.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { avm2 } from "@swf2es/runtime";
import type { MovieClip } from "../../../../packages/player/dist/display/display.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";
import { skip } from "../../as3-traces.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-due-scripts/", import.meta.url));

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

const FRAMES = 8;
const PARTS = 25;

/**
 * DueScripts.as played for a few frames: on a root with a script on each of
 * its two frames, a figure "plain" of clips of 8 frames without a script,
 * and one "acted" of clips with a script on their last frame.
 */
async function played() {
  const clip = (id: number) =>
    w.sprite(id, FRAMES, [...Array.from({ length: FRAMES }, () => w.showFrame()), w.end()]);
  const figure = (id: number, part: number) => {
    const parts = Array.from({ length: PARTS }, (_, i) =>
      w.place({ depth: i + 1, character: part }),
    );
    return w.sprite(id, 1, [...parts, w.showFrame(), w.end()]);
  };
  const swf = w.swf({
    width: 20,
    height: 20,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      clip(1),
      clip(2),
      figure(3, 1),
      figure(4, 2),
      w.doAbc(
        compiler(out)(
          "DueScripts",
          readFileSync(new URL("./DueScripts.as", import.meta.url), "utf8"),
        ),
      ),
      w.symbolClass([
        [0, "Main"],
        [2, "Acted"],
      ]),
      w.place({ depth: 1, character: 3, name: "plain" }),
      w.place({ depth: 2, character: 4, name: "acted" }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
  const scripting = new Scripting(await createCodegen(wasm), { print: () => {} });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await player.start();
  const { rt } = scripting;
  const root = player.root.object as avm2.AsObject;
  const name = (n: string) => avm2.qname(avm2.publicNs, n);
  const call = (method: string, ...args: avm2.Value[]) =>
    rt.callProperty(root, name(method), ...args);
  const parts = (figureName: string) =>
    (call("parts", figureName) as avm2.AsObject).$a as avm2.AsObject[];
  const main = rt.classNamed("Main", scripting.mainDomain);
  // Not in the declarations of @swf2es/player.
  const gone = scripting as unknown as {
    framesMarked: number;
    given: MovieClip[];
    scriptQueues: (MovieClip | null)[][];
  };
  /** The frames the rounds went by in `ticks` frames, and the scripts that ran in them. */
  const play = (ticks: number) => {
    const marked = gone.framesMarked;
    const ran = rt.getProperty(main, name("ran")) as number;
    for (let i = 0; i < ticks; i++) {
      player.tick();
    }

    return {
      marked: gone.framesMarked - marked,
      ran: (rt.getProperty(main, name("ran")) as number) - ran,
    };
  };
  play(2);
  return {
    play,
    call,
    parts,
    display: (part: avm2.AsObject) => part.$display as MovieClip,
    lifecycle: scripting.lifecycle,
    given: gone.given,
    /** The most clips a round has listed. */
    listed: () => Math.max(...gone.scriptQueues.map((queue) => queue.length)),
  };
}

test("a frame's scripts go by no clip that plays on without one", { skip }, async () => {
  const { play, call, parts, display } = await played();
  const acted = parts("acted");
  // Of the root's script each frame, and each acted clip's once in its eight: such a clip, or its
  // figure, is gone by once more, on the frame after its script's, as no round came back to it.
  const loops = 4;
  const all = play(FRAMES * loops);
  assert.equal(all.ran, FRAMES * loops + PARTS * loops);
  assert.ok(all.marked <= all.ran + PARTS * loops, `${all.marked} gone by for ${all.ran} scripts`);

  for (const part of acted) {
    call("takeAway", part);
  }

  play(2);
  assert.deepEqual(play(FRAMES * loops), { marked: FRAMES * loops, ran: FRAMES * loops });
  for (const part of [...acted, ...parts("plain")]) {
    assert.equal(display(part).scriptsDue, false);
    assert.equal(display(part).parent?.scriptsDue, false);
  }
});

test("a clip that has played on without a script runs one it is given, for its frame or the next", {
  skip,
}, async () => {
  const { play, call, parts } = await played();
  for (const part of parts("acted")) {
    call("takeAway", part);
  }

  const plain = parts("plain");
  play(3);
  call("give", plain[3], false);
  // The next round's, on that frame still, though the clip has moved on by the next tick: none.
  assert.equal(play(1).ran, 1);
  // A loop after, that frame's.
  assert.equal(play(FRAMES - 1).ran, FRAMES - 1 + 1);

  call("give", plain[7], true);
  assert.equal(play(1).ran, 2);
  assert.equal(play(1).ran, 1);
});

test("a clip off the display list too long to play runs a script it is given, and is let go of", {
  skip,
}, async () => {
  const { play, call, display, lifecycle, given } = await played();
  const orphan = call("orphan") as avm2.AsObject;
  play(130);
  assert.equal(lifecycle.stopped(display(orphan)), true);
  call("give", orphan, false);
  assert.equal(given.length, 1);
  assert.equal(play(1).ran, 1 + 1);
  assert.equal(given.length, 0);
  assert.equal(play(1).ran, 1);
});

test("clips off the display list too long to play, given scripts, are each listed once a round", {
  skip,
}, async () => {
  const { play, call, display, lifecycle, listed } = await played();
  const orphans = (call("orphans", 200) as avm2.AsObject).$a as avm2.AsObject[];
  play(130);
  assert.equal(lifecycle.stopped(display(orphans[0])), true);
  const before = listed();
  for (const orphan of orphans) {
    call("give", orphan, false);
  }

  assert.equal(play(1).ran, 1 + orphans.length);
  assert.ok(listed() <= before + orphans.length, `${listed()} listed`);
});

test("whether a clip has stopped is told of one in two buttons each in the other's state", {
  skip,
}, async () => {
  const { call, display, lifecycle } = await played();
  assert.equal(lifecycle.stopped(display(call("crossed") as avm2.AsObject)), false);
});

/**
 * ScriptFuzz.as' traces in `frames` frames from `seed`, in a SWF of
 * `version`: clips of clips, some their timelines take off, and buttons
 * with states of clips.
 */
async function fuzzed(seed: number, version: number, frames: number): Promise<string[]> {
  const shown = (frameTags: Uint8Array[][]) => [
    ...frameTags.flatMap((tags) => [...tags, w.showFrame()]),
    w.end(),
  ];
  const place = (depth: number, character: number) => w.place({ depth, character });
  const abc = compiler(out)(
    "ScriptFuzz",
    readFileSync(new URL("./ScriptFuzz.as", import.meta.url), "utf8"),
  );
  const swf = w.swf({
    version,
    // The seed, which the script reads from the stage.
    width: seed,
    height: 20,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 4, shown([[], [], [], []])),
      w.sprite(2, 3, shown([[place(1, 1)], [place(2, 1)], [w.remove(1)]])),
      w.sprite(
        3,
        5,
        shown([[place(1, 2), place(2, 1)], [], [w.remove(2), place(3, 2)], [], [place(4, 5)]]),
      ),
      w.button2Records(4, [
        { states: 1, character: 1 },
        { states: 2, character: 2 },
        { states: 4, character: 1 },
      ]),
      w.sprite(5, 2, shown([[place(1, 4)], []])),
      w.doAbc(abc),
      w.symbolClass([
        [0, "Main"],
        [1, "Leaf"],
        [2, "Limb"],
        [3, "Figure"],
        [4, "Knob"],
        [5, "Holder"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: (error) => lines.push(error instanceof Error ? error.message : "uncaught"),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await player.start();
  for (let i = 0; i < frames; i++) {
    player.tick();
  }

  return lines;
}

// SWF2ES_FUZZ_SEED and SWF2ES_FUZZ_STEPS: the first seed and how many of them. Checked, a round
// throws where the clips it finds by marks are not those with a script due that a walk of everything
// finds. When one is due is the player's own word: the player case random-scripts has Flash's.
test("random scripts run in the same order as where each round walks everything", {
  skip,
}, async () => {
  const first = Number(process.env.SWF2ES_FUZZ_SEED ?? 1);
  const count = Number(process.env.SWF2ES_FUZZ_STEPS ?? 3);
  const checked = Scripting.checkRounds;
  try {
    for (let seed = first; seed < first + count; seed++) {
      const version = [9, 10, 30][seed % 3];
      Scripting.checkRounds = false;
      const lines = await fuzzed(seed, version, 60);
      assert.ok(lines.length > 500, `${lines.length} lines of seed ${seed}`);
      Scripting.checkRounds = true;
      assert.deepEqual(await fuzzed(seed, version, 60), lines, `seed ${seed}`);
    }
  } finally {
    Scripting.checkRounds = checked;
  }
});
