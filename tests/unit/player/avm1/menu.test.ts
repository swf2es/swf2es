// The context menu over an AVM1 movie's text fields, links and buttons, as
// Flash Player 32's projector showed it: their own `menu` with Flash's
// entries for text below it, and what each entry does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TextObject } from "../../../../packages/player/dist/display/display.js";
import type { ClipboardHost, ClipboardText } from "../../../../packages/player/dist/hosts.js";
import type { MenuItem } from "../../../../packages/player/dist/input/context-menu.js";
import * as w from "../../../swf-writer.ts";
import { play } from "./network.ts";

const SOURCE = `
function make(name, depth, y, type, html) {
  createTextField(name, depth, 10, y, 120, 22);
  var t = _root[name]; t.type = type; t.border = true;
  if (html) { t.html = true; t.htmlText = html; } else { t.text = "hello " + name; }
  t.onChanged = function(f) { trace("changed " + f._name + " " + f.text); };
  t.onSetFocus = function(old) { trace("focus " + this._name + " " + old); };
  t.onKillFocus = function(next) { trace("blur " + this._name + " " + next); };
  return t;
}
function menuOf(name) {
  var m = new ContextMenu(function(o, menu) { trace("open " + o); });
  m.customItems.push(new ContextMenuItem("Item " + name, function(o, item) { trace("item " + o); }));
  return m;
}
function called(arg) { trace("called " + arg + " " + this); }
make("one", 1, 10, "input");
make("two", 2, 40, "input").menu = menuOf("two");
var plain = make("plain", 3, 70, "dynamic"); plain.selectable = false; plain.menu = menuOf("plain");
var links = make("links", 4, 100, "dynamic", "<a href='asfunction:called,one two'>link</a> and text"); links.selectable = false;
make("page", 5, 130, "input", "<a href='page.html' target='help'>link</a> and text");
make("bare", 6, 160, "dynamic", "<a href='page.html'>link</a>");
make("none", 7, 190, "input").menu = null;
make("top", 8, 250, "dynamic", "<a href='page.html' target='_TOP'>link</a>");
button._y = 220; button.menu = menuOf("button");
other._x = 60; other._y = 220;
stop();`;

const PLACED = [
  w.shape({
    id: 1,
    bounds: [0, 800, 0, 400],
    fills: [0x336699],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [800, 0] },
          { line: [800, 400] },
          { line: [0, 400] },
          { line: [0, 0] },
        ],
      },
    ],
  }),
  w.button2(2, 1),
  w.place({ depth: 1, character: 2, name: "button" }),
  w.place({ depth: 2, character: 2, name: "other" }),
];

const captions = (items: MenuItem[]) =>
  items.map(
    (item, i) =>
      `${item.separatorBefore && i > 0 ? "| " : ""}${item.caption}${item.enabled ? "" : " (off)"}`,
  );

const FIVE = ["Cut (off)", "Copy (off)", "Paste", "Delete (off)", "| Select All"];

async function start(extra = "", system: string | null = "pasted", host?: ClipboardHost | null) {
  const written: ClipboardText[] = [];
  const opened: [string, string][] = [];
  const clipboard = {
    system,
    write: (data: ClipboardText) => written.push(data),
    read: async () => {
      if (clipboard.system === null) {
        throw new Error("NotAllowedError");
      }

      return { text: clipboard.system };
    },
  };
  const played = await play(
    SOURCE + extra,
    {
      clipboard: host === undefined ? clipboard : host,
      navigate: (url, window) => opened.push([url, window]),
    },
    8,
    PLACED,
  );
  const { player, lines } = played;
  const menu = (x: number, y: number) => {
    player.pointer?.handle("down", { x, y, button: 2, buttons: 2 });
    player.pointer?.handle("up", { x, y, button: 2, buttons: 0 });
    return player.contextMenu({ x, y });
  };
  const choose = async (items: MenuItem[], caption: string) => {
    const item = items.find((i) => i.caption === caption);
    assert.ok(item, caption);
    item.select();
    await new Promise((done) => setImmediate(done));
  };
  const field = (name: string) => {
    const d = player.root.children.find((child) => child.name === name);
    assert.ok(d instanceof TextObject, name);
    return d;
  };
  return { ...played, lines, written, opened, clipboard, menu, choose, field };
}

test("a field has Flash's entries below its own menu's items, or its parents'", async () => {
  const { player, lines, menu, choose, field } = await start();
  try {
    lines.length = 0;
    assert.deepEqual(captions(menu(20, 20)), FIVE);
    assert.deepEqual(lines.splice(0), ["focus one null"]);
    field("one").select(2, 5);
    assert.deepEqual(captions(menu(20, 20)), ["Cut", "Copy", "Paste", "Delete", "| Select All"]);
    assert.deepEqual(field("one").selection, [2, 5]);

    const two = menu(20, 50);
    assert.deepEqual(captions(two), ["Item two", "| Cut (off)", ...FIVE.slice(1)]);
    assert.deepEqual(lines.splice(0), [
      "blur one _level0.two",
      "focus two _level0.one",
      "open _level0.two",
    ]);
    await choose(two, "Item two");
    assert.deepEqual(lines.splice(0), ["item _level0.two"]);

    // A field that is not selectable, and a button: their own menu over the ordinary entries.
    assert.deepEqual(captions(menu(20, 80)).slice(0, 2), ["Item plain", "| Quality: Low"]);
    await choose(menu(20, 230), "Item button");
    assert.deepEqual(lines.splice(0), [
      "open _level0.plain",
      "open _level0.button",
      "item _level0.button",
    ]);
  } finally {
    player.destroy();
  }
});

