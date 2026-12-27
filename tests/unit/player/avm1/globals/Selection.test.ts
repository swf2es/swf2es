// AVM1's Selection: what getFocus gives as the focus moves, moves made from
// an onKillFocus, by Tab and by a press too, and setSelection's arguments, as
// Flash Player 32's projector traced each, alike at SWF 6 and 8.
import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "../network.ts";

/** A log of who hears what and has the focus then, and three clips; `p`'s onKillFocus runs `act` once. */
const FOCUS = `
L = function(s) { trace(s + " | " + Selection.getFocus()); };
mk = function(n, d) {
  var c = _root.createEmptyMovieClip(n, d);
  c.focusEnabled = true;
  c.onSetFocus = function(o) { L(n + " set " + o); };
  c.onKillFocus = function(o) {
    L(n + " kill " + o);
    if (n == "p" && _root.act != null) { var f = _root.act; _root.act = null; f(); L("acted"); }
  };
};
listener = new Object();
listener.onSetFocus = function(o, n) { L("listener " + o + " " + n); };
move = function(to, f) {
  _root.act = null;
  Selection.setFocus(null);
  mk("p", 1); mk("q", 2); mk("r", 3);
  Selection.setFocus(p);
  _root.act = f;
  Selection.addListener(listener);
  L(Selection.setFocus(to));
  Selection.removeListener(listener);
};
`;

/** Three fields side by side and a clip after them; every onKillFocus runs `act`, the first `times` times. */
const FIELDS = `
said = "";
say = function(s) { said += (said == "" ? "" : " ") + s; };
hear = function(d, n) {
  d.onSetFocus = function(o) { say("S" + n + ":" + o + "@" + Selection.getFocus()); };
  d.onKillFocus = function(o) {
    say("K" + n + ":" + o + "@" + Selection.getFocus());
    if (_root.times > 0) { _root.times = _root.times - 1; act(this); }
  };
};
field = function(n, d, x) {
  _root.createTextField(n, d, x, 10, 60, 20);
  _root[n].type = "input";
  _root[n].text = n;
  hear(_root[n], n);
};
field("f1", 1, 10); field("f2", 2, 80); field("f3", 3, 150);
createEmptyMovieClip("c", 4);
c._x = 220;
c._y = 10;
c.beginFill(0);
c.lineTo(60, 0);
c.lineTo(60, 20);
c.lineTo(0, 20);
c.endFill();
c.focusEnabled = true;
c.tabEnabled = true;
hear(c, "c");
listener = new Object();
listener.onSetFocus = function(o, n) { say("L" + o + ">" + n + "@" + Selection.getFocus()); };
Selection.addListener(listener);
times = 0;
act = null;
`;

