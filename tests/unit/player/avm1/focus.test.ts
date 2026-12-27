// The focus and what the pointer is over, which Flash moves with it: each
// step's events as Flash Player 32's debug projector traced them under a
// real mouse and keyboard.
import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "./network.ts";

// Three clips side by side and a field, whose events trace; `act` moves the
// focus, from a key, or from a clip's or Mouse's handler a key sets.
const MOVIE = `
  function box(n, x) {
    var c = _root.createEmptyMovieClip(n, _root.getNextHighestDepth());
    c.beginFill(0xff0000, 100);
    c.lineTo(100, 0);
    c.lineTo(100, 100);
    c.lineTo(0, 100);
    c.lineTo(0, 0);
    c.endFill();
    c._x = x;
    c._y = 100;
    return c;
  }
  function hear(c) {
    var names = ["onRollOver", "onRollOut", "onPress", "onRelease", "onReleaseOutside",
      "onDragOver", "onDragOut", "onSetFocus", "onKillFocus"];
    for (var i = 0; i < names.length; i++) { one(c, names[i]); }
  }
  function one(c, n) {
    c[n] = function() {
      trace(this._name + " " + n);
      if (this[n + "Do"] != undefined) { _root.act(this[n + "Do"]); }
    };
  }
  function act(k) {
    if (k == "a") { Selection.setFocus(a); }
    if (k == "b") { Selection.setFocus(b); }
    if (k == "c") { Selection.setFocus(c); }
    if (k == "t") { Selection.setFocus(t); }
    if (k == "n") { Selection.setFocus(null); }
    trace("did " + k);
  }
  var a = box("a", 0);
  var b = box("b", 150);
  var c = box("c", 300);
  hear(a); hear(b); hear(c);
  _root.createTextField("t", 50, 450, 100, 100, 100);
  var t = _root["t"];
  t.type = "input";
  t.text = "text";
  t.onSetFocus = function() { trace("t onSetFocus"); };
  t.onKillFocus = function() { trace("t onKillFocus"); };
  var down = "";
  var up = "";
  var keys = new Object();
  keys.onKeyDown = function() {
    var k = String.fromCharCode(Key.getAscii());
    if (k == "P") { c.onPressDo = "n"; }
    else if (k == "Q") { c.onPressDo = "a"; }
    else if (k == "R") { c.onPressDo = "t"; }
    else if (k == "S") { c.onPressDo = undefined; c.onReleaseDo = "t"; }
    else if (k == "D") { down = "n"; }
    else if (k == "U") { down = ""; up = "n"; }
    else if (k == "O") { b.onRollOverDo = "t"; }
    else { act(k); }
  };
  Key.addListener(keys);
  _root.onMouseDown = function() { if (down != "") { act(down); } };
  _root.onMouseUp = function() { if (up != "") { act(up); } };
  stop();`;

/** Plays each step (`x,y` a move, `down`, `up`, a key's character) in MOVIE; what each traced. */
async function steps(...list: string[]): Promise<Record<string, string[]>[]> {
  const movie = await play(MOVIE);
  const { player } = movie;
  try {
    player.tick();
    take(movie);
    let [x, y] = [50, 30];
    return list.map((step) => {
      const at = /^(\d+),(\d+)$/.exec(step);
      if (at) {
        [x, y] = [Number(at[1]), Number(at[2])];
        player.pointer?.handle("move", { x, y });
      } else if (step === "down" || step === "up") {
        player.pointer?.handle(step, { x, y, button: 0 });
      } else {
        const key = { keyCode: 0, charCode: step.charCodeAt(0) };
        player.keyboard?.handle("down", key);
        player.keyboard?.handle("up", key);
      }

      // Nothing comes of the frames between: the pointer is not picked again until it moves.
      const traced = take(movie);
      player.tick();
      player.tick();
      return { [step]: [...traced, ...take(movie).map((l) => `later ${l}`)] };
    });
  } finally {
    player.destroy();
  }
}

