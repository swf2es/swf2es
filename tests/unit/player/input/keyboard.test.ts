// Keys to the focused object or the stage, an input field's editing, its
// copy, cut and paste, and focus moving.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Container,
  type DisplayObject,
  EMPTY_TIMELINE,
  MovieClip,
  TextObject,
} from "../../../../packages/player/dist/display/display.js";
import { Places } from "../../../../packages/player/dist/display/places.js";
import type { ClipboardText } from "../../../../packages/player/dist/hosts.js";
import {
  highlighted,
  KeyboardInput,
  restrictText,
  setFocus,
} from "../../../../packages/player/dist/input/keyboard.js";
import { Clipboard } from "../../../../packages/player/dist/scripting/clipboard.js";
import type { Scripting } from "../../../../packages/player/dist/scripting.js";
import { equal } from "../../same.ts";

type Event = {
  cls: string;
  $type: string;
  $bubbles: boolean;
  $cancelable: boolean;
  $prevented: boolean;
  $stopped: number;
  args: unknown[];
};

/** A stage with input fields, a scripting that makes events as records, and what each object heard. */
function setUp(...names: string[]) {
  const written: ClipboardText[] = [];
  const clipboard = new Clipboard({ write: (data) => written.push(data) });
  const stage = new Container();
  stage.object = { $display: stage } as never;
  const heard: string[] = [];
  const listen = (d: DisplayObject, type: string, f: (e: Event) => void = () => {}) => {
    const object = d.object as { $listeners?: Map<string, unknown[]> };
    object.$listeners ??= new Map();
    const list = object.$listeners.get(type) ?? [];
    list.push({ fn: { $f: (_: unknown, e: Event) => f(e) }, capture: false, priority: 0 });
    object.$listeners.set(type, list);
  };
  const fields = names.map((name, i) => {
    const field = new TextObject(null);
    field.name = name;
    field.type = "input";
    field.object = { $display: field } as never;
    field.matrix.ty = i * 30;
    stage.addChildAt(field, i);
    return field;
  });
  const scripting = {
    focus: null,
    focusHighlight: false,
    stageFocusRect: true,
    clipboard,
    // No script here changes Stage.displayState.
    fullScreen: { asked: 0 },
    rt: {
      classNamed: (name: string) => ({ name }),
      construct: (
        cls: { name: string },
        type: string,
        bubbles: boolean,
        cancelable: boolean,
        ...args: unknown[]
      ) => ({
        cls: cls.name.replace(/^.*::/, ""),
        $type: type,
        $bubbles: bubbles,
        $cancelable: cancelable,
        $prevented: false,
        $stopped: 0,
        args,
      }),
      call: (fn: { $f: (self: unknown, event: unknown) => void }, self: unknown, event: unknown) =>
        fn.$f(self, event),
      toBoolean: (v: unknown) => !!v,
    },
  } as unknown as Scripting;
  const keyboard = new KeyboardInput(stage, scripting);
  const type = (text: string) => {
    for (const c of text) {
      keyboard.handle("down", {
        keyCode: c.toUpperCase().charCodeAt(0),
        charCode: c.charCodeAt(0),
      });
    }
  };
  return { stage, fields, scripting, keyboard, heard, listen, type, clipboard, written };
}

