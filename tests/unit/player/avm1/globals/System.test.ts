// System.setClipboard in node: what it gives the host, and when.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Clipboard } from "../../../../../packages/player/dist/scripting/clipboard.js";
import { play, take } from "../network.ts";

const source = `var l = {}; var n = 0;
var values = ["one", 5, undefined, {toString: function () { return "own"; }}, "", "last"];
l.onMouseUp = function () { trace(System.setClipboard(values[n])); n++; };
l.onKeyDown = function () { System.setClipboard(); System.setClipboard("key"); };
Mouse.addListener(l); Key.addListener(l);
System.setClipboard("no gesture");
onEnterFrame = function () { System.setClipboard("no gesture"); };`;

test("setClipboard gives its argument as a string, from a user's event alone", async () => {
  const written: unknown[] = [];
  const p = await play(source, { clipboard: { write: (data) => written.push(data) } });
  p.player.tick();
  assert.deepEqual(written, []);

  for (let i = 0; i < 6; i++) {
    p.player.pointer?.handle("down", { x: 1, y: 1 });
    p.player.pointer?.handle("up", { x: 1, y: 1 });
  }

  // An empty string leaves it, as Flash Player 32 does.
  assert.deepEqual(
    written.splice(0),
    ["one", "5", "undefined", "own", "last"].map((text) => ({ text })),
  );
  assert.deepEqual(take(p), Array(6).fill("undefined"));

  p.player.keyboard?.handle("down", { keyCode: 65, charCode: 97 });
  assert.deepEqual(written, [{ text: "key" }]);
  assert.deepEqual(p.errors, []);
});

test("setClipboard does nothing without a host's clipboard, or where the host refuses", async () => {
  const refuses = () => {
    throw new Error("refused");
  };

  for (const clipboard of [null, { write: refuses }]) {
    const p = await play(source, { clipboard });
    p.player.pointer?.handle("up", { x: 1, y: 1 });
    assert.deepEqual(take(p), ["undefined"]);
    assert.deepEqual(p.errors, []);
  }
});

test("a movie AS3 holds writes the clipboard AS3's scripts see", async () => {
  const written: unknown[] = [];
  const clipboard = new Clipboard({ write: (data) => written.push(data) });
  clipboard.set("air:serialization:mine", 1);
  const p = await play(source, { clipboard });
  p.player.pointer?.handle("up", { x: 1, y: 1 });
  assert.deepEqual(written, [{ text: "one" }]);
  assert.deepEqual([...clipboard.contents], [["air:text", "one"]]);
});