test("the focus takes what the pointer is over with it, till the pointer moves, as in Flash", async () => {
  assert.deepEqual(
    await steps("50,30", "a", "a", "b", "t", "50,150", "a", "55,150", "n", "60,150"),
    [
      { "50,30": [] },
      { a: ["a onSetFocus", "did a", "a onRollOver"] },
      { a: ["did a", "a onRollOut", "a onRollOver"] },
      { b: ["a onKillFocus", "b onSetFocus", "did b", "a onRollOut", "b onRollOver"] },
      { t: ["b onKillFocus", "t onSetFocus", "did t", "b onRollOut"] },
      { "50,150": ["a onRollOver"] },
      { a: ["t onKillFocus", "a onSetFocus", "did a", "a onRollOut", "a onRollOver"] },
      { "55,150": [] },
      { n: ["a onKillFocus", "did n", "a onRollOut"] },
      { "60,150": ["a onRollOver"] },
    ],
  );
  // Taken away where there is none, too, and asked for by the field that has it.
  assert.deepEqual(await steps("350,150", "n", "355,150", "t", "350,150", "t"), [
    { "350,150": ["c onRollOver"] },
    { n: ["did n", "c onRollOut"] },
    { "355,150": ["c onRollOver"] },
    { t: ["t onSetFocus", "did t", "c onRollOut"] },
    { "350,150": ["c onRollOver"] },
    { t: ["did t", "c onRollOut"] },
  ]);
});

test("the focus moved in a press's or a release's handler drags out and over, or lets go, as in Flash", async () => {
  assert.deepEqual(await steps("350,150", "P", "down", "up", "Q", "down", "up"), [
    { "350,150": ["c onRollOver"] },
    { P: [] },
    { down: ["c onPress", "did n", "c onDragOut", "c onDragOver"] },
    { up: ["c onRelease"] },
    { Q: [] },
    {
      down: [
        "c onPress",
        "a onSetFocus",
        "did a",
        "c onDragOut",
        "c onReleaseOutside",
        "a onRollOver",
        "a onRollOut",
      ],
    },
    { up: ["c onRollOver"] },
  ]);
  // A field given the focus by a press on something else does not keep it; by a release it does.
  assert.deepEqual(await steps("350,150", "R", "down", "up", "S", "down", "up"), [
    { "350,150": ["c onRollOver"] },
    { R: [] },
    {
      down: ["c onPress", "t onSetFocus", "did t", "c onDragOut", "t onKillFocus", "c onDragOver"],
    },
    { up: ["c onRelease"] },
    { S: [] },
    { down: ["c onPress"] },
    { up: ["c onRelease", "t onSetFocus", "did t", "c onRollOut", "c onRollOver"] },
  ]);
});

test("a press the focus moved before, the pointer not since, reaches no clip, as in Flash", async () => {
  assert.deepEqual(await steps("350,150", "t", "down", "up", "down", "up"), [
    { "350,150": ["c onRollOver"] },
    { t: ["t onSetFocus", "did t", "c onRollOut"] },
    { down: ["t onKillFocus"] },
    { up: ["c onRollOver"] },
    { down: ["c onPress"] },
    { up: ["c onRelease"] },
  ]);
  assert.deepEqual(await steps("350,150", "D", "down", "up", "U", "355,150", "down", "up"), [
    { "350,150": ["c onRollOver"] },
    { D: [] },
    { down: ["did n", "c onRollOut"] },
    { up: ["c onRollOver"] },
    { U: [] },
    { "355,150": [] },
    { down: ["c onPress"] },
    { up: ["did n", "c onDragOut", "c onDragOver", "c onRelease"] },
  ]);
});

test("a press on a field takes the focus back at once, and one a finger makes elsewhere is a move first", async () => {
  assert.deepEqual(await steps("500,150", "t", "down", "up", "n", "down", "up"), [
    { "500,150": [] },
    { t: ["t onSetFocus", "did t"] },
    { down: [] },
    { up: [] },
    { n: ["t onKillFocus", "did n"] },
    { down: ["t onSetFocus"] },
    { up: [] },
  ]);

  const movie = await play(MOVIE);
  try {
    movie.player.tick();
    const key = { keyCode: 0, charCode: "t".charCodeAt(0) };
    movie.player.pointer?.handle("move", { x: 50, y: 30 });
    movie.player.keyboard?.handle("down", key);
    take(movie);
    movie.player.pointer?.handle("down", { x: 350, y: 150, button: 0 });
    movie.player.pointer?.handle("up", { x: 350, y: 150, button: 0 });
    assert.deepEqual(take(movie), ["t onKillFocus", "c onPress", "c onRelease"]);
  } finally {
    movie.player.destroy();
  }
});

test("an onRollOver that moves the focus rolls over again six times and no more, as in Flash", async () => {
  const [, , over, again] = await steps("50,30", "O", "200,150", "205,150");
  const round = ["b onRollOver", "did t", "b onRollOut"];
  assert.deepEqual(over["200,150"], [
    "b onRollOver",
    "t onSetFocus",
    ...round.slice(1),
    ...Array.from({ length: 5 }, () => round).flat(),
  ]);
  assert.deepEqual(again["205,150"], Array.from({ length: 6 }, () => round).flat());
});
