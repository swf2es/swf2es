// When a clip first plays on (avm1/playing-clips.ts), as Flash Player 32's
// projector traced it: from SWF 10 what the first frame of a clip a script
// attaches or duplicates places sits out a frame, its enterFrame with it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { flashAssembler, script } from "../../../avm1-script.ts";
import * as w from "../../../swf-writer.ts";
import { actions, frames, playSwf } from "./network.ts";

const ENTER_FRAME = 1 << 1;

/** `character` as `name`, whose enterFrame clip action traces the root's frame. */
const placed = (version: number, depth: number, character: number, name: string) =>
  w.place({
    depth,
    character,
    name,
    clipActions: w.clipActions(version, [
      {
        events: ENTER_FRAME,
        actions: [
          ...script(
            `trace(this + " e@" + _root._currentframe);`,
            version,
          )(flashAssembler())
            .end()
            .bytes(),
        ],
      },
    ]),
  });

/** A sprite of three frames, each tracing its number and the root's frame, `inside` on its first. */
const clip = (version: number, id: number, inside: Uint8Array[] = [], later: Uint8Array[] = []) =>
  w.sprite(
    id,
    3,
    [1, 2, 3].flatMap((n) => [
      ...(n === 1 ? inside : n === 2 ? later : []),
      actions(`trace(this + " ${n}@" + _root._currentframe); ${n === 3 ? "stop();" : ""}`, version),
      w.showFrame(),
    ]),
  );

/**
 * What each clip traces in a SWF of `version` that runs `source` on its
 * second frame of five: `a`, a clip of "Actor", has a clip `m` on its
 * first frame, with a clip `c` on its own, and a clip `s` from its second.
 */
async function traced(version: number, source: string): Promise<Record<string, string>> {
  const defined = [
    clip(version, 1),
    clip(version, 2, [placed(version, 1, 1, "c")]),
    clip(version, 3, [placed(version, 1, 2, "m")], [placed(version, 2, 1, "s")]),
    w.sprite(4, 2, [
      actions("stop();", version),
      w.showFrame(),
      placed(version, 1, 2, "m"),
      actions("stop();", version),
      w.showFrame(),
    ]),
    w.exportAssets([
      [2, "Middle"],
      [3, "Actor"],
      [4, "Goto"],
    ]),
  ];
  const last = [actions("stop();", version)];
  const played = await playSwf(
    frames(version, [defined, [actions(source, version)], [], [], last]),
  );
  for (let i = 0; i < 4; i++) {
    played.player.tick();
  }

  const lines: Record<string, string> = {};
  for (const line of played.lines) {
    const [path, what] = line.split(" ");
    const name = path.replace("_level0.", "");
    lines[name] = lines[name] === undefined ? what : `${lines[name]} ${what}`;
  }

  assert.deepEqual(played.errors, []);
  return lines;
}

const AT_ONCE = "1@2 e@3 2@3 e@4 3@4 e@5";
const LATE = "1@2 e@4 2@4 e@5 3@5";
const OWN = "1@2 2@3 3@4";
const SECOND = "1@3 e@4 2@4 e@5 3@5";

test("from SWF 10 what an attached clip's first frame places plays on a frame late", async () => {
  const attach = `_root.attachMovie("Actor", "a", 5);`;
  assert.deepEqual(await traced(9, attach), {
    "a.m.c": AT_ONCE,
    "a.m": AT_ONCE,
    a: OWN,
    "a.s": SECOND,
  });
  for (const version of [10, 15]) {
    assert.deepEqual(await traced(version, attach), {
      "a.m.c": LATE,
      "a.m": LATE,
      a: OWN,
      "a.s": SECOND,
    });
  }
});

test("so does what a duplicate's does, and what is attached to one attached", async () => {
  const twice = `_root.attachMovie("Middle", "a", 5); a.attachMovie("Middle", "b", 7);
    a.duplicateMovieClip("d", 9);`;
  assert.deepEqual(await traced(10, twice), {
    "a.c": LATE,
    a: OWN,
    "a.b.c": LATE,
    "a.b": OWN,
    "d.c": LATE,
    d: OWN,
  });
});

test("its onEnterFrame waits too, and a goto of it goes at once", async () => {
  const source = `_root.attachMovie("Actor", "a", 5);
    a.m.onEnterFrame = function () { trace(this + " M@" + _root._currentframe); };
    a.m.gotoAndPlay(2);`;
  assert.deepEqual(await traced(10, source), {
    "a.m.c": LATE,
    "a.m": "1@2 2@2 e@4 M@4 3@4 e@5 M@5",
    a: OWN,
    "a.s": SECOND,
  });
});

test("what a goto places in an attached clip does not wait", async () => {
  const source = `_root.attachMovie("Goto", "g", 5); g.gotoAndStop(2);`;
  assert.deepEqual(await traced(10, source), { "g.m.c": AT_ONCE, "g.m": AT_ONCE });
});
