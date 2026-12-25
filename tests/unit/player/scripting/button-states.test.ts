// The state a button shows, its clips sent back to their first frames: what
// the rounds of frame scripts that takes visit, and what is let go of after.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createCodegen } from "@swf2es/codegen";
import { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../oracle/oracle.ts";
import type { MovieClip } from "../../../../packages/player/dist/display/display.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";

setFlagsFromString("--expose-gc");
const gc: () => void = runInNewContext("gc");

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-button-states/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/** ButtonStates.as played: `call` calls a method of its root's, for the clips it returns. */
async function played() {
  const source = readFileSync(new URL("./ButtonStates.as", import.meta.url), "utf8");
  const swf = w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 3, [w.showFrame(), w.showFrame(), w.showFrame(), w.end()]),
      w.button2Records(2, [
        { states: 1, character: 1 },
        { states: 1, character: 1 },
        { states: 2, character: 1 },
      ]),
      w.button2Records(3, [{ states: 1, character: 1 }]),
      w.doAbc(compiler(out)("ButtonStates", source)),
      w.symbolClass([
        [0, "Main"],
        [1, "Step"],
        [2, "Two"],
        [3, "One"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const errors: unknown[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    onUncaught: (error) => errors.push(error),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf, scripting);
  await player.start();
  const { rt } = scripting;
  const call = (name: string, ...args: avm2.Value[]): MovieClip[] => {
    const root = player.root.object as avm2.AsObject;
    const made = rt.callProperty(root, avm2.qname(avm2.publicNs, name), ...args);
    const steps = (made as avm2.AsObject | undefined)?.$a as avm2.AsObject[] | undefined;
    return (steps ?? []).map((step) => step.$display as MovieClip);
  };

  return { player, scripting, errors, call };
}

test("a round of frame scripts passes by the clips of a state sent back before, each of which has a round of its own", {
  skip: skip || (process.env.SWF2ES_CHECKED ? "the checked build walks them all" : false),
}, async () => {
  const { call } = await played();
  const count = 100;
  const clips = call("state", count);
  let reads = 0;
  for (const clip of clips) {
    let frame = clip.scriptedFrame;
    Object.defineProperty(clip, "scriptedFrame", {
      get: () => {
        reads++;
        return frame;
      },
      set: (scripted: number) => {
        frame = scripted;
      },
    });
  }

  call("show");
  assert.equal(clips.filter((clip) => clip.currentFrame === 1).length, count);
  // A few as each goes and runs its script; each round over all would read count * count.
  assert.ok(reads < 40 * count, `${reads} reads for ${count} clips`);
});

test("a button dropped is let go of, its states and their clips too, whatever threw as they were made", {
  skip,
}, async () => {
  const { player, scripting, errors, call } = await played();
  const { unstated } = scripting as unknown as { unstated: readonly unknown[] };
  const kept: [string, WeakRef<object>][] = [];
  const drop = (made: string | null, at: string) => {
    errors.length = 0;
    const what = `${made ?? "set"}, ${at || "nothing"}`;
    for (const clip of call("drop", at, made)) {
      const button = clip.parent?.parent ?? clip.stateOf?.[0];
      for (const o of [clip, clip.object, button, button?.object]) {
        if (o) {
          kept.push([what, new WeakRef(o)]);
        }
      }
    }

    assert.equal(unstated.length, 0, what);
    const root = player.root.object as avm2.AsObject;
    const caught = scripting.rt.getProperty(root, avm2.qname(avm2.publicNs, "caught"));
    return `${what}: ${errors.length} reported${caught ? `, caught ${caught}` : ""}`;
  };
  const places = ["", "a constructor", "a listener", "a script", "the restart", "its constructor"];
  assert.deepEqual(
    places.flatMap((at) => ["Two", "One", null].map((made) => drop(made, at))),
    [
      "Two, nothing: 0 reported",
      "One, nothing: 0 reported",
      "set, nothing: 0 reported",
      // The second clip's, where there is one.
      "Two, a constructor: 1 reported",
      "One, a constructor: 0 reported",
      "set, a constructor: 0 reported, caught a constructor",
      "Two, a listener: 2 reported",
      "One, a listener: 1 reported",
      "set, a listener: 2 reported",
      "Two, a script: 2 reported",
      "One, a script: 1 reported",
      "set, a script: 2 reported",
      // The first clip's script takes the second off; alone, it has no parent to ask.
      "Two, the restart: 0 reported, caught #2006",
      "One, the restart: 1 reported",
      "set, the restart: 0 reported, caught #2006",
      "Two, its constructor: 0 reported, caught its constructor",
      "One, its constructor: 0 reported, caught its constructor",
      // A plain SimpleButton's, which throws nothing.
      "set, its constructor: 0 reported",
    ],
  );

  call("forget");
  errors.length = 0;
  // Past the frames an orphan plays (ORPHAN_FRAMES).
  for (let i = 0; i < 125; i++) {
    player.tick();
  }

  // Collected till none is left, as V8's compiler, on a thread of its own, holds
  // what it read of them till its code is done. What leaks is there after them all.
  let left: string[] = [];
  for (let tries = 0; tries < 200; tries++) {
    // A task of its own too: what this one read of a WeakRef is held to its end.
    await setTimeout(tries < 10 ? 5 : 50);
    gc();
    left = [...new Set(kept.filter(([, ref]) => ref.deref()).map(([what]) => what))];
    if (left.length === 0) {
      break;
    }
  }

  assert.deepEqual(left, []);
});
