// When what the queue holds runs before its turn (avm1/queue.ts), as Flash
// Player 32's projector traced it: the constructors of the clips in one a
// script attached run as code in no function gets back what it called, so
// that a function may set the clip up before them.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as w from "../../../swf-writer.ts";
import { actions, playSwf, take } from "./network.ts";

/** `panel`, a symbol holding a clip `box` of the class Box, which traces what `box.value` is by then. */
const panel = (source: string) =>
  w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1, name: "box" }), w.showFrame(), w.end()]),
      w.exportAssets([
        [1, "Box"],
        [2, "panel"],
      ]),
      actions(
        `function Box() { trace("Box " + this.value); }
        Box.prototype = new MovieClip();
        Object.registerClass("Box", Box);
        var made = 0;
        function none() { trace("none"); }
        function attach(value) {
          var clip = attachMovie("panel", "p" + made, made);
          made++;
          clip.box.value = value;
          trace("attached");
        }
        function show(value) { attach(value); trace("shown"); none(); }
        ${source}`,
        8,
      ),
      w.showFrame(),
      w.end(),
    ],
  });

test("constructors wait for the function code in no function called, as in Flash", async () => {
  const cases: Record<string, string[]> = {
    "attach(1);": ["attached", "Box 1", "after"],
    "show(2);": ["attached", "shown", "none", "Box 2", "after"],
    "new show(3);": ["attached", "shown", "none", "Box 3", "after"],
    "var o = {show: show}; new o.show(4);": ["attached", "shown", "none", "Box 4", "after"],
    // A native's calls are none of the code's own: the next function it calls has them run.
    "show.call(null, 5);": ["attached", "shown", "none", "after", "none", "Box 5"],
    "show.apply(null, [6]); trace('native');": [
      "attached",
      "shown",
      "none",
      "native",
      "after",
      "none",
      "Box 6",
    ],
  };
  for (const [source, expected] of Object.entries(cases)) {
    const movie = await playSwf(panel(`${source} trace("after"); none();`));
    try {
      const lines = take(movie);
      const end = lines.lastIndexOf("none");
      assert.deepEqual(expected.at(-1)?.startsWith("Box") ? lines : lines.slice(0, end), expected);
    } finally {
      movie.player.destroy();
    }
  }
});
