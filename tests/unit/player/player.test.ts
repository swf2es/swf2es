import assert from "node:assert/strict";
import { test } from "node:test";
import { Player } from "../../../packages/player/dist/player.js";
import { rectPath } from "../../player/cases/common.ts";
import * as w from "../../swf-writer.ts";
import { actions, playSwf, take } from "./avm1/network.ts";

test("advance plays what the time is worth and says how many frames; changes counts them", () => {
  const swf = w.swf({
    width: 10,
    height: 10,
    frameRate: 10,
    frameCount: 3,
    tags: [w.showFrame(), w.showFrame(), w.showFrame(), w.end()],
  });
  const player = new Player(swf);
  const before = player.changes;

  // Less than a frame's 100 ms: nothing played, nothing to draw.
  assert.equal(player.advance(60), 0);
  assert.equal(player.changes, before);

  // With what was kept, a frame's worth.
  assert.equal(player.advance(50), 1);
  assert.equal(player.changes, before + 1);
});

const SQUARE = w.shape({
  id: 1,
  bounds: [0, 400, 0, 400],
  fills: [0xff0000],
  paths: [{ fill1: 1, commands: rectPath(0, 0, 20, 20) }],
});

/**
 * How often `Player.changes` moves for `input` to an AVM1 movie of a clip
 * `b` at (0, 0) to (20, 20) and an input field `f` under it, playing
 * `source`, with no frame between; what the scripts trace shows it was heard.
 */
async function redraws(source: string, input: (player: Player) => void): Promise<number> {
  const played = await playSwf(
    w.swf({
      version: 8,
      width: 100,
      height: 100,
      frameRate: 1,
      frameCount: 1,
      tags: [
        w.fileAttributes(false),
        SQUARE,
        w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
        w.editText(3, "", 1000, 400),
        w.place({ depth: 1, character: 2, name: "b" }),
        w.place({ depth: 2, character: 3, name: "f", matrix: { ty: 1000 } }),
        actions(source, 8),
        w.showFrame(),
        w.end(),
      ],
    }),
  );
  const { player } = played;
  try {
    player.tick();
    take(played);
    const before = player.changes;
    input(player);
    assert.deepEqual(take(played).slice(-1), ["heard"], source);
    return player.changes - before;
  } finally {
    player.destroy();
  }
}

const press = (x: number, y: number) => (player: Player) => {
  player.pointer?.handle("move", { x, y });
  player.pointer?.handle("down", { x, y, button: 0 });
};
const key =
  (keyCode: number, charCode = 0) =>
  (player: Player) => {
    player.keyboard?.handle("down", { keyCode, charCode });
  };
const HEARD = "trace('heard');";
const handler = (event: string) => `b.${event} = function () { b._x = 50; ${HEARD} };`;
const listener = (event: string, of: "Key" | "Mouse") =>
  `var o = new Object(); o.${event} = function () { b._x = 50; ${HEARD} }; ${of}.addListener(o);`;

test("what keys, presses and drags change shows at the next frame, as in Flash Player 32", async () => {
  const cases: [string, string, (player: Player) => void][] = [
    ["a key", listener("onKeyDown", "Key"), key(65, 97)],
    ["a press on nothing", listener("onMouseDown", "Mouse"), press(90, 5)],
    ["a move", listener("onMouseMove", "Mouse"), press(90, 5)],
    ["a clip's onMouseDown", handler("onMouseDown"), press(90, 5)],
    [
      "typing",
      `Selection.setFocus(f); f.onChanged = function () { ${HEARD} };`,
      (player) => player.keyboard?.text({ keyCode: 0, charCode: 109 }),
    ],
    ["a press on a field", `f.onSetFocus = function () { ${HEARD} };`, press(5, 55)],
    [
      "a selection",
      `f.text = "abcdef"; var o = new Object();
o.onMouseUp = function () { if (Selection.getEndIndex() - Selection.getBeginIndex() > 0) { ${HEARD} } };
Mouse.addListener(o);`,
      (player) => {
        press(2, 55)(player);
        player.pointer?.handle("move", { x: 60, y: 55, buttons: 1 });
        player.pointer?.handle("up", { x: 60, y: 55, button: 0 });
      },
    ],
    [
      "a drag",
      `b.startDrag(); var o = new Object();
o.onMouseUp = function () { if (b._x > 0) { ${HEARD} } }; Mouse.addListener(o);`,
      (player) => {
        player.pointer?.handle("move", { x: 15, y: 15 });
        player.pointer?.handle("move", { x: 95, y: 5 });
        player.pointer?.handle("up", { x: 95, y: 5, button: 0 });
      },
    ],
  ];
  for (const [name, source, input] of cases) {
    assert.equal(await redraws(source, input), 0, name);
  }
});

test("a button's events and the focus's rectangle show at once, as in Flash Player 32", async () => {
  const over = (player: Player) => player.pointer?.handle("move", { x: 5, y: 5 });
  assert.equal(await redraws(handler("onRollOver"), over), 1);
  assert.ok((await redraws(handler("onPress"), press(5, 5))) > 0);
  const tab = (player: Player) => player.keyboard?.handle("down", { keyCode: 9, charCode: 9 });
  const focused = `b.tabEnabled = true; b.onSetFocus = function () { ${HEARD} };`;
  assert.ok((await redraws(focused, tab)) > 0);

  const enter = (player: Player) => {
    tab(player);
    // What Tab itself draws is counted as `changes` is read.
    const before = player.changes;
    key(13, 13)(player);
    assert.ok(player.changes > before);
  };
  await redraws(`${handler("onPress")} b.tabEnabled = true;`, enter);
});

test("AVM1's updateAfterEvent shows a clip's changes at once, and a listener's not", async () => {
  const asks = (source: string) => source.replace(HEARD, `${HEARD} updateAfterEvent();`);
  assert.equal(await redraws(asks(handler("onMouseDown")), press(90, 5)), 1);
  assert.equal(await redraws(asks(listener("onMouseDown", "Mouse")), press(90, 5)), 0);
  assert.equal(await redraws(asks(listener("onKeyDown", "Key")), key(65, 97)), 0);
});

test("a destroyed player plays no more frames", () => {
  const swf = w.swf({
    width: 10,
    height: 10,
    frameRate: 10,
    frameCount: 3,
    tags: [w.showFrame(), w.showFrame(), w.showFrame(), w.end()],
  });
  const player = new Player(swf);
  player.tick();
  const changes = player.changes;

  player.destroy();
  assert.ok(player.destroyed);
  assert.equal(player.advance(1000), 0);
  player.tick();
  assert.equal(player.changes, changes);
  assert.equal(player.root.currentFrame, 2);
});