// What Flash keeps of TYPED under each restrict, from Ruffle's corpus
// (avm2/edittext_restrict, recorded in Flash), which the corpus runner
// also types into now (tests/player/replay.ts).
const TYPED = "abcABC012^\\-* &ąδłĄΔŁß";
const RESTRICTED: [string | null, string][] = [
  [null, "abcABC012^\\-* &ąδłĄΔŁß"],
  [null, "abcABC012^\\-* &ąδłĄΔŁß"],
  ["", ""],
  ["false", "aa"],
  ["1", "1"],
  ["true", ""],
  ["0.1", "01"],
  ["NaN", "aa"],
  ["[object Object]", "bcbc "],
  ["aB*Δ", "aBaB*Δ"],
  ["aa", "aa"],
  ["a-z", "abcabc"],
  ["A-Z", "ABCABC"],
  ["a-bA", "abAb"],
  ["a-", "aa"],
  ["-b", "abCABC012^\\-* &"],
  ["b-a", "bb"],
  ["A-z", "abcABC^\\"],
  ["-", ""],
  ["--", ""],
  ["---", ""],
  ["----", ""],
  ["-----", ""],
  ["-----b", "abCABC012^\\-* &"],
  ["b-----", "bb"],
  ["a-b-c", "abcABC012^\\-* &"],
  ["a-b-A", "abAb012-* &"],
  ["a-a-b", "abCABC012^\\-* &"],
  ["\\\\-\\^", "^\\"],
  ["\\^-\\\\", "^"],
  ["^", "abcABC012^\\-* &ąδłĄΔŁß"],
  ["^^", "abcABC012^\\-* &ąδłĄΔŁß"],
  ["\\^a", "aa^"],
  ["^\\^", "abcABC012\\-* &ąδłĄΔŁß"],
  ["^aą", "AbcABC012^\\-* &δłĄΔŁß"],
  ["a^b^c", "acac"],
  ["a^b^c^A^B", "aBcaBc"],
  ["a-zA-Z^bC", "aBcABc"],
  ["a-zA-Z^", "abcABC"],
  ["\\-", "-"],
  ["a\\-z", "aa-"],
  ["\\\\", "\\"],
  ["\\^", "^"],
  ["\\ab", "abab"],
  ["a\\", "aa"],
  [" -~", "abcABC012^\\-* &"],
  ["α-ω", "δ"],
];

test("restrict keeps what Flash keeps: ranges, ^ switching, escapes, a letter in its other case", () => {
  for (const [restrict, kept] of RESTRICTED) {
    equal(restrictText(restrict, TYPED), kept, `restrict ${JSON.stringify(restrict)}`);
  }
});

test("a key goes to the focused field and bubbles to the stage; with no focus, to the stage", () => {
  const { stage, fields, scripting, keyboard, heard, listen } = setUp("name");
  const [field] = fields;
  listen(field, "keyDown", (e) => heard.push(`field ${e.args[1]}`));
  listen(stage, "keyDown", () => heard.push("stage"));

  keyboard.handle("down", { keyCode: 65, charCode: 97 });
  setFocus(scripting, field);
  keyboard.handle("down", { keyCode: 66, charCode: 98 });
  assert.deepEqual(heard, ["stage", "field 66", "stage"]);
  equal(field.model.text, "b");
});

test("a key's character goes to what has focus once its keyDown listeners ran", () => {
  const { stage, fields, scripting, keyboard, listen } = setUp("chat", "other");
  const [chat, other] = fields;
  // As a game opens its chat on "/" from the stage, with no field focused (Flash and AIR type
  // the "/" into the chat on that first press).
  listen(stage, "keyDown", (e) => {
    if (e.args[0] === 47) {
      setFocus(scripting, chat);
    }
  });
  // And a field whose key moves focus on to another field.
  listen(chat, "keyDown", (e) => {
    if (e.args[0] === 35) {
      setFocus(scripting, other);
    }
  });

  // Used, so a host keeps the key from the browser, as it does a field's typing.
  equal(keyboard.handle("down", { keyCode: 191, charCode: 47 }), true);
  equal(scripting.focus, chat);
  equal(chat.model.text, "/");

  keyboard.handle("down", { keyCode: 51, charCode: 35, shiftKey: true });
  equal(chat.model.text, "/");
  equal(other.model.text, "#");
});

test("a keyDown listener that takes focus away, or the field off the stage, types nothing", () => {
  const { stage, fields, scripting, keyboard, listen } = setUp("name", "next");
  const [field, next] = fields;
  setFocus(scripting, field);
  listen(field, "keyDown", (e) => {
    if (e.args[0] === 120) {
      setFocus(scripting, null);
    }

    if (e.args[0] === 121) {
      stage.removeChild(field);
    }
  });
  listen(next, "keyDown", (e) => {
    if (e.args[0] === 97) {
      setFocus(scripting, field);
    }
  });

  equal(keyboard.handle("down", { keyCode: 88, charCode: 120 }), false);
  equal(field.model.text, "");

  setFocus(scripting, field);
  keyboard.handle("down", { keyCode: 89, charCode: 121 });
  equal(field.model.text, "");

  // Ctrl+A follows the new focus too: the field the listener focused selects all.
  stage.addChildAt(field, 0);
  field.model.setText("abc");
  setFocus(scripting, next);
  keyboard.handle("down", { keyCode: 65, charCode: 97, ctrlKey: true });
  equal(scripting.focus, field);
  assert.deepEqual(field.selection, [0, 3]);
});

