// What scripts make and take away (avm1/clips.ts), as Flash Player 32's
// projector traced it.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as w from "../../../swf-writer.ts";
import { actions, frames, playSwf, take } from "./network.ts";

/** A square of 20 pixels, a clip of it, and what a SWF may export besides. */
const DEFINED = [
  w.shape({
    id: 1,
    bounds: [0, 400, 0, 400],
    fills: [0xff0000],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [400, 0] },
          { line: [400, 400] },
          { line: [0, 400] },
          { line: [0, 0] },
        ],
      },
    ],
  }),
  w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
  w.fontName(3, "Arial"),
  w.binaryData(4, new Uint8Array(4)),
  w.exportAssets([
    [1, "shape"],
    [2, "clip"],
    [3, "font"],
    [4, "data"],
  ]),
];

/** What `scripts` trace, each a frame of a SWF of `version`, over the frames after them too. */
async function traced(version: number, ...scripts: string[]): Promise<string[]> {
  const played = await playSwf(
    frames(
      version,
      scripts.map((s, i) => [
        ...(i === 0 ? DEFINED : []),
        actions(i === scripts.length - 1 ? `${s} stop();` : s, version),
      ]),
    ),
  );
  for (let i = 0; i < scripts.length; i++) {
    played.player.tick();
  }

  return take(played);
}

test("attachMovie of what is no clip gives the clip it is called on, and takes the depth", async () => {
  const attach = (name: string) =>
    `r = c.attachMovie("${name}", "${name}", 1); trace(r + " " + typeof(c.${name}) + " " + c._width);`;
  const source = `
    createEmptyMovieClip("c", 1);
    ${["shape", "clip", "font", "data", "none"].map(attach).join("\n")}
    trace(_root.attachMovie("shape", "s", 2));`;
  assert.deepEqual(await traced(8, source), [
    "_level0.c movieclip 20",
    "_level0.c.clip movieclip 20",
    "_level0.c movieclip 0",
    "_level0.c movieclip 0",
    "undefined undefined 0",
    "_level0",
  ]);
  assert.deepEqual(await traced(5, `trace(typeof(_root.attachMovie("shape", "s", 2)));`), [
    "undefined",
  ]);
});

for (const version of [6, 8, 10]) {
  test(`SWF ${version}: nothing takes away a clip a script is still making`, async () => {
    // Each constructor, or onConstruct, tries it another way; `then` tries it once it is made.
    const ways: Record<string, string> = {
      Method: "this.removeMovieClip();",
      Action: "removeMovieClip(this);",
      Function: "gone(this);",
      Swapped: "this.swapDepths(500); this.removeMovieClip();",
      Attached: `_root.attachMovie("shape", "over", this.getDepth());`,
      Emptied: `trace(typeof(_root.createEmptyMovieClip("over", this.getDepth())));`,
      Field: `_root.createTextField("over", this.getDepth(), 0, 0, 9, 9);`,
      Duplicated: `trace(typeof(_root.o.duplicateMovieClip("over", this.getDepth())));`,
    };
    const names = Object.keys(ways);
    const lines = await traced(
      version,
      `
      gone = function (c) { c.removeMovieClip(); };
      createEmptyMovieClip("o", 900);
      ${names
        .map(
          (n, i) => `
      ${n} = function () { ${ways[n]} trace("${n} " + this); };
      ${n}.prototype = new MovieClip();
      Object.registerClass("clip", ${n});
      r = attachMovie("clip", "c${i}", ${i + 1}); trace(typeof(r) + typeof(over));`,
        )
        .join("\n")}
      Object.registerClass("clip", null);
      MovieClip.prototype.onConstruct = function () { this.removeMovieClip(); this._parent.removeMovieClip(); };
      createEmptyMovieClip("made", 100); trace(typeof(made));
      delete MovieClip.prototype.onConstruct;
      Holder = function () {
        var made = typeof(this.createEmptyMovieClip("inner", 9));
        this.inner.removeMovieClip();
        trace(made + " " + typeof(this.inner));
      };
      Holder.prototype = new MovieClip();
      Object.registerClass("clip", Holder);
      attachMovie("clip", "holder", 101);`,
      `trace(${names.map((_, i) => `typeof(c${i})`).join(' + " " + ')});
      c0.removeMovieClip(); trace(typeof(c0)); made.removeMovieClip(); trace(typeof(made));`,
    );
    const kind = "movieclip";
    assert.deepEqual(lines, [
      ...names.flatMap((n, i) => [
        ...(n === "Emptied" || n === "Duplicated" ? ["undefined"] : []),
        `${n} _level0.c${i}`,
        `${kind}undefined`,
      ]),
      kind,
      `${kind} undefined`,
      names.map(() => kind).join(" "),
      "undefined",
      "undefined",
    ]);
  });
}
