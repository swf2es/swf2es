// The context menu's entries for text and links in AS3, as Flash Player 32's
// projector and AIR's adl showed them under a real pointer: which there are
// over each field and sprite, and what each does when chosen.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { TextObject } from "../../../../packages/player/dist/display/display.js";
import type {
  AllowNetworking,
  ClipboardHost,
  ClipboardText,
} from "../../../../packages/player/dist/hosts.js";
import type { MenuItem } from "../../../../packages/player/dist/input/context-menu.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compileScripts } from "../../../player/scripts.ts";

const out = fileURLToPath(new URL("../../out/player-text-menu/", import.meta.url));
let skip: string | false = false;
try {
  containerEngine();
} catch (error) {
  skip = (error as Error).message;
}

/** The fields' and the sprites' columns, and a row's middle. */
const FIELD = 16;
const SPRITE = 210;
const row = (i: number) => 20 + i * 30;

const KEYS = { X: "Cut", C: "Copy", V: "Paste", D: "Delete", A: "Select All" };

/** The five entries as `captions` writes them, those of `enabled`, by their keys' letters, on. */
const five = (enabled: string, { air = false, below = false } = {}) =>
  Object.entries(KEYS).map(([key, caption]) => {
    const line = (key === "X" && below) || (key === "A" && !air);
    return `${line ? "| " : ""}${caption}${enabled.includes(key) ? "" : " (off)"}`;
  });

/** Each item, its line above it and whether it is off. */
const captions = (items: MenuItem[]) =>
  items.map(
    (item, i) =>
      `${item.separatorBefore && i > 0 ? "| " : ""}${item.caption}${item.enabled ? "" : " (off)"}`,
  );

interface Options {
  air?: boolean;
  allowNetworking?: AllowNetworking;
  /** The system's clipboard: its text, null for a read refused; undefined where it cannot be read. */
  system?: string | null;
  memory?: boolean;
  /** A host in place of the one `system` makes. */
  host?: ClipboardHost;
}

async function start(options: Options = {}) {
  const wasm = await WebAssembly.compile(
    readFileSync(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const source = readFileSync(new URL("./TextMenuMain.as", import.meta.url), "utf8");
  const abc = compileScripts([{ name: "TextMenuMain", source }], out).get(
    "TextMenuMain",
  ) as Uint8Array;
  const lines: string[] = [];
  const written: ClipboardText[] = [];
  const opened: [string, string | null][] = [];
  const reads = { count: 0, system: options.system };
  const s = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/dir/main.swf",
    air: options.air,
    allowNetworking: options.allowNetworking,
    navigate: ({ url }, window) => opened.push([url, window]),
    clipboard: options.memory
      ? null
      : (options.host ?? {
          write: (data) => written.push(data),
          ...(options.system === undefined
            ? {}
            : {
                read: async () => {
                  reads.count++;
                  if (typeof reads.system !== "string") {
                    throw new Error("NotAllowedError");
                  }

                  return { text: reads.system };
                },
              }),
        }),
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "TextMenuMain", 300, 260), s);
  await player.start();
  const field = (name: string) => {
    const d = player.root.children.find((child) => child.name === name);
    assert.ok(d instanceof TextObject, name);
    return d;
  };
  /** The menu a right click at (x, y) opens, pressed first as the mouse is. */
  const menu = (x: number, y: number) => {
    player.pointer?.handle("down", { x, y, button: 2, buttons: 2 });
    player.pointer?.handle("up", { x, y, button: 2, buttons: 0 });
    return player.contextMenu({ x, y });
  };
  const choose = async (items: MenuItem[], caption: string) => {
    const item = items.find((i) => i.caption === caption);
    assert.ok(item, caption);
    item.select();
    // A paste comes once the host has read the clipboard.
    await new Promise((done) => setImmediate(done));
  };
  /** A public method of TextMenuMain. */
  const as3 = (method: string, ...args: (string | boolean)[]) =>
    s.rt.callProperty(player.root.object, s.rt.publicName(method), ...args);
  return { s, player, lines, written, opened, reads, field, menu, choose, as3 };
}