test("typing edits the focused field: a TextEvent a listener may cancel, then Event.CHANGE", () => {
  const { fields, scripting, heard, listen, type } = setUp("name");
  const [field] = fields;
  setFocus(scripting, field);
  listen(field, "textInput", (e) => {
    heard.push(`text ${e.args[0]}`);
    if (e.args[0] === "x") {
      e.$prevented = true;
    }
  });
  listen(field, "change", () => heard.push("change"));

  type("axb");
  equal(field.model.text, "ab");
  assert.deepEqual(heard, ["text a", "change", "text x", "text b", "change"]);
  equal(field.caret, 2);

  // A character restrict refuses still goes to listeners, and the field still changes (none put in).
  heard.length = 0;
  field.restrict = "a-z";
  type("Y1");
  equal(field.model.text, "aby");
  assert.deepEqual(heard, ["text Y", "change", "text 1", "change"]);
});

test("backspace, delete, the arrows and shift's selection edit as a field's keys do", () => {
  const { fields, scripting, keyboard, type } = setUp("name");
  const [field] = fields;
  setFocus(scripting, field);
  type("abcd");

  keyboard.handle("down", { keyCode: 37, charCode: 0 });
  keyboard.handle("down", { keyCode: 8, charCode: 8 });
  equal(field.model.text, "abd");
  keyboard.handle("down", { keyCode: 46, charCode: 127 });
  equal(field.model.text, "ab");

  keyboard.handle("down", { keyCode: 36, charCode: 0 });
  keyboard.handle("down", { keyCode: 39, charCode: 0, shiftKey: true });
  assert.deepEqual(field.selection, [0, 1]);
  type("z");
  equal(field.model.text, "zb");
});

test("a key without edits sends its events and moves focus; text edits with no key events", () => {
  const { fields, scripting, keyboard, heard, listen } = setUp("first", "second");
  const [first, second] = fields;
  setFocus(scripting, first);
  listen(first, "keyDown", (e) => heard.push(`down ${e.args[1]}`));
  listen(first, "change", () => heard.push("change"));

  keyboard.handle("down", { keyCode: 65, charCode: 97 }, false);
  equal(first.model.text, "");
  assert.ok(keyboard.text({ keyCode: 0, charCode: 97 }));
  assert.ok(keyboard.text({ keyCode: 0, charCode: 98 }));
  // A host can deliver DEL as a character before sending the editing command.
  equal(keyboard.text({ keyCode: 0, charCode: 0x7f }), false);
  equal(first.model.text, "ab");
  assert.ok(keyboard.text({ keyCode: 8, charCode: 8 }));
  equal(first.model.text, "a");
  assert.deepEqual(heard, ["down 65", "change", "change", "change"]);

  keyboard.handle("down", { keyCode: 9, charCode: 9 }, false);
  equal(scripting.focus, second);
});

test("an input method's text is typed whole, with one TextEvent and no key events", () => {
  const { fields, scripting, keyboard, heard, listen } = setUp("name");
  const [field] = fields;
  equal(keyboard.editing, false);
  equal(keyboard.insert("x"), false);
  setFocus(scripting, field);
  equal(keyboard.editing, true);
  listen(field, "keyDown", () => heard.push("down"));
  listen(field, "textInput", (e) => heard.push(`text ${e.args[0]}`));
  listen(field, "change", () => heard.push("change"));

  assert.ok(keyboard.insert("日本語"));
  // A single-line field drops the line break, as a paste's.
  assert.ok(keyboard.insert("a\nb"));
  equal(field.model.text, "日本語ab");
  assert.deepEqual(heard, ["text 日本語", "change", "text ab", "change"]);

  field.type = "dynamic";
  equal(keyboard.editing, false);
  equal(keyboard.insert("c"), false);
  equal(field.model.text, "日本語ab");
});

test("maxChars cuts what is typed to the room left, and a full field hears nothing", () => {
  const { fields, scripting, heard, listen, type } = setUp("name");
  const [field] = fields;
  setFocus(scripting, field);
  field.maxChars = 3;
  listen(field, "textInput", () => heard.push("text"));
  type("abcd");
  equal(field.model.text, "abc");
  assert.deepEqual(heard, ["text", "text", "text"]);
});

