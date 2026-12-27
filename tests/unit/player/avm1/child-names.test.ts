// The names a container keeps of its children (avm1/paths.ts' ChildNames)
// against a plain search of them, after every frame of a script that makes,
// removes, sorts and renames clips, buttons and fields at random, over a
// timeline that places, renames and removes some itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { childByName } from "../../../../packages/player/dist/avm1/paths.js";
import { Container, type DisplayObject } from "../../../../packages/player/dist/display/display.js";
import * as w from "../../../swf-writer.ts";
import { actions, frames, playSwf } from "./network.ts";

const FRAMES = 150;

/** Two holders and the root, `held` clips to ask, and a few steps a frame. */
const SOURCE = `
seed = SEED;
pick = function(n) { seed = (seed * 1103 + 12345) % 65521; return seed % n; };
names = ["a", "A", "b", "slot", "a.b", "a..b", ""];
_root.attachMovie("frames", "h1", 1000);
_root.attachMovie("frames", "h2", 1001);
held = new Array();
holder = function() { var n = pick(3); return n == 0 ? _root : _root["h" + n]; };
where = function(c) { var p = {x: 0, y: 0}; c.localToGlobal(p); return c.hitTest(p.x, p.y); };
step = function() {
  var what = pick(9);
  var name = names[pick(7)];
  var depth = 10 + pick(9);
  var i = pick(12);
  if (what < 2) { held[i] = holder().attachMovie("frames", name, depth); }
  else if (what == 2) { held[i] = holder().attachMovie("button", name, depth); }
  else if (what == 3) { holder().createTextField(name, depth, 0, 0, 10, 10); }
  else if (what == 4) { held[i]._name = name; }
  else if (what == 5) { held[i].swapDepths(depth); }
  else if (what == 6) { held[i].swapDepths(held[pick(12)]); }
  else if (what == 7) { held[i].onUnload = function() {}; removeMovieClip(held[i]); }
  else { held[i].removeMovieClip(); }
  where(held[pick(12)]);
};
_root.createEmptyMovieClip("ticker", 5000).onEnterFrame = function() {
  for (var i = 0; i < 12; i++) { step(); }
  h1.gotoAndStop(1 + pick(3));
};`;

/** Each child's name, in both cases, and one no child has, asked of every container that keeps them. */
function check(d: DisplayObject, caseSensitive: boolean): number {
  if (!(d instanceof Container)) {
    return 0;
  }

  let asked = 0;
  const { names } = d;
  for (const child of d.children) {
    if (names !== null) {
      for (const name of [child.name, child.name.toUpperCase(), "none"]) {
        // With something to accept, childByName searches.
        const first = childByName(d, name, caseSensitive, () => true);
        assert.equal(names.find(name) === first, true, `"${name}" of "${d.name}"`);
        asked++;
      }
    }

    asked += check(child, caseSensitive);
  }

  return asked;
}

for (const version of [6, 8]) {
  test(`SWF ${version}: a container's names find the children a search finds`, async () => {
    const shape = w.shape({
      id: 1,
      bounds: [0, 200, 0, 200],
      fills: [0xff0000],
      paths: [{ fill1: 1, commands: [{ move: [0, 0] }, { line: [200, 0] }, { line: [0, 200] }] }],
    });
    const empty = w.sprite(2, 1, [w.showFrame(), w.end()]);
    // Its children come, go and change their names as it plays and is sent about.
    const timeline = w.sprite(3, 3, [
      w.place({ depth: 1, character: 1 }),
      w.place({ depth: 2, character: 2, name: "a" }),
      w.place({ depth: 3, character: 2, name: "slot" }),
      w.showFrame(),
      w.place({ depth: 3, move: true, name: "b" }),
      w.place({ depth: 4, character: 2, name: "a" }),
      w.showFrame(),
      w.remove(2),
      w.place({ depth: 5, character: 2 }),
      w.showFrame(),
      w.end(),
    ]);
    const exported = w.exportAssets([
      [3, "frames"],
      [4, "button"],
    ]);
    const defined = [shape, empty, timeline, w.button2(4, 1), exported];

    for (let seed = 1; seed <= 4; seed++) {
      const script = actions(SOURCE.replace("SEED", String(seed * 977)), version);
      const p = await playSwf(frames(version, [[...defined, script, actions("stop();", version)]]));
      let asked = 0;
      for (let frame = 0; frame < FRAMES; frame++) {
        p.player.tick();
        asked += check(p.player.root, version > 6);
      }

      assert.deepEqual(p.errors, []);
      assert.ok(asked > 10000, `${asked} asked`);
    }
  });
}
