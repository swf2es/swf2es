// Which clips the pointer takes as buttons (avm1/input.ts' buttonMode):
// one with onPress or another of the pointer's methods, its own or a
// prototype's however it came by it; not one of the methods' names on a
// child, nor in another case, nor the root's. All in the frame that gives
// them, in which each clip is looked up as it is asked; handlers.test.ts
// has what it remembers after.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MovieClip } from "../../../../packages/player/dist/display/display.js";
import { play } from "./network.ts";

/** Whether clip `name` is a button once `source` has run after clips c0 and c1 are made, in a SWF of `version`. */
async function button(source: string, name = "c0", version = 8): Promise<boolean> {
  const p = await play(
    `_root.createEmptyMovieClip("c0", 0); _root.createEmptyMovieClip("c1", 1);
    ${source}
    stop();`,
    {},
    version,
  );
  assert.deepEqual(p.errors, []);
  const clip =
    name === "_root" ? p.player.root : p.player.root.children.find((d) => d.name === name);
  assert.ok(clip);
  return p.avm1.input.buttonMode(clip as MovieClip);
}

test("a clip's own pointer methods make it a button, until they are deleted", async () => {
  assert.equal(await button(""), false);
  assert.equal(await button("c0.onRelease = function() {};"), true);
  assert.equal(await button("c0.onRelease = function() {}; delete c0.onRelease;"), false);
  // Another clip's do not.
  assert.equal(await button("c1.onPress = function() {};"), false);
  // The root is never one.
  assert.equal(await button("_root.onPress = function() {};", "_root"), false);
});

test("a prototype's pointer methods make a clip a button, whenever it gains them", async () => {
  assert.equal(await button("var plain = {}; c0.__proto__ = plain;"), false);
  assert.equal(
    await button("var plain = {}; c0.__proto__ = plain; plain.onPress = function() {};"),
    true,
  );
  assert.equal(
    await button("var marked = {onRollOver: function() {}}; c0.__proto__ = marked;"),
    true,
  );
  assert.equal(
    await button(
      "var marked = {onRollOver: 1}; c0.__proto__ = marked; c0.__proto__ = MovieClip.prototype;",
    ),
    false,
  );
  // MovieClip's prototype, for every clip; then gone again.
  assert.equal(await button("MovieClip.prototype.onDragOut = function() {};", "c1"), true);
  assert.equal(
    await button(
      "MovieClip.prototype.onDragOut = function() {}; delete MovieClip.prototype.onDragOut;",
      "c1",
    ),
    false,
  );
});

// Flash Player 32 at SWF 6, 7, 8 and 10, asked by Selection.setFocus.
test("a child named as a pointer method makes a clip no button", async () => {
  for (const version of [6, 8]) {
    assert.equal(await button('c0.createEmptyMovieClip("onPress", 1);', "c0", version), false);
  }
});

test("names begin with a small on, the rest in any case, in every version", async () => {
  for (const version of [6, 7, 8]) {
    const is = (source: string) => button(source, "c0", version);
    assert.equal(await is("c0.onRELEASE = function() {};"), true);
    assert.equal(await is("c0.onrelease = 1;"), true);
    assert.equal(await is("c0.OnRelease = function() {};"), false);
    assert.equal(await is("var shouty = {ONROLLOUT: 1}; c0.__proto__ = shouty;"), false);
    assert.equal(await is("var quiet = {onrollout: 1}; c0.__proto__ = quiet;"), true);
    assert.equal(await is(""), false);
  }
});