test("Ctrl with Alt, as AltGr types, is typing, not a shortcut", () => {
  const { fields, scripting, keyboard } = setUp("name");
  const [field] = fields;
  setFocus(scripting, field);
  keyboard.handle("down", { keyCode: 50, charCode: 64, ctrlKey: true, altKey: true });
  keyboard.handle("down", { keyCode: 65, charCode: 97, ctrlKey: true });
  equal(field.model.text, "@");
  assert.deepEqual(field.selection, [0, 1]);
});

test("focus moves with focusOut then focusIn, each naming the other", () => {
  const { fields, scripting, heard, listen } = setUp("name", "pass");
  const [name, pass] = fields;
  listen(name, "focusOut", (e) => heard.push(`out ${e.args[0] === pass.object}`));
  listen(pass, "focusIn", (e) => heard.push(`in ${e.args[0] === name.object}`));
  setFocus(scripting, name);
  setFocus(scripting, pass);
  assert.deepEqual(heard, ["out true", "in true"]);
  equal(name.focused, false);
  equal(pass.focused, true);
});

test("tab moves by tabIndex where any has one, else by place, after a keyFocusChange a listener may cancel", () => {
  const { fields, scripting, keyboard, listen } = setUp("a", "b", "c");
  const [a, b, c] = fields;
  const tab = (shiftKey = false) => keyboard.handle("down", { keyCode: 9, charCode: 9, shiftKey });

  tab();
  equal(scripting.focus, a);
  tab();
  equal(scripting.focus, b);
  tab(true);
  equal(scripting.focus, a);

  // Indices put c first; b, which has none, is left out.
  (c.object as { $tabIndex?: number }).$tabIndex = 1;
  (a.object as { $tabIndex?: number }).$tabIndex = 2;
  tab();
  equal(scripting.focus, c);
  tab();
  equal(scripting.focus, a);

  // Cancelled where focus is, Tab moves nothing.
  listen(a, "keyFocusChange", (e) => {
    e.$prevented = true;
  });
  tab();
  equal(scripting.focus, a);
});

// As Flash Player 32's projector goes, keys sent to it.
test("tab visits a clip a script put on the stage, not the root, and one of what has nothing in it, last", () => {
  const { stage, fields, scripting, keyboard } = setUp("a", "b");
  const clip = (at: number, y: number) => {
    const made = new MovieClip(EMPTY_TIMELINE, {} as MovieClip["library"], "script");
    made.object = { $display: made, $tabEnabled: true } as never;
    made.matrix.ty = y;
    stage.addChildAt(made, at);
    return made;
  };
  const visited = (...expected: DisplayObject[]) => {
    for (const d of expected) {
      keyboard.handle("down", { keyCode: 9, charCode: 9 });
      equal(scripting.focus, d);
    }
  };
  const [a, b] = fields;
  scripting.root = clip(0, 0);
  const empty = clip(1, 5);
  clip(4, 2);

  visited(a, b, empty, a);

  // What it holds gives a clip its place.
  const field = new TextObject(null);
  empty.addChildAt(field, 0);
  visited(empty, b);
});

test("Tab and a script show the focus's rectangle; a press, a field, the root and focusRect false do not", () => {
  const { stage, fields, scripting, keyboard } = setUp("field");
  const [field] = fields;
  const sprite = (index: number, focusRect: boolean | null) => {
    const d = new Container();
    d.object = { $display: d, $buttonMode: true, $tabIndex: index, $focusRect: focusRect } as never;
    stage.addChildAt(d, stage.children.length);
    return d;
  };
  const a = sprite(1, null);
  const off = sprite(2, false);
  (field.object as { $tabIndex?: number }).$tabIndex = 3;
  const tab = () => keyboard.handle("down", { keyCode: 9, charCode: 9 });
  const shows = (d: DisplayObject | null) => highlighted(scripting) === d;

  assert.equal(shows(null), true);
  tab();
  assert.equal(shows(a), true);
  tab();
  assert.equal(scripting.focus === off && shows(null), true);
  tab();
  assert.equal(scripting.focus === field && shows(null), true);

  // A press hides it, the focus kept; a script's focus shows it again.
  setFocus(scripting, a, true);
  assert.equal(shows(a), true);
  keyboard.pressed(a, 0, 0);
  assert.equal(scripting.focus === a && shows(null), true);
  setFocus(scripting, null);
  setFocus(scripting, a, true);
  assert.equal(shows(a), true);

  // Decided as the focus moves: a focusRect set later leaves it shown.
  (a.object as { $focusRect?: boolean }).$focusRect = false;
  assert.equal(shows(a), true);

  // The stage's stageFocusRect stands for a focusRect of null.
  (a.object as { $focusRect?: boolean | null }).$focusRect = null;
  scripting.stageFocusRect = false;
  setFocus(scripting, null);
  setFocus(scripting, a, true);
  assert.equal(scripting.focus === a && shows(null), true);

  // Nor on the stage or the root, which a script focuses to hear the keys.
  scripting.stageFocusRect = true;
  scripting.stage = stage;
  scripting.root = a as never;
  for (const target of [stage, a]) {
    setFocus(scripting, null);
    setFocus(scripting, target, true);
    assert.equal(scripting.focus === target && shows(null), true);
  }
});