test("a right press focuses a selectable field and puts its caret, and leaves the focused one's selection", {
  skip,
}, async () => {
  const { player, lines, menu, field, as3 } = await start({ system: "" });
  try {
    menu(FIELD, row(0));
    assert.deepEqual(lines.splice(0), [
      "mouseFocusChange null true true",
      "focusIn input true false",
    ]);
    const input = field("input");
    assert.ok(input.focused);
    assert.deepEqual(input.selection[0], input.selection[1]);

    input.select(1, 4);
    menu(FIELD, row(0));
    menu(120, row(0));
    assert.deepEqual(input.selection, [1, 4]);
    // A field that is not selectable, a sprite and the stage take no focus by it.
    menu(FIELD, row(4));
    menu(SPRITE, row(1));
    menu(290, 250);
    assert.ok(input.focused);
    assert.deepEqual(
      lines.splice(0).filter((line) => line.includes("ocus")),
      [],
    );

    menu(FIELD, row(3));
    assert.ok(field("dynamic").focused);
    assert.deepEqual(lines.splice(0), [
      "mouseFocusChange input true true",
      "focusOut input true false",
      "focusIn dynamic true false",
    ]);

    // After rightMouseDown, which a listener's hearing keeps the menu away, not the focus.
    as3("hear", "rightMouseDown");
    menu(FIELD, row(0));
    assert.ok(player.pointer?.taken(2));
    assert.deepEqual(lines.splice(0), [
      "rightMouseDown input true false",
      "mouseFocusChange dynamic true true",
      "focusOut dynamic true false",
      "focusIn input true false",
    ]);
  } finally {
    player.destroy();
  }
});

test("a field's entries go by its type, its selection and whether it is a password", {
  skip,
}, async () => {
  const { player, s, menu, field } = await start({ system: "text" });
  try {
    const shown = (name: string, i: number, selected: boolean) => {
      menu(FIELD, row(i));
      const d = field(name);
      d.select(0, selected ? d.model.text.length : 0);
      return captions(menu(FIELD, row(i)));
    };
    assert.deepEqual(shown("input", 0, false), five("VA"));
    assert.deepEqual(shown("input", 0, true), five("XCVDA"));
    assert.deepEqual(shown("password", 2, false), five("VA"));
    assert.deepEqual(shown("password", 2, true), five("VDA"));
    assert.deepEqual(shown("dynamic", 3, false), five("A"));
    assert.deepEqual(shown("dynamic", 3, true), five("CA"));
    // Its own menu's items stand above, and nothing else its menu sets counts.
    assert.deepEqual(shown("own", 1, false), ["Item own", ...five("VA", { below: true })]);
    // No text in it to select: Flash's ordinary menu.
    assert.equal(menu(FIELD, row(4))[0].caption, "Quality: Low");
    s.showDefaultContextMenu = false;
    assert.deepEqual(menu(FIELD, row(4)), []);
    assert.deepEqual(shown("input", 0, false), five("VA"));
  } finally {
    player.destroy();
  }
});

test("a field's choices edit it as its keys do, and a script reads no clipboard in them", {
  skip,
}, async () => {
  const { player, lines, written, reads, menu, choose, field } = await start({
    system: "two\nlines",
  });
  try {
    const at = [FIELD, row(0)] as const;
    menu(...at);
    lines.length = 0;
    const input = field("input");
    await choose(menu(...at), "Select All");
    assert.deepEqual(input.selection, [0, 11]);
    assert.deepEqual(lines, []);

    await choose(menu(...at), "Copy");
    assert.deepEqual(written.splice(0), [{ text: "hello input" }]);
    input.select(0, 6);
    await choose(menu(...at), "Cut");
    assert.deepEqual(written.splice(0), [{ text: "hello " }]);
    assert.equal(input.model.text, "input");
    assert.deepEqual(lines.splice(0), ["change input true false unread"]);

    input.select(1, 4);
    await choose(menu(...at), "Delete");
    assert.equal(input.model.text, "it");
    assert.deepEqual(written, []);
    assert.deepEqual(lines.splice(0), ["change input true false unread"]);

    assert.equal(reads.count, 0);
    await choose(menu(...at), "Paste");
    assert.equal(reads.count, 1);
    assert.equal(input.model.text, "itwolinest");
    assert.deepEqual(lines.splice(0), [
      "textInput input true true unread",
      "change input true false unread",
    ]);

    // restrict and maxChars, as typed.
    menu(FIELD, row(7));
    lines.length = 0;
    reads.system = "A1bcdef";
    await choose(menu(FIELD, row(7)), "Paste");
    assert.equal(field("short").model.text, "abcd");
  } finally {
    player.destroy();
  }
});