test("a menu of null ends the search for one; none at all goes on to the parents'", async () => {
  const { player, lines, menu } = await start(`_root.menu = menuOf("root"); button.menu = null;`);
  try {
    lines.length = 0;
    assert.equal(captions(menu(70, 230))[0], "Item root");
    assert.deepEqual(lines.splice(0), ["open _level0"]);
    assert.equal(captions(menu(20, 230))[0], "Quality: Low");
    assert.deepEqual(captions(menu(20, 200)), FIVE);
    assert.deepEqual(lines.splice(0), ["focus none null"]);
    assert.deepEqual(captions(menu(20, 20))[0], "Item root");
  } finally {
    player.destroy();
  }
});

test("the entries edit the field as its keys do, and go with its focus", async () => {
  const { player, lines, written, clipboard, menu, choose, field } = await start();
  menu(20, 20);
  lines.length = 0;
  const one = field("one");
  await choose(menu(20, 20), "Select All");
  assert.deepEqual(one.selection, [0, 9]);
  one.select(0, 6);
  await choose(menu(20, 20), "Copy");
  await choose(menu(20, 20), "Cut");
  assert.deepEqual(written.splice(0), [{ text: "hello " }, { text: "hello " }]);
  one.select(0, 1);
  await choose(menu(20, 20), "Delete");
  await choose(menu(20, 20), "Paste");
  assert.deepEqual(lines.splice(0), ["changed one one", "changed one ne", "changed one pastedne"]);

  clipboard.system = null;
  await choose(menu(20, 20), "Paste");
  clipboard.system = "late";
  const left = menu(20, 20).find((item) => item.caption === "Paste");
  left?.select();
  menu(20, 50);
  await new Promise((done) => setImmediate(done));
  assert.equal(one.model.text, "pastedne");
  assert.equal(field("two").model.text, "hello two");

  const gone = menu(20, 50).find((item) => item.caption === "Paste");
  lines.length = 0;
  gone?.select();
  player.destroy();
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(lines, []);
});

test("without a host the movie keeps a clipboard of its own", async () => {
  const { player, menu, choose, field } = await start("", null, null);
  try {
    menu(20, 20);
    const one = field("one");
    one.select(0, 6);
    await choose(menu(20, 20), "Cut");
    assert.equal(one.model.text, "one");
    menu(20, 50);
    field("two").select(9, 9);
    await choose(menu(20, 50), "Paste");
    assert.equal(field("two").model.text, "hello twohello ");
    // What Ctrl+C copied as well.
    field("two").select(6, 9);
    player.keyboard?.copy();
    menu(20, 20);
    one.select(3, 3);
    await choose(menu(20, 20), "Paste");
    assert.equal(one.model.text, "onetwo");
  } finally {
    player.destroy();
  }
});

test("a host that throws, or never answers, leaves the entries' work as it was", async () => {
  const fails = () => {
    throw new Error("refused");
  };
  for (const read of [fails, () => new Promise<null>(() => {})]) {
    const { player, errors, menu, choose, field } = await start("", null, { write: fails, read });
    try {
      menu(20, 20);
      const one = field("one");
      one.select(0, 6);
      await choose(menu(20, 20), "Copy");
      await choose(menu(20, 20), "Cut");
      await choose(menu(20, 20), "Paste");
      assert.equal(one.model.text, "one");
      await choose(menu(16, 140), "Copy link location");
      assert.deepEqual(errors, []);
    } finally {
      player.destroy();
    }
  }
});

test("a link's Open calls an asfunction or opens the page, and its address is copied", async () => {
  const { player, lines, written, opened, menu, choose } = await start(
    `_root.menu = menuOf("root");`,
  );
  try {
    lines.length = 0;
    // The press on the link focuses a field that is not selectable too; its menu is not opened.
    const call = menu(16, 110);
    assert.deepEqual(captions(call), ["Open", "Copy link location"]);
    assert.deepEqual(lines.splice(0), ["focus links null"]);
    await choose(call, "Open");
    await choose(call, "Copy link location");
    assert.deepEqual(lines.splice(0), ["called one two _level0"]);
    assert.deepEqual(written.splice(0), [{ text: "asfunction:called,one two" }]);

    await choose(menu(16, 140), "Open");
    await choose(menu(16, 170), "Open");
    await choose(menu(16, 260), "Open");
    assert.deepEqual(opened, [
      ["page.html", "help"],
      ["page.html", "_blank"],
      ["page.html", "_blank"],
    ]);
    assert.deepEqual(captions(menu(120, 140)), ["Item root", "| Cut (off)", ...FIVE.slice(1)]);
  } finally {
    player.destroy();
  }
});