test("a click focuses a field after a mouseFocusChange, and the stage's click takes it away", () => {
  const { stage, fields, scripting, keyboard, heard, listen } = setUp("a");
  const [a] = fields;
  listen(stage, "mouseFocusChange", (e) => heard.push(`change ${e.args[0] === a.object}`));
  keyboard.pressed(a, 0, 0);
  equal(scripting.focus, a);
  // The stage's: a change on the field, bubbling to the stage, naming nothing.
  keyboard.pressed(stage, 0, 0);
  equal(scripting.focus, null);
  assert.deepEqual(heard, ["change true", "change false"]);
});

test("an object taken off its parent, or hidden, loses focus", () => {
  const { stage, fields, scripting } = setUp("a", "b");
  const [a, b] = fields;
  setFocus(scripting, a);
  stage.removeChild(a);
  equal(scripting.focus, null);

  setFocus(scripting, b);
  const hidden = new Places();
  hidden.add({
    depth: 1,
    move: true,
    character: null,
    matrix: null,
    colorTransform: null,
    ratio: null,
    name: null,
    clipDepth: null,
    className: null,
    hasImage: false,
    blendMode: null,
    cacheAsBitmap: null,
    visible: false,
    opaqueBackground: null,
    filters: null,
    metaData: null,
    actions: null,
    corrupt: 0,
  });
  b.applyPlace(hidden, 0);
  equal(scripting.focus, null);
});

test("a drag selects from the press, by characters, or by words and lines after a double or triple click", () => {
  const { fields, keyboard } = setUp("name");
  const [field] = fields;
  field.multiline = true;
  field.model.setText("one two\rthree");
  // Just inside index i's character, on its line: the point a press there makes.
  const at = (i: number): [number, number] => {
    const line = field.layout.lines.find((l) => i < l.end) ?? field.layout.lines[0];
    const c = line.chars[i - line.start];
    return [(c.x + 1) / 20, (line.y + line.ascent) / 20];
  };

  keyboard.pressed(field, ...at(1));
  keyboard.dragged(field, ...at(6));
  assert.deepEqual([field.anchor, field.caret], [1, 6]);
  keyboard.dragged(field, ...at(0));
  assert.deepEqual([field.anchor, field.caret], [1, 0]);

  keyboard.pressed(field, ...at(5), 2);
  assert.deepEqual(field.selection, [4, 7]);
  keyboard.dragged(field, ...at(1));
  assert.deepEqual(field.selection, [0, 7]);

  keyboard.pressed(field, ...at(9), 3);
  assert.deepEqual(field.selection, [8, 13]);

  field.selectable = false;
  keyboard.pressed(field, ...at(1));
  keyboard.dragged(field, ...at(6));
  assert.deepEqual(field.selection, [8, 13]);
});

const ctrl = (keyboard: KeyboardInput, letter: string) =>
  keyboard.handle("down", {
    keyCode: letter.toUpperCase().charCodeAt(0),
    charCode: letter.charCodeAt(0),
    ctrlKey: true,
  });

