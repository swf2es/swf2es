// Text fields bound to AVM1 variables in node, and the focused field's
// selection.
import assert from "node:assert/strict";
import { test } from "node:test";
import { traces } from "./text-fields.ts";

test("a bound field and its variable show each other's changes, and Selection finds its selection", async () => {
  assert.deepEqual(
    await traces(
      [
        `trace(v + " " + t.variable); v = "set"; trace(t.text); t.text = "typed"; trace(v);
t.variable = "mc.w"; trace(mc.w); mc.w = "inner"; trace(t.text + " " + v);
Selection.setFocus(t); trace(Selection.getFocus() + " " + Selection.getBeginIndex() + " " + Selection.getEndIndex());
Selection.setSelection(1, 3); t.replaceSel("_"); trace(t.text + " " + Selection.getCaretIndex());`,
      ],
      8,
      "v",
    ),
    ["Hello v", "set", "typed", "Hello", "inner typed", "_level0.t 0 5", "i_er 2"],
  );
});

test("a field whose variable's clip is not there yet is bound as a clip of that name is made", async () => {
  assert.deepEqual(
    await traces(
      [
        `createEmptyMovieClip("other", 5); trace(t.text);
createEmptyMovieClip("later", 6); trace(later.x + " " + t.text); later.x = "y"; trace(t.text);
later.removeMovieClip(); createEmptyMovieClip("later", 7); later.x = "z"; trace(t.text);`,
      ],
      8,
      "later.x",
    ),
    ["Hello", "undefined Hello", "y", "z"],
  );
});

test("a throw from the variable's toString as the field binds does not stop the field being made", async () => {
  assert.deepEqual(
    await traces(
      [
        `v = {toString: function () { throw "no"; }}; trace("set");`,
        `trace(typeof t + " " + t._name);`,
      ],
      8,
      "v",
      1,
    ),
    ["set", "object t"],
  );
});

/** A clip `c` with a field `t` of a few lines, too small for its text, bound to the clip's `msg`. */
const LONG = `createEmptyMovieClip("c", 3); c.createTextField("t", 1, 0, 0, 60, 30);
c.t.multiline = true; c.t.wordWrap = true; c.t.variable = "msg";
c.msg = "one two three four five six seven eight nine ten eleven twelve thirteen";
max = c.t.maxscroll; trace(max > 3);
function is(value) { return value === max ? "max" : value; }`;

test("a variable's scroll and maxscroll are the field's it shows in, read of the variable itself", async () => {
  for (const version of [6, 8]) {
    const told = await traces(
      [
        `${LONG}
trace(is(c.msg.maxscroll) + " " + c.msg.scroll + " " + typeof c.msg.maxscroll);
trace(is(c["msg"].maxscroll) + " " + is(eval("c.msg").maxscroll) + " " + is(eval("/c:msg").maxscroll));
with (c) { trace(is(msg.maxscroll)); }
c.f = function () { trace(is(c.msg.maxscroll) + " " + is(this.msg.maxscroll)); }; c.f();
c.msg.scroll = 2; trace(c.t.scroll + " " + c.msg.scroll);
c.msg.scroll += 1; c.msg.scroll++; trace(c.t.scroll);
c.msg.scroll = c.msg.maxscroll; trace(is(c.t.scroll));
c.msg.scroll = 99; trace(is(c.t.scroll)); c.msg.maxscroll = 1; trace(is(c.t.maxscroll));
c.msg.other = 3; trace(c.msg.length + " " + c.msg.other + " " + c.msg);`,
      ],
      version,
    );
    const nothing = version < 7 ? "" : "undefined";
    assert.deepEqual(
      told,
      [
        "true",
        "max 1 number",
        "max max max",
        "max",
        "max max",
        "2 2",
        "4",
        "max",
        "max",
        "max",
        `71 ${nothing} one two three four five six seven eight nine ten eleven twelve thirteen`,
      ],
      `SWF ${version}`,
    );
  }
});

test("a value that shows in no field, or was put elsewhere first, has no scroll", async () => {
  assert.deepEqual(
    await traces(
      [
        `${LONG}
q = c.msg; trace(q.maxscroll); list = [c.msg]; trace(list[0].maxscroll);
trace((c.msg + "").maxscroll); trace(c.msg.hscroll); trace(eval("c.msg.maxscroll"));
c.other = c.msg; trace(c.other.maxscroll); function f() { var msg = "local"; trace(msg.maxscroll); } f();
String.prototype.maxscroll = "all"; trace(c.other.maxscroll + " " + is(c.msg.maxscroll));
delete String.prototype.maxscroll;
c.msg = null; trace(c.msg.maxscroll); c.msg = true; trace(c.msg.maxscroll); c.msg = 5; trace(c.msg.scroll);
c.msg = {}; trace(c.msg.maxscroll); delete c.msg; trace(c.msg.maxscroll);`,
      ],
      8,
    ),
    [
      "true",
      ...[
        "undefined",
        "undefined",
        "undefined",
        "undefined",
        "undefined",
        "undefined",
        "undefined",
      ],
      "all max",
      ...["undefined", "1", "1", "undefined", "undefined"],
    ],
  );
});

test("of two fields that show a variable, the last bound scrolls with it", async () => {
  assert.deepEqual(
    await traces(
      [
        `${LONG}
c.createTextField("tall", 9, 0, 0, 60, 500); c.tall.multiline = true; c.tall.wordWrap = true;
c.tall.variable = "msg"; trace(c.msg.maxscroll); c.msg.scroll = 3; trace(c.t.scroll);
c.tall.removeTextField(); trace(is(c.msg.maxscroll)); c.other = "short"; c.t.variable = "other";
trace(c.msg.maxscroll + " " + c.other.maxscroll);`,
      ],
      8,
    ),
    ["true", "1", "1", "max", "undefined 1"],
  );
});