test("a paste refused, or come once the field or the movie is left, does nothing", {
  skip,
}, async () => {
  const { player, s, lines, reads, menu, choose, field } = await start({ system: null });
  const at = [FIELD, row(0)] as const;
  menu(...at);
  const input = field("input");
  await choose(menu(...at), "Paste");
  assert.equal(reads.count, 1);
  assert.equal(input.model.text, "hello input");

  reads.system = "late";
  const left = menu(...at).find((item) => item.caption === "Paste");
  left?.select();
  s.rt.callProperty(player.root.object, s.rt.publicName("focus"), "dynamic");
  await new Promise((done) => setImmediate(done));
  assert.equal(input.model.text, "hello input");
  assert.equal(field("dynamic").model.text, "hello dynamic");

  // An entry of a menu left open acts on no other field that took the focus.
  const open = menu(...at);
  s.rt.callProperty(player.root.object, s.rt.publicName("focus"), "own");
  await choose(open, "Select All");
  assert.deepEqual(field("own").selection[0], field("own").selection[1]);

  menu(...at);
  const gone = menu(...at).find((item) => item.caption === "Paste");
  lines.length = 0;
  gone?.select();
  player.destroy();
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(lines, []);
});

test("a host that throws, or never answers, leaves the entries' work as it was", {
  skip,
}, async () => {
  const fails = () => {
    throw new Error("refused");
  };
  for (const read of [fails, () => new Promise<null>(() => {})]) {
    const { player, menu, choose, field } = await start({ host: { write: fails, read } });
    try {
      menu(FIELD, row(0));
      const input = field("input");
      input.select(0, 6);
      await choose(menu(FIELD, row(0)), "Copy");
      await choose(menu(FIELD, row(0)), "Cut");
      await choose(menu(FIELD, row(0)), "Paste");
      assert.equal(input.model.text, "input");
      await choose(menu(FIELD, row(5)), "Copy link location");
      await choose(menu(SPRITE, row(1)), "Copy");
      await choose(menu(SPRITE, row(1)), "Paste");
    } finally {
      player.destroy();
    }
  }
});

test("Paste is disabled where the clipboard cannot be read, and is the SWF's own without a host", {
  skip,
}, async () => {
  const unread = await start();
  try {
    unread.menu(FIELD, row(0));
    assert.deepEqual(captions(unread.menu(FIELD, row(0))), five("A"));
    assert.ok(captions(unread.menu(SPRITE, row(1))).includes("Paste (off)"));
  } finally {
    unread.player.destroy();
  }

  const { player, menu, choose, field } = await start({ memory: true });
  try {
    menu(FIELD, row(0));
    field("input").select(0, 5);
    await choose(menu(FIELD, row(0)), "Copy");
    field("input").select(0, 0);
    await choose(menu(FIELD, row(0)), "Paste");
    assert.equal(field("input").model.text, "hellohello input");
  } finally {
    player.destroy();
  }
});

test("a link has its two entries alone, its page opened as navigateToURL opens one", {
  skip,
}, async () => {
  const { player, lines, written, opened, menu, choose, field, as3 } = await start({
    system: "",
  });
  try {
    lines.length = 0;
    const link = menu(FIELD, row(5));
    assert.deepEqual(captions(link), ["Open", "Copy link location"]);
    // No menuSelect, though its field has a menu.
    assert.deepEqual(lines, []);
    await choose(link, "Open");
    await choose(link, "Copy link location");
    assert.deepEqual(opened.splice(0), [["http://example.test/dir/page.html", "help"]]);
    assert.deepEqual(written.splice(0), [{ text: "page.html" }]);

    // An "event:" link opens nothing and sends no TextEvent.LINK; beside it is the field's menu.
    const event = menu(FIELD, row(6));
    lines.length = 0;
    await choose(event, "Open");
    await choose(event, "Copy link location");
    assert.deepEqual([lines, opened], [[], []]);
    assert.deepEqual(written.splice(0), [{ text: "foo bar" }]);
    assert.ok(field("event").focused);
    assert.deepEqual(captions(menu(125, row(6))), five("VA"));

    // A target that would replace the page is a new window's.
    for (const target of ["_self", "_Top", "_parent", ""]) {
      as3("set", "links", "htmlText", `<a href='page.html' target='${target}'>link</a>`);
      await choose(menu(FIELD, row(5)), "Open");
      assert.deepEqual(opened.splice(0), [["http://example.test/dir/page.html", "_blank"]]);
    }

    // ContextMenu.link, over a sprite: its items, clipboardMenu and menuSelect go.
    const sprite = menu(SPRITE, row(2));
    assert.deepEqual(captions(sprite), ["Open", "Copy link location"]);
    await choose(sprite, "Open");
    await choose(menu(SPRITE, row(3)), "Copy link location");
    assert.deepEqual(opened.splice(0), [["http://example.test/menu", "_blank"]]);
    assert.deepEqual(written.splice(0), [{ text: "some thing" }]);
    assert.deepEqual(lines, []);
  } finally {
    player.destroy();
  }

  const kept = await start({ system: "", allowNetworking: "internal" });
  try {
    await kept.choose(kept.menu(FIELD, row(5)), "Open");
    assert.deepEqual(kept.opened, []);
  } finally {
    kept.player.destroy();
  }
});

