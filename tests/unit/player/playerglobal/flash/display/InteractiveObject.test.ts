import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { playerNatives } from "../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

// A menu or a request set reads back, and anything else throws #1034: the
// `small-natives` player case, which needs the classes loaded.
test("an object's contextMenu, and a menu's link, are null at first and after null or undefined", async () => {
  const s = new Scripting(await createCodegen(wasm));
  const natives = playerNatives(s);
  for (const [cls, name] of [
    ["flash.display::InteractiveObject", "contextMenu"],
    ["flash.ui::ContextMenu", "link"],
  ]) {
    const get = natives[`${cls}#get:${name}`](s.rt);
    const set = natives[`${cls}#set:${name}`](s.rt);
    const o = {};
    assert.equal(get.call(o), null);
    set.call(o, undefined);
    assert.equal(get.call(o), null);
    set.call(o, null);
    assert.equal(get.call(o), null);
  }
});

// As Flash Player 32 traces them, at versions 9 to 30.
test("a tabIndex below -1 throws and leaves the one there, and focusRect is true, false or null", async () => {
  const s = new Scripting(await createCodegen(wasm));
  const natives = playerNatives(s);
  const accessors = (name: string) => ({
    get: natives[`flash.display::InteractiveObject#get:${name}`](s.rt),
    set: natives[`flash.display::InteractiveObject#set:${name}`](s.rt),
  });
  const o = {};
  const index = accessors("tabIndex");
  assert.equal(index.get.call(o), -1);
  for (const [given, kept] of [
    [5, 5],
    [-1, -1],
    [1.5, 1],
    [4294967295, -1],
    [undefined, 0],
  ]) {
    index.set.call(o, given);
    assert.equal(index.get.call(o), kept);
  }

  // The error's class needs builtin loaded: its message, asked for, tells enough.
  const told: unknown[] = [];
  s.rt.error = (...args) => {
    told.push(args);
    return new Error("thrown");
  };
  for (const given of [-2, -2147483648, 2147483648]) {
    assert.throws(() => index.set.call(o, given), /thrown/);
    assert.equal(index.get.call(o), 0);
  }

  assert.deepEqual(told[0], ["RangeError", 2027, "tabIndex", -2]);

  const rect = accessors("focusRect");
  assert.equal(rect.get.call(o), null);
  for (const [given, kept] of [
    [true, true],
    [false, false],
    [undefined, null],
    [1, false],
    [null, null],
    ["true", false],
    [{}, false],
  ]) {
    rect.set.call(o, given);
    assert.equal(rect.get.call(o), kept);
  }
});
