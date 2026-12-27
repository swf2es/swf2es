// AS2's ContextMenu and ContextMenuItem in node: what they keep of what a
// script gives, and how their copies are made, as Flash Player 32 has them
// (and the corpus's `context_menu` and `context_menu_item`). What a right
// click shows of them is tests/unit/player/input/context-menu.test.ts's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "../network.ts";

test("an item keeps what it is given as it is, and only what is null or missing is the default", async () => {
  const played = await play(`
function show(i) { trace([i.caption, i.onSelect, i.separatorBefore, i.enabled, i.visible].join("|")); }
show(new ContextMenuItem());
show(new ContextMenuItem("a", 5, "", 0, "no"));
show(new ContextMenuItem(null, null, null, null, null));
var c = new ContextMenuItem("a", 5, "", 0, "no").copy(); show(c);
trace(typeof c.separatorBefore + " " + typeof c.enabled);`);
  assert.deepEqual(take(played), [
    "undefined|undefined|false|true|true",
    "a|5||0|no",
    "null|null|false|true|true",
    "a|5||0|no",
    "string number",
  ]);
});

test("a menu's hidden items are an object of their own, which a copy made before does not share", async () => {
  const played = await play(`
var m = new ContextMenu(), before = m.copy(), items = m.builtInItems;
trace(before.builtInItems === items);
m.hideBuiltInItems();
trace(m.builtInItems === items); trace(before.builtInItems.print + " " + m.builtInItems.print);
var names = ""; for (var n in m.builtInItems) { names += n + " "; } trace(names);`);
  assert.deepEqual(take(played), [
    "true",
    "false",
    "true false",
    "save zoom quality play loop rewind forward_back print ",
  ]);
});

test("a copy is made by the classes the globals name, each item by its own copy", async () => {
  const played = await play(`
var Menu = ContextMenu, m = new ContextMenu(function () {});
m.customItems.push(new ContextMenuItem("a"));
m.customItems.push({ copy: function () { trace("its own"); return 7; } }); m.customItems.push(5);
var c = m.copy();
trace(c.customItems.length + " " + c.customItems[0].caption + " " + (c.customItems[0] === m.customItems[0]) + " " + c.customItems[1] + " " + c.customItems[2]);
trace(c.onSelect === m.onSelect);
_global.ContextMenu = function () { trace("replaced"); }; trace(m.copy() instanceof Menu);`);
  assert.deepEqual(take(played), [
    "its own",
    "3 a false 7 undefined",
    "true",
    "replaced",
    "its own",
    "false",
  ]);
});