for (const version of [6, 8]) {
  /** What is heard as the focus goes from `from`, by a script, Tab or a press, each onKillFocus asking `ask` of it; and where it ends. */
  const asked = async (
    from: string,
    how: "tab" | "press" | "f2" | "c" | "null",
    ask: string,
    times = 1,
  ) => {
    const to = how === "tab" || how === "press" ? "" : `Selection.setFocus(${how});`;
    const p = await play(
      `${FIELDS}Selection.setFocus(${from});
act = function(self) { ${ask} };
times = ${times};
said = "";
${to}
onKeyUp = function() { trace(said + " | " + Selection.getFocus()); };
Key.addListener(this);`,
      {},
      version,
    );
    if (how === "tab") {
      p.player.keyboard?.handle("down", { keyCode: 9, charCode: 9 });
    }

    if (how === "press") {
      p.player.pointer?.handle("down", { x: 110, y: 20 });
      p.player.pointer?.handle("up", { x: 110, y: 20 });
    }

    p.player.keyboard?.handle("up", { keyCode: 65, charCode: 97 });
    return take(p).join().replaceAll("_level0.", "");
  };
  const first = "Kf1:f2@f1 Sf2:f1@f2 Lf1>f2@f2";
  const back = `${first} Kf2:f1@f2 Sf1:f2@f1 Lf2>f1@f1 | f1`;
  const keep = "Selection.setFocus(self);";

  test(`SWF ${version}: a field that asks for the focus back as it loses it to a field gets it back`, async () => {
    assert.equal(await asked("f1", "f2", keep), back);
    // Both fields hold on to it: the first keeps it, and there it ends.
    assert.equal(await asked("f1", "f2", keep, 9), back);
    assert.equal(await asked("f1", "tab", keep, 9), back);
    assert.equal(
      await asked("c", "f2", keep),
      "Kc:f2@c Sf2:c@f2 Lc>f2@f2 Kf2:c@f2 Sc:f2@c Lf2>c@c | c",
    );
    // To a clip, or to nothing, it goes.
    assert.equal(await asked("f1", "c", keep), "Kf1:c@f1 Sc:f1@c Lf1>c@c | c");
    assert.equal(await asked("f3", "tab", keep), "Kf3:c@f3 Sc:f3@c Lf3>c@c | c");
    assert.equal(await asked("f1", "null", keep), "Kf1:null@f1 Lf1>null@null | null");
  });

  test(`SWF ${version}: a press leaves the focus on the field it was made on, whatever asks for it`, async () => {
    assert.equal(await asked("f1", "press", keep), `${first} | f2`);
    assert.equal(
      await asked("f1", "press", "Selection.setFocus(f3);"),
      `Kf1:f2@f1 Kf1:f3@f1 Sf3:f1@f3 Lf1>f3@f3 Sf2:f1@f2 Lf1>f2@f2 | f2`,
    );
  });

  test(`SWF ${version}: what an onKillFocus asks for last gets the focus after the field under way`, async () => {
    const other =
      "Kf1:f2@f1 Kf1:f3@f1 Sf3:f1@f3 Lf1>f3@f3 Sf2:f1@f2 Lf1>f2@f2 Kf2:f3@f2 Sf3:f2@f3 Lf2>f3@f3 | f3";
    assert.equal(await asked("f1", "f2", "Selection.setFocus(f3);"), other);
    assert.equal(await asked("f1", "tab", "Selection.setFocus(f3);"), other);
    assert.equal(
      await asked("f1", "tab", "Selection.setFocus(c);"),
      "Kf1:f2@f1 Kf1:c@f1 Sc:f1@c Lf1>c@c Sf2:f1@f2 Lf1>f2@f2 Kf2:c@f2 Sc:f2@c Lf2>c@c | c",
    );
    assert.equal(
      await asked("f1", "f2", "Selection.setFocus(null); Selection.setFocus(self);"),
      "Kf1:f2@f1 Kf1:null@f1 Lf1>null@null Sf1:null@f1 Lnull>f1@f1 " +
        "Sf2:f1@f2 Lf1>f2@f2 Kf2:f1@f2 Sf1:f2@f1 Lf2>f1@f1 | f1",
    );
    assert.equal(
      await asked("f1", "f2", "Selection.setFocus(self); Selection.setFocus(null);"),
      "Kf1:f2@f1 Kf1:null@f1 Lf1>null@null Lf1>null@null | null",
    );
  });

  const moved = async (to: string, act = "null") => {
    const played = await play(`${FOCUS}move(${to}, ${act});`, {}, version);
    const lines = take(played).map((line) => line.replaceAll("_level0.", ""));
    return lines.slice(lines.indexOf("p set null | p") + 1);
  };

  test(`SWF ${version}: what loses the focus has it still as it hears onKillFocus`, async () => {
    assert.deepEqual(await moved(`"q"`), [
      "p kill q | p",
      "q set p | q",
      "listener p q | q",
      "true | q",
    ]);
    assert.deepEqual(await moved("null"), [
      "p kill null | p",
      "listener p null | null",
      "true | null",
    ]);
  });

  test(`SWF ${version}: a move made in an onKillFocus is made, and then the one under way`, async () => {
    const inner = ["p kill r | p", "r set p | r", "listener p r | r", "acted | r"];
    const act = `function() { Selection.setFocus("r"); }`;
    assert.deepEqual(await moved(`"q"`, act), [
      "p kill q | p",
      ...inner,
      "q set p | q",
      "listener p q | q",
      "true | q",
    ]);
    assert.deepEqual(await moved("null", act), [
      "p kill null | p",
      ...inner,
      "listener p null | null",
      "true | null",
    ]);
    assert.deepEqual(await moved(`"q"`, "function() { Selection.setFocus(p); }"), [
      "p kill q | p",
      "acted | p",
      "q set p | q",
      "listener p q | q",
      "true | q",
    ]);
  });

  test(`SWF ${version}: an onKillFocus that clears the focus, or removes what it goes to, leaves none`, async () => {
    const cleared = ["p kill null | p", "listener p null | null", "acted | null"];
    assert.deepEqual(await moved(`"q"`, "function() { Selection.setFocus(null); }"), [
      "p kill q | p",
      ...cleared,
      "listener p null | null",
      "true | null",
    ]);
    assert.deepEqual(await moved(`"q"`, "function() { q.removeMovieClip(); }"), [
      "p kill q | p",
      "acted | p",
      "listener p null | null",
      "true | null",
    ]);
    // What it removes itself is null to what comes next, which gets the focus all the same.
    assert.deepEqual(await moved(`"q"`, "function() { p.removeMovieClip(); }"), [
      "p kill q | p",
      ...cleared,
      "q set null | q",
      "listener null q | q",
      "true | q",
    ]);
  });

  test(`SWF ${version}: hiding a clip takes the focus on its way to it, not the one it is losing`, async () => {
    assert.deepEqual(await moved(`"q"`, "function() { p._visible = false; }"), [
      "p kill q | p",
      "acted | p",
      "q set p | q",
      "listener p q | q",
      "true | q",
    ]);
    assert.deepEqual(await moved(`"q"`, "function() { q._visible = false; }"), [
      "p kill q | p",
      "p kill null | p",
      "listener p null | null",
      "acted | null",
      "q set p | q",
      "listener p q | q",
      "true | q",
    ]);
  });

  test(`SWF ${version}: a field hidden on the focus's way to it gets it, with nothing more told`, async () => {
    assert.equal(await asked("f1", "f2", "f2._visible = false;"), `${first} | f2`);
  });

  test(`SWF ${version}: handlers that move the focus for ever run out of stack, which stops the scripts`, async () => {
    const played = await play(
      `${FIELDS}Selection.setFocus(f1);
f1.onSetFocus = function() { Selection.setFocus(f2); };
f2.onSetFocus = function() { Selection.setFocus(f1); };
Selection.setFocus(f2);`,
      {},
      version,
    );
    assert.ok(played.avm1.rt.disabled);
    assert.deepEqual(played.errors, []);
  });

  test(`SWF ${version}: setSelection takes two arguments, and nothing less or more`, async () => {
    const played = await play(
      `createTextField("t", 1, 0, 0, 100, 20);
var t = _root.t;
t.type = "input";
t.text = "ABCDE";
t.onKillFocus = function() { trace("kill " + Selection.getFocus() + " " + Selection.getBeginIndex()); };
Selection.setFocus(t);
function show(what) {
  t.replaceSel("X");
  trace(what + " " + t.text);
  t.text = "ABCDE";
  Selection.setSelection(0, 1);
}
Selection.setSelection(0, 1);
Selection.setSelection(2); show("one");
Selection.setSelection(); show("none");
Selection.setSelection(2, undefined); show("undefined");
Selection.setSelection(2, 5); show("two");
Selection.setSelection(3, 4, 5); show("three");
Selection.setFocus(null);`,
      {},
      version,
    );

    assert.deepEqual(take(played), [
      "one XBCDE",
      "none XBCDE",
      "undefined XCDE",
      "two ABX",
      "three XBCDE",
      "kill _level0.t -1",
    ]);
  });
}