test("a paste types the clipboard's text: a TextEvent, then restrict, maxChars and Event.CHANGE", () => {
  const { fields, scripting, keyboard, heard, listen } = setUp("name");
  const [field] = fields;
  setFocus(scripting, field);
  listen(field, "textInput", (e) => heard.push(`text ${JSON.stringify(e.args[0])}`));
  listen(field, "change", () => heard.push("change"));

  // A single-line field drops the line breaks, and every control character.
  equal(keyboard.paste({ text: "ab\r\ncd\tef" }), true);
  equal(field.model.text, "abcdef");
  assert.deepEqual(heard, ['text "abcdef"', "change"]);
  equal(field.caret, 6);

  // Over the selection, what restrict lets through, cut to the room maxChars leaves.
  heard.length = 0;
  field.select(1, 3);
  field.restrict = "a-z";
  field.maxChars = 7;
  keyboard.paste({ text: "XY12z" });
  equal(field.model.text, "axyzdef");
  assert.deepEqual(heard, ['text "XY12z"', "change"]);

  // Full, it hears nothing; with an empty clipboard nothing is pasted, the selection kept.
  heard.length = 0;
  keyboard.paste({ text: "q" });
  field.maxChars = 0;
  field.select(0, 2);
  keyboard.paste({ text: "" });
  equal(field.model.text, "axyzdef");
  assert.deepEqual(field.selection, [0, 2]);
  assert.deepEqual(heard, []);
});

test("a multiline field keeps a paste's line breaks as Flash's, and a listener may cancel it", () => {
  const { fields, scripting, keyboard, heard, listen } = setUp("name");
  const [field] = fields;
  field.multiline = true;
  setFocus(scripting, field);
  listen(field, "textInput", (e) => {
    heard.push(JSON.stringify(e.args[0]));
    e.$prevented = e.args[0] === "no";
  });

  keyboard.paste({ text: "one\r\ntwo\nthree" });
  equal(field.model.text, "one\rtwo\rthree");
  assert.deepEqual(heard, ['"one\\ntwo\\nthree"']);
  keyboard.paste({ text: "no" });
  equal(field.model.text, "one\rtwo\rthree");
});

test("copy and cut give the selection, a cut deleting it; a password gives nothing", () => {
  const { fields, scripting, keyboard, heard, listen, clipboard, written } = setUp("name", "pass");
  const [field, pass] = fields;
  field.multiline = true;
  field.model.setText("one\rtwo");
  setFocus(scripting, field);
  listen(field, "change", () => heard.push("change"));

  field.select(2, 5);
  assert.deepEqual(keyboard.copy(), { text: "e\nt" });
  equal(field.model.text, "one\rtwo");
  assert.deepEqual(keyboard.copy(true), { text: "e\nt" });
  equal(field.model.text, "onwo");
  equal(field.caret, 2);
  assert.deepEqual(heard, ["change"]);
  // The copy event carries the data: no write of the host's own.
  assert.deepEqual(written, []);
  equal(clipboard.data.text, "e\nt");

  // Nothing selected, nothing copied.
  equal(keyboard.copy(), null);

  pass.displayAsPassword = true;
  pass.model.setText("secret");
  pass.select(0, 6);
  setFocus(scripting, pass);
  equal(keyboard.copy(), null);
  equal(keyboard.copy(true), null);
  equal(pass.model.text, "secret");
  // But a password field takes a paste: what the SWF itself last copied, where the host gives nothing.
  keyboard.paste();
  equal(pass.model.text, "et");
});

test("a selectable dynamic field copies and selects all, but neither cuts nor takes a paste", () => {
  const { fields, scripting, keyboard } = setUp("label");
  const [field] = fields;
  field.type = "dynamic";
  field.model.setText("hello");
  setFocus(scripting, field);

  equal(ctrl(keyboard, "a"), true);
  assert.deepEqual(field.selection, [0, 5]);
  keyboard.handle("down", { keyCode: 37, charCode: 0, shiftKey: true });
  assert.deepEqual(field.selection, [0, 4]);
  assert.deepEqual(keyboard.copy(), { text: "hell" });
  equal(keyboard.copy(true), null);
  equal(keyboard.paste({ text: "x" }), false);
  // Typing does nothing to it, and goes on to the page.
  equal(keyboard.handle("down", { keyCode: 66, charCode: 98 }), false);
  equal(field.model.text, "hello");

  // One that cannot be selected selects nothing, and keeps no keys from the page.
  field.selectable = false;
  field.select(0, 0);
  ctrl(keyboard, "a");
  assert.deepEqual(field.selection, [0, 0]);
  equal(keyboard.handle("down", { keyCode: 37, charCode: 0 }), false);
});