test("clipboardMenu's entries send their events to what was under the pointer", {
  skip,
}, async () => {
  const { player, s, lines, written, reads, menu, choose } = await start({ system: "theirs" });
  try {
    s.rt.callProperty(player.root.object, s.rt.publicName("focus"), "input");
    lines.length = 0;
    // By default Select All alone is enabled, and the ordinary entries are gone.
    assert.deepEqual(captions(menu(SPRITE, row(0))), ["Item clip", ...five("A", { below: true })]);
    assert.deepEqual(lines.splice(0), ["menuSelect clip clip"]);
    await choose(menu(165, row(0) - 5), "Select All");
    assert.deepEqual(lines.splice(0), ["menuSelect child clip", "selectAll child true true"]);

    const items = menu(SPRITE, row(1));
    assert.deepEqual(captions(items), ["Item bare", ...five("XCVDA", { below: true })]);
    lines.length = 0;
    for (const caption of ["Cut", "Copy", "Paste", "Delete", "Select All"]) {
      await choose(items, caption);
    }

    assert.deepEqual(lines.splice(0), [
      "cut bare true true",
      "copy bare true true unread",
      "paste bare true true read theirs",
      "clear bare true true",
      "selectAll bare true true",
    ]);
    assert.deepEqual(written.splice(0), [{ text: "from cut" }, { text: "from copy" }]);

    // An empty clipboard's paste is sent, with no text; one refused is not.
    reads.system = "";
    await choose(items, "Paste");
    reads.system = null;
    await choose(items, "Paste");
    assert.deepEqual(lines.splice(0), ["paste bare true true read null"]);
  } finally {
    player.destroy();
  }
});

test("AIR's menus: a field's own is all it has, a link's entries join the rest", {
  skip,
}, async () => {
  const { player, lines, opened, written, menu, choose, field } = await start({
    air: true,
    system: "air",
  });
  try {
    const own = menu(FIELD, row(1));
    assert.deepEqual(captions(own), ["Item own"]);
    menu(FIELD, row(0));
    assert.deepEqual(captions(menu(FIELD, row(0))), five("VA", { air: true }));
    assert.deepEqual(captions(menu(FIELD, row(6))), [
      "Open Link",
      "Copy Link",
      ...five("VA", { air: true, below: true }),
    ]);
    await choose(menu(FIELD, row(6)), "Copy Link");
    assert.deepEqual(written.splice(0), [{ text: "event:foo bar" }]);
    // A field with a link that is not selectable: its own menu alone.
    assert.deepEqual(captions(menu(FIELD, row(5))), ["Item links"]);

    lines.length = 0;
    const linked = menu(SPRITE, row(2));
    assert.deepEqual(captions(linked), [
      "Item linked",
      "| Open Link",
      "Copy Link",
      ...five("A", { air: true, below: true }),
    ]);
    assert.deepEqual(lines.splice(0), ["menuSelect linked linked"]);
    await choose(linked, "Open Link");
    assert.deepEqual(opened.splice(0), [["http://example.test/menu", "_blank"]]);

    // The menu's owner hears its events, and they do not bubble.
    await choose(menu(165, row(0) - 5), "Select All");
    assert.deepEqual(lines.splice(0), ["menuSelect child clip"]);

    // A field's listeners may read what is pasted.
    menu(FIELD, row(0));
    lines.length = 0;
    await choose(menu(FIELD, row(0)), "Paste");
    assert.deepEqual(lines.splice(0), [
      "textInput input true true read air",
      "change input true false read air",
    ]);
    assert.match(field("input").model.text, /air/);
  } finally {
    player.destroy();
  }
});
