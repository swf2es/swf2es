// What the callbacks that come between frames remove (avm1/callbacks.ts'
// `unqueued`), each measured alone in Flash Player 32's projector, driven
// over VNC, or in adl: a clip with an onUnload that a timer's, LoadVars' or
// a listener's code removes is there until the code returns, then gone, and
// gets no unload; one that the queue's code removes, an input's handler's or
// a clip's onData, has it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MovieClip } from "../../../../packages/player/dist/display/display.js";
import type { Keyboard } from "../../../../packages/player/dist/input/keyboard.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import * as w from "../../../swf-writer.ts";
import { files, type Played, play, take } from "./network.ts";

/** A clip `v` with an onUnload, and `gone(tag)`, which removes it and traces whether it is still there. */
const SOURCE = `var r = _root;
r.createEmptyMovieClip("v", 10); r.v.onUnload = function () { trace("unload"); };
function there() { return r.v != undefined; }
function gone(tag) { r.v.removeMovieClip(); trace(tag + " " + there()); }
`;

const text = (s: string) => new TextEncoder().encode(s);
const FILES = files({ "v.txt": text("x=1"), "x.xml": text("<a/>") });

const at = { x: 5, y: 5 };
const press = async (p: Played) => {
  p.player.pointer?.handle("move", at);
  p.player.pointer?.handle("down", { ...at, button: 0 });
};
const deliver = (p: Played) => p.deliver();
const rootMenu = (p: Played) =>
  p.avm1.menu({ target: p.player.root, link: null }, p.player.keyboard as Keyboard);

/** Each callback: its name, the script that asks for it, and what brings it. */
type Row = [string, string, (p: Played) => Promise<void> | void];

const DIRECT: Row[] = [
  [
    "timer",
    `var i = setInterval(function () { clearInterval(i); gone("timer"); }, 60);`,
    (p) => {
      p.player.tick();
      p.player.tick();
    },
  ],
  [
    "LoadVars",
    `var a = new LoadVars(); a.onLoad = function () { gone("LoadVars"); }; a.load("v.txt");`,
    deliver,
  ],
  ["XML", `var a = new XML(); a.onLoad = function () { gone("XML"); }; a.load("x.xml");`, deliver],
  [
    "XMLSocket",
    `var a = new XMLSocket(); a.onConnect = function () { gone("XMLSocket"); }; a.connect("h", 1024);`,
    deliver,
  ],
  [
    "LocalConnection",
    `var a = new LocalConnection(); a.told = function () { gone("LocalConnection"); }; a.connect("_c"); a.send("_c", "told");`,
    deliver,
  ],
  [
    "onStatus",
    `var a = new LocalConnection(); a.onStatus = function () { gone("onStatus"); }; a.send("_nobody", "told");`,
    deliver,
  ],
  [
    "onResize",
    `Stage.scaleMode = "noScale"; var a = {onResize: function () { gone("onResize"); }}; Stage.addListener(a);`,
    (p) => p.avm1.stageResized(),
  ],
  [
    "menu",
    `var a = new ContextMenu(function () { gone("menu"); }); _root.menu = a;`,
    (p) => void rootMenu(p),
  ],
  [
    "item",
    `var a = new ContextMenu(); a.customItems.push(new ContextMenuItem("Do it", function () { gone("item"); })); _root.menu = a;`,
    (p) =>
      rootMenu(p)
        ?.items.find((i) => i.caption === "Do it")
        ?.select(),
  ],
  [
    "onSetFocus",
    `r.createTextField("t", 5, 0, 0, 10, 10); r.t.type = "input"; r.t.onSetFocus = function () { gone("onSetFocus"); };`,
    press,
  ],
];

const QUEUED: Row[] = [
  [
    "onData",
    `r.createEmptyMovieClip("c", 5); r.c.onData = function () { gone("onData"); }; r.c.loadVariables("v.txt");`,
    deliver,
  ],
  [
    "onLoadError",
    `var a = new MovieClipLoader(); a.onLoadError = function () { gone("onLoadError"); }; r.createEmptyMovieClip("c", 5); a.loadClip("none.swf", r.c);`,
    async (p) => {
      await p.deliver();
      p.player.tick();
    },
  ],
  [
    "onMouseDown",
    `var a = {onMouseDown: function () { gone("onMouseDown"); }}; Mouse.addListener(a);`,
    press,
  ],
  [
    "onPress",
    `r.createEmptyMovieClip("c", 5); r.c.beginFill(255); r.c.lineTo(10, 0); r.c.lineTo(10, 10); r.c.lineTo(0, 10); r.c.endFill(); r.c.onPress = function () { gone("onPress"); };`,
    press,
  ],
  [
    "onKeyDown",
    `var a = {onKeyDown: function () { gone("onKeyDown"); }}; Key.addListener(a);`,
    (p) => void p.avm1.input.key(true, 65, 65, 65),
  ],
];

const shown = (p: Played) => (p.player.root as MovieClip).children.some((d) => d.name === "v");

for (const [rows, unload] of [
  [DIRECT, []],
  [QUEUED, ["unload"]],
] as const) {
  for (const [name, source, bring] of rows) {
    test(`a clip that ${name}'s code removes has ${unload.length > 0 ? "its" : "no"} unload`, async () => {
      const p = await play(SOURCE + source, { fetch: FILES });
      assert.deepEqual(take(p), []);
      await bring(p);
      assert.deepEqual(take(p), [`${name} true`, ...unload]);
      p.player.tick();
      assert.equal(shown(p), false);
      assert.deepEqual(take(p), []);
    });
  }
}

test("answers that come together run one after another, then what they queued", async () => {
  const frame = w.doAction([...script("trace(this._name);", 8)(flashAssembler()).end().bytes()]);
  const p = await play(
    `${SOURCE}var a = new LoadVars(), b = new LoadVars();
a.onLoad = function () { r.attachMovie("s", "frame 1 of made", 20); gone("first"); };
b.onLoad = function () { trace("second " + there()); };
a.load("v.txt"); b.load("v.txt");`,
    { fetch: FILES },
    8,
    [w.sprite(1, 1, [frame, w.showFrame(), w.end()]), w.exportAssets([[1, "s"]])],
  );
  await p.deliver();
  assert.deepEqual(take(p), ["first true", "second false", "frame 1 of made"]);
});

test("a focus a script moves is part of its code: what the handler removes has its unload", async () => {
  const p = await play(
    `${SOURCE}r.createTextField("t", 5, 100, 0, 10, 10); r.t.onSetFocus = function () { gone("focus"); };
var a = {onMouseDown: function () { Selection.setFocus(r.t); trace("moved " + there()); }}; Mouse.addListener(a);`,
  );
  await press(p);
  assert.deepEqual(take(p), ["focus true", "moved true", "unload"]);
});