test("an object with focus that is not a field hears copy, cut, paste and selectAll", () => {
  const { stage, scripting, keyboard, heard, listen, clipboard, written } = setUp();
  const sprite = new Container();
  sprite.object = { $display: sprite } as never;
  stage.addChildAt(sprite, 0);
  setFocus(scripting, sprite);
  for (const type of ["copy", "cut", "paste", "selectAll"]) {
    listen(sprite, type, (e) =>
      heard.push(
        `${type} bubbles ${e.$bubbles} read ${clipboard.readable} write ${clipboard.writable}`,
      ),
    );
  }

  listen(sprite, "copy", () => clipboard.set("air:text", "from copy"));
  assert.deepEqual(keyboard.copy(), { text: "from copy" });
  // A cut that writes nothing leaves the browser's event alone.
  equal(keyboard.copy(true), null);
  equal(keyboard.paste({ text: "pasted" }), true);
  equal(ctrl(keyboard, "a"), true);
  assert.deepEqual(heard, [
    "copy bubbles false read false write true",
    "cut bubbles false read false write true",
    "paste bubbles true read true write true",
    "selectAll bubbles false read false write true",
  ]);
  equal(clipboard.data.text, "pasted");
  assert.deepEqual(written, []);

  // Nothing with focus: the stage hears none of them, and the browser keeps Ctrl+A.
  setFocus(scripting, null);
  equal(ctrl(keyboard, "a"), false);
  equal(keyboard.copy(), null);
  equal(keyboard.paste({ text: "x" }), false);
});

test("a key handler's write reaches the host when the key's handling ends", () => {
  const { stage, keyboard, listen, clipboard, written } = setUp();
  listen(stage, "keyDown", () => {
    clipboard.set("air:text", "one");
    clipboard.set("air:html", "<b>one</b>");
  });
  keyboard.handle("down", { keyCode: 66, charCode: 98 });
  assert.deepEqual(written, [{ text: "one", html: "<b>one</b>" }]);
  equal(clipboard.writable, false);
  // A key whose handlers write nothing writes nothing to the host.
  keyboard.handle("up", { keyCode: 66, charCode: 98 });
  equal(written.length, 1);
});

test("reassigning focus settles a field in Flash Player and an onstage field in AIR", () => {
  for (const air of [false, true]) {
    for (const attached of [false, true]) {
      const { scripting, stage } = setUp();
      Object.assign(scripting, { air, stage });
      const field = new TextObject(null);
      if (attached) {
        stage.addChildAt(field, stage.children.length);
      }

      setFocus(scripting, field);
      field.width = 100;
      field.autoSize = "center";
      field.deferFit();
      setFocus(scripting, field);
      field.wordWrap = true;
      field.settle();
      assert.equal(field.width, !air || attached ? 4 : 100);
    }
  }
});

test("focus listeners can change a pending fit before the field takes its new bounds", () => {
  const {
    fields: [old, field],
    scripting,
    listen,
  } = setUp("previous", "field");
  setFocus(scripting, old);
  field.type = "dynamic";
  field.width = 100;
  field.autoSize = "center";
  field.deferFit();
  listen(old, "focusOut", () => {
    field.wordWrap = true;
  });
  setFocus(scripting, field);
  assert.equal(field.width, 100);
});

test("reassigning focus reveals a nonzero caret even when the field was manually scrolled", () => {
  for (const air of [false, true]) {
    const {
      fields: [field],
      scripting,
      stage,
    } = setUp("field");
    Object.assign(scripting, { stage, air });
    field.height = 15;
    field.model.setText("a\rb\rc\rd\re\rf");
    field.multiline = true;
    field.select(8, 8);
    field.scrollV = 1;
    setFocus(scripting, field);
    assert.equal(field.scrollV > 1, !air);
    field.scrollV = 1;
    setFocus(scripting, field);
    assert.ok(field.scrollV > 1);
    field.select(0, 0);
    field.scrollV = 3;
    setFocus(scripting, field);
    assert.equal(field.scrollV, 3);

    field.select(8, 0);
    field.scrollV = 3;
    setFocus(scripting, field);
    assert.equal(field.scrollV, 1);
  }
});

test("Num Lock is a standard key to Flash, though on the numeric keypad to a browser", () => {
  const { stage, keyboard, heard, listen } = setUp();
  listen(stage, "keyDown", (e) => heard.push(`${e.args[1]} at ${e.args[2]}`));
  for (const keyCode of [144, 97, 17]) {
    keyboard.handle("down", { keyCode, charCode: 0, location: keyCode === 17 ? 2 : 3 });
  }

  assert.deepEqual(heard, ["144 at 0", "97 at 3", "17 at 2"]);
});
