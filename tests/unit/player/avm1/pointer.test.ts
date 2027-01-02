// An AVM1 movie's own pointer, played alone: presses dragged between
// buttons and clips that do and do not track as a menu's, as Flash Player
// 32's Windows debug projector traced dragsMovie under real presses.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import type { MovieClip } from "../../../../packages/player/dist/display/display.js";
import { ButtonObject } from "../../../../packages/player/dist/display/display.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { mouseMovie } from "../../../avm1-input.ts";
import { DRAG_STEPS, DRAGS_ALONE, dragsMovie } from "../../../avm1-picks.ts";

import { rectPath } from "../../../player/cases/common.ts";
import * as w from "../../../swf-writer.ts";
import { actions, files, play, playSwf, take } from "./network.ts";

test("a press reaches other buttons only where it and they track as a menu's, as in Flash", async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const lines: string[] = [];
  const avm1 = new Avm1(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    audio: null,
  });
  const player = new Player(dragsMovie(), null, avm1);
  try {
    await player.start();
    player.tick();
    let x = 0;
    let y = 0;
    for (const step of DRAG_STEPS) {
      switch (step[0]) {
        case "move":
        case "down":
          [, x, y] = step;
          player.pointer?.handle("move", { x, y });
          if (step[0] === "down") {
            player.pointer?.handle("down", { x, y, button: 0 });
          }

          break;
        case "up":
          player.pointer?.handle("up", { x, y, button: 0 });
          break;
        case "wait":
          for (let i = Math.max(1, Math.round(step[1] / (1000 / 24))); i > 0; i--) {
            player.tick();
          }

          break;
      }
    }

    assert.deepEqual(lines, DRAGS_ALONE);
  } finally {
    player.destroy();
  }
});

test("a press let go unheard is released outside, and only the left button's leaves what it is on", async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const lines: string[] = [];
  const avm1 = new Avm1(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    audio: null,
  });
  const player = new Player(mouseMovie("b"), null, avm1);
  try {
    await player.start();
    const at = { x: 10, y: 10 };
    player.pointer?.handle("move", at);
    player.pointer?.handle("down", { ...at, button: 0 });
    player.pointer?.handle("down", { ...at, button: 2 });
    lines.length = 0;
    assert.deepEqual([avm1.input.keyIsDown(1), avm1.input.keyIsDown(2)], [true, true]);

    player.pointer?.handle("up", { ...at, button: 2, canceled: true });
    assert.deepEqual([avm1.input.keyIsDown(1), avm1.input.keyIsDown(2)], [true, false]);
    assert.deepEqual(lines.splice(0), []);

    player.pointer?.handle("up", { ...at, button: 0, canceled: true });
    assert.equal(avm1.input.keyIsDown(1), false);
    player.pointer?.handle("move", { x: 12, y: 10 });
    assert.deepEqual(lines, ["b:up", "b:out", "b:outside", "b:move:12,10", "b:over"]);
  } finally {
    player.destroy();
  }
});

test("a wheel scrolls before Mouse listeners and reports the position they leave behind", async () => {
  const movie = await play(`
    createTextField("t", 1, 0, 0, 120, 110);
    t.multiline = true;
    t.text = "a";
    for (var i = 0; i < 30; i++) t.text += "\\r" + "a";
    t.onScroller = function() { trace("scroll " + t.scroll); };
    var turns = 0;
    var listener = {onMouseWheel: function(d, target) {
      trace("wheel " + d + " " + target.scroll);
      turns++;
      if (turns == 1) t.mouseWheelEnabled = false;
      if (turns == 2) t.mouseWheelEnabled = true;
      if (turns == 3) t.scroll = 17;
      if (turns == 4) Mouse.removeListener(listener);
    }};
    Mouse.addListener(listener);
    stop();
  `);
  try {
    movie.player.tick();
    assert.deepEqual(take(movie), ["scroll 1"]);
    const wheel = (delta: number) => movie.player.pointer?.wheel({ x: 5, y: 5 }, delta);
    assert.equal(wheel(-3), true);
    assert.deepEqual(take(movie), ["wheel -3 4"]);
    assert.equal(wheel(-3), true);
    assert.deepEqual(take(movie), ["wheel -3 4"]);
    assert.equal(wheel(-3), true);
    assert.deepEqual(take(movie), ["wheel -3 7"]);
    assert.equal(wheel(3), true);
    assert.deepEqual(take(movie), ["wheel 3 14"]);
    assert.equal(wheel(3), true);
    assert.deepEqual(take(movie), []);
    assert.equal(wheel(0), true);
    movie.player.tick();
    assert.deepEqual(take(movie), ["scroll 11"]);
    assert.equal(wheel(3), true);
    movie.player.tick();
    assert.deepEqual(take(movie), ["scroll 8"]);
  } finally {
    movie.player.destroy();
  }
});

test("the wheel reports the foreground artwork and scrolls the topmost selectable field", async () => {
  const movie = await play(`
    createTextField("lower", 1, 0, 0, 120, 110);
    lower.multiline = true;
    lower.text = "a";
    for (var i = 0; i < 30; i++) lower.text += "\\ra";
    createTextField("upper", 2, 0, 0, 100, 100);
    upper.selectable = false;
    var n = 0;
    var listener = {onMouseWheel: function(d, target) {
      trace(target._name + " " + lower.scroll);
      n++;
      if (n == 1) {
        createEmptyMovieClip("overlay", 3);
        overlay.beginFill(0); overlay.moveTo(0,0); overlay.lineTo(9,0);
        overlay.lineTo(9,9); overlay.lineTo(0,9); overlay.endFill();
      }
      if (n == 2) overlay.onPress = function() {};
      if (n == 3) { overlay._visible = false; upper.selectable = true; }
    }};
    Mouse.addListener(listener);
    stop();
  `);
  try {
    movie.player.tick();
    for (let i = 0; i < 4; i++) {
      movie.player.pointer?.wheel({ x: 5, y: 5 }, -3);
    }

    assert.deepEqual(take(movie), ["upper 4", "overlay 7", "overlay 7", "upper 7"]);
  } finally {
    movie.player.destroy();
  }
});

test("a wheel picks an authored button's visible records and scrolls outside its hit state", async () => {
  const movie = await play(
    `
      createTextField("lower", -16383, 0, 0, 160, 120);
      lower.multiline = true;
      for (var i = 0; i < 30; i++) lower.text += "a\\r";
      var listener = {onMouseWheel: function(d, target) {
        trace(target._name + "/" + lower.scroll);
      }};
      Mouse.addListener(listener);
      stop();
    `,
    {},
    8,
    [
      w.shape({
        id: 1,
        bounds: [0, 900, 0, 2400],
        fills: [0x33aa22],
        paths: [{ fill1: 1, commands: rectPath(0, 0, 45, 120) }],
      }),
      w.button2Records(2, [
        { states: 7, character: 1 },
        { states: 8, character: 1, tx: 1000 },
      ]),
      w.place({ character: 2, depth: 2, name: "button" }),
    ],
  );
  try {
    movie.player.tick();
    for (const x of [30, 65, 105]) {
      movie.player.pointer?.wheel({ x, y: 30 }, -3);
    }

    assert.deepEqual(take(movie), ["/4", "lower/4", "lower/7"]);
  } finally {
    movie.player.destroy();
  }
});

test("a clip in button mode consumes its child's nonselectable text as artwork", async () => {
  const movie = await play(`
    createTextField("lower", 1, 0, 0, 100, 100);
    lower.multiline = true;
    for (var i = 0; i < 30; i++) lower.text += "a\\r";
    var c = createEmptyMovieClip("parentClip", 2);
    c.createTextField("upper", 1, 0, 0, 100, 100);
    c.upper.selectable = false;
    c.onPress = function() {};
    var listener = {onMouseWheel: function(d, target) { trace(target._name + "/" + lower.scroll); }};
    Mouse.addListener(listener);
    stop();
  `);
  try {
    movie.player.tick();
    movie.player.pointer?.wheel({ x: 25, y: 25 }, -3);
    assert.deepEqual(take(movie), ["upper/1"]);
  } finally {
    movie.player.destroy();
  }
});

test("a text field makes a button of its clip or its button by its whole box, as in Flash", async () => {
  // Each clip a field 100 by 24 alone, 140 apart; what is pressed is what Flash Player 32's
  // mouse pressed.
  const movie = await play(
    `
    var names = ["plain", "empty", "selectable", "input", "nested", "hidden", "hiddenClip", "clear",
      "masked", "byArea", "area", "under", "over"];
    function field(c) { c.createTextField("t", 1, 0, 0, 100, 24); c.t.text = "Hi"; c.t.selectable = false; }
    function box(c, right) { c.beginFill(0, 100); c.lineTo(right, 0); c.lineTo(right, 24); c.lineTo(0, 24); c.lineTo(0, 0); c.endFill(); }
    for (var i = 0; i < names.length; i++) {
      var c = _root.createEmptyMovieClip(names[i], i + 10);
      c._x = 20 + i * 140;
      c._y = 20;
      c.onPress = function() { trace("press " + this._name); };
      if (c != nested && c != hiddenClip && c != byArea && c != under) { field(c); }
    }
    empty.t.text = "";
    selectable.t.selectable = true;
    input.t.selectable = true;
    input.t.type = "input";
    field(nested.createEmptyMovieClip("inner", 1));
    hidden.t._visible = false;
    field(hiddenClip.createEmptyMovieClip("inner", 1));
    hiddenClip.inner._visible = false;
    clear.t._alpha = 0;
    var half = _root.createEmptyMovieClip("half", 50);
    box(half, 50);
    half._x = masked._x;
    half._y = masked._y;
    masked.setMask(half);
    byArea.hitArea = area;
    delete area.onPress;
    box(under, 100);
    over._x = under._x;
    delete over.onPress;
    stop();`,
  );
  /** What a press on the clip `i` along at (x, y) from its corner traces. */
  const press = (i: number, x: number, y: number) => {
    const at = { x: 20 + i * 140 + x, y: 20 + y };
    const pointer = movie.player.pointer;
    assert.ok(pointer);
    pointer.handle("move", at);
    movie.player.tick();
    pointer.handle("down", { ...at, button: 0 });
    pointer.handle("up", { ...at, button: 0 });
    movie.player.tick();
    return take(movie);
  };
  try {
    movie.player.tick();
    const buttons = ["plain", "empty", "selectable", "input", "nested", "", "", "clear"];
    for (const [i, name] of buttons.entries()) {
      const expected = name ? [`press ${name}`] : [];
      // On the text, in the box's blank part and on each of its edges.
      for (const [x, y] of [
        [6, 10],
        [80, 10],
        [0, 0],
        [100, 24],
      ]) {
        assert.deepEqual(press(i, x, y), expected, `${name || i} at ${x}, ${y}`);
      }

      assert.deepEqual(press(i, 101, 10), []);
      assert.deepEqual(press(i, 6, 25), []);
    }

    assert.deepEqual(press(8, 6, 10), ["press masked"]);
    assert.deepEqual(press(8, 80, 10), []);
    // The area's field takes the press for byArea, and byArea's own place none.
    assert.deepEqual(press(9, 6, 10), []);
    assert.deepEqual(press(10, 80, 10), ["press byArea"]);
    // A field in a clip that is no button leaves the press to the one below.
    assert.deepEqual(press(11, 80, 10), ["press under"]);
  } finally {
    movie.player.destroy();
  }
});

test("what is hidden in a clip's hitArea takes a press, in the clip itself not, as in Flash", async () => {
  const movie = await play(`
    function box(c) { c.beginFill(0, 100); c.lineTo(100, 0); c.lineTo(100, 24); c.lineTo(0, 24); c.lineTo(0, 0); c.endFill(); }
    var names = ["child", "deep", "area", "areaChild", "areaField", "areaUnder"];
    for (var i = 0; i < names.length; i++) {
      var c = _root.createEmptyMovieClip(names[i], i + 10);
      c._y = i * 30;
      c.onPress = function() { trace("press " + this._name); };
      c.createEmptyMovieClip("a", 1).createEmptyMovieClip("b", 1);
    }
    box(child.a);
    child.a._visible = false;
    box(deep.a.b);
    deep.a.b._visible = false;
    box(area.a);
    area.a._visible = false;
    area.hitArea = area.a;
    box(areaChild.a.b);
    areaChild.a.b._visible = false;
    areaChild.hitArea = areaChild.a;
    areaField.a.createTextField("t", 2, 0, 0, 100, 24);
    areaField.a.t._visible = false;
    areaField.hitArea = areaField.a;
    box(areaUnder.a.b);
    areaUnder.a._visible = false;
    areaUnder.hitArea = areaUnder.a.b;
    stop();`);
  try {
    movie.player.tick();
    const pressed = [0, 1, 2, 3, 4, 5].map((i) => {
      const at = { x: 80, y: i * 30 + 10 };
      movie.player.pointer?.handle("move", at);
      movie.player.pointer?.handle("down", { ...at, button: 0 });
      movie.player.pointer?.handle("up", { ...at, button: 0 });
      movie.player.tick();
      return take(movie);
    });
    assert.deepEqual(pressed, [
      [],
      [],
      ["press area"],
      ["press areaChild"],
      ["press areaField"],
      ["press areaUnder"],
    ]);
  } finally {
    movie.player.destroy();
  }
});

test("a hitArea is within its clip's masks and its own, not within one of what holds it, as in Flash", async () => {
  // Each cell a clip drawn below its area, 40 by 20, a mask over the area's left half on one
  // of them; what is pressed there and right of it is what Flash Player 32's mouse pressed.
  const masked = ["nothing", "owner", "held", "area", "holder", "root"];
  const movie = await play(
    `
    function box(c, x, y, right, bottom) {
      c.beginFill(0, 100); c.moveTo(x, y); c.lineTo(right, y); c.lineTo(right, bottom);
      c.lineTo(x, bottom); c.lineTo(x, y); c.endFill();
    }
    var masked = [${masked.map((name) => `"${name}"`).join(", ")}];
    for (var i = 0; i < masked.length; i++) {
      var o = {};
      o.root = _root.createEmptyMovieClip("r" + i, i * 3 + 1);
      o.holder = o.root.createEmptyMovieClip("holder", 1);
      o.area = o.holder.createEmptyMovieClip("area", 1);
      o.held = _root.createEmptyMovieClip("h" + i, i * 3 + 2);
      o.owner = o.held.createEmptyMovieClip("owner", 1);
      var mask = _root.createEmptyMovieClip("m" + i, i * 3 + 3);
      o.root._x = i * 60;
      o.held._x = i * 60;
      mask._x = i * 60;
      box(o.area, 0, 0, 40, 20);
      box(o.owner, 0, 25, 5, 30);
      box(mask, 0, 0, 20, 35);
      o.owner.hitArea = o.area;
      o.owner.on = masked[i];
      o.owner.onPress = function () { trace(this.on); };
      if (i > 0) { o[masked[i]].setMask(mask); }
    }
    stop();`,
  );
  const press = (x: number, y: number) => {
    const { pointer } = movie.player;
    assert.ok(pointer);
    pointer.handle("move", { x, y });
    pointer.handle("down", { x, y, button: 0 });
    pointer.handle("up", { x, y, button: 0 });
    movie.player.tick();
    return take(movie);
  };
  try {
    movie.player.tick();
    for (const [i, name] of masked.entries()) {
      assert.deepEqual(press(i * 60 + 10, 10), [name], `${name}: within`);
      const right = ["owner", "held", "area"].includes(name) ? [] : [name];
      assert.deepEqual(press(i * 60 + 30, 10), right, `${name}: right of it`);
    }
  } finally {
    movie.player.destroy();
  }
});

test("a hitArea that is gone leaves its clip its own drawing, unless another took its path, as in Flash", async () => {
  // Each clip draws 50 wide and names an area 100 wide in its place, but where said.
  const movie = await play(`
    function box(c, right) { c.beginFill(0, 100); c.lineTo(right, 0); c.lineTo(right, 24); c.lineTo(0, 24); c.lineTo(0, 0); c.endFill(); }
    var names = ["gone", "again", "fieldGone", "path", "emptied", "fieldMask"];
    for (var i = 0; i < names.length; i++) {
      var c = _root.createEmptyMovieClip(names[i], i + 10);
      c._y = i * 30;
      c.onPress = function() { trace("press " + this._name); };
      box(c, 50);
      if (names[i] == "fieldGone" || names[i] == "fieldMask") {
        _root.createTextField("a" + i, i + 50, 0, i * 30, 100, 24);
        _root["a" + i].selectable = false;
      } else {
        box(_root.createEmptyMovieClip("a" + i, i + 50), 100);
        _root["a" + i]._y = i * 30;
      }
      c.hitArea = _root["a" + i];
    }
    a0.removeMovieClip();
    a1.removeMovieClip();
    box(_root.createEmptyMovieClip("a1", 51), 40);
    a1._x = 60;
    a1._y = 30;
    a2.removeTextField();
    _root["path"].hitArea = "a3";
    a4.unloadMovie();
    var masked = _root.createEmptyMovieClip("masked", 90);
    trace(masked.setMask(a5));
    stop();`);
  try {
    assert.deepEqual(take(movie), ["true"]);
    movie.player.tick();
    const press = (x: number, i: number) => {
      const at = { x, y: i * 30 + 10 };
      movie.player.pointer?.handle("move", at);
      movie.player.pointer?.handle("down", { ...at, button: 0 });
      movie.player.pointer?.handle("up", { ...at, button: 0 });
      movie.player.tick();
      return take(movie).join();
    };
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5].map((i) => [press(25, i), press(80, i)]),
      [
        ["press gone", ""],
        ["", "press again"],
        ["press fieldGone", ""],
        ["press path", ""],
        ["", ""],
        ["press fieldMask", "press fieldMask"],
      ],
    );
  } finally {
    movie.player.destroy();
  }
});

test("_droptarget changes after a move's handlers and a frame's scripts, not as a drag starts or stops, as in Flash", async () => {
  // As Flash Player 32 traced it: two boxes, 200 wide, 80 apart, and a clip dragged over them.
  const movie = await play(`
    function box(c, right, bottom) { c.beginFill(0, 100); c.lineTo(right, 0); c.lineTo(right, bottom); c.lineTo(0, bottom); c.lineTo(0, 0); c.endFill(); }
    var under = _root.createEmptyMovieClip("under", 1);
    box(under, 200, 100);
    var over = _root.createEmptyMovieClip("over", 2);
    box(over, 200, 100);
    over._x = 280;
    var d = _root.createEmptyMovieClip("d", 3);
    box(d, 20, 20);
    d._x = 40;
    d._y = 20;
    var on = false;
    d.onPress = function() {
      this.startDrag(false);
      on = true;
      trace("started " + this._droptarget);
    };
    d.onRelease = function() {
      this.stopDrag();
      on = false;
      trace("stopped " + this._droptarget);
    };
    _root.onMouseMove = function() { if (on) { trace("move " + d._droptarget); } };
    _root.onEnterFrame = function() { if (on) { trace("frame " + d._droptarget); } };`);
  try {
    const { pointer } = movie.player;
    assert.ok(pointer);
    movie.player.tick();
    pointer.handle("move", { x: 45, y: 25 });
    pointer.handle("down", { x: 45, y: 25, button: 0 });
    movie.player.tick();
    movie.player.tick();
    assert.deepEqual(take(movie), ["started ", "frame ", "frame /under"]);
    pointer.handle("move", { x: 230, y: 30 });
    movie.player.tick();
    assert.deepEqual(take(movie), ["move /under", "frame "]);
    pointer.handle("move", { x: 330, y: 30 });
    movie.player.tick();
    assert.deepEqual(take(movie), ["move ", "frame /over"]);
    pointer.handle("up", { x: 330, y: 30, button: 0 });
    assert.deepEqual(take(movie), ["stopped /over"]);
  } finally {
    movie.player.destroy();
  }
});

test("_droptarget names the innermost clip or text field under the pointer, in a button too", async () => {
  const movie = await play(`
    var a = _root.createEmptyMovieClip("a", 1);
    a.onPress = function() {};
    var inner = a.createEmptyMovieClip("inner", 1);
    inner.beginFill(0, 100);
    inner.lineTo(40, 0);
    inner.lineTo(40, 40);
    inner.lineTo(0, 40);
    inner.lineTo(0, 0);
    a.createTextField("t", 2, 50, 0, 40, 24);
    a.t.selectable = false;
    var dragged = _root.createEmptyMovieClip("dragged", 9);
    dragged.startDrag(true);
    _root.onMouseUp = function() { trace(dragged._droptarget); };
    stop();`);
  try {
    movie.player.tick();
    const seen = [20, 70, 45].map((x) => {
      movie.player.pointer?.handle("move", { x, y: 10 });
      movie.player.pointer?.handle("down", { x, y: 10, button: 0 });
      movie.player.pointer?.handle("up", { x, y: 10, button: 0 });
      movie.player.tick();
      return take(movie);
    });
    assert.deepEqual(seen, [["/a/inner"], ["/a/t"], [""]]);
  } finally {
    movie.player.destroy();
  }
});

// Art of 40 by 40, one 20 high to mask with, a button and clips of them.
const ART = [
  w.shape({
    id: 1,
    bounds: [0, 800, 0, 800],
    fills: [0x8888ff],
    paths: [{ fill1: 1, commands: rectPath(0, 0, 40, 40) }],
  }),
  w.shape({
    id: 2,
    bounds: [0, 800, 0, 400],
    fills: [0x00ff00],
    paths: [{ fill1: 1, commands: rectPath(0, 0, 40, 20) }],
  }),
  w.button2(3, 1),
  w.sprite(4, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
  w.sprite(5, 1, [w.place({ depth: 1, character: 3, name: "b" }), w.showFrame(), w.end()]),
];

/** `character` in the `column`th place of 50 pixels, at a depth of its own there. */
const put = (column: number, depth: number, character: number, more: Partial<w.PlaceSpec> = {}) =>
  w.place({
    depth: column * 10 + depth,
    character,
    matrix: { a: 1, b: 0, c: 0, d: 1, tx: (column * 50 + 10) * 20, ty: 0 },
    ...more,
  });

const stage = (tags: Uint8Array[], source: string) =>
  w.swf({
    version: 8,
    width: 400,
    height: 60,
    frameCount: 1,
    tags: [...ART, ...tags, actions(source, 8), w.showFrame(), w.end()],
  });

test("what a level holds takes the pointer, a higher level's first, as in Flash", async () => {
  const inLevel = (name: string, columns: number[]) =>
    stage(
      columns.map((c) => put(c, 1, 4, { name: `c${c}` })),
      columns.map((c) => `c${c}.onPress = function() { trace("${name} " + this); };`).join("\n"),
    );
  const movie = await playSwf(
    stage(
      [put(0, 1, 4, { name: "c0" }), put(1, 1, 4, { name: "c1" })],
      `c0.onPress = function() { trace("main " + this); };
      c1.onPress = c0.onPress;
      loadMovieNum("one.swf", 1);
      loadMovieNum("five.swf", 5);`,
    ),
    { fetch: files({ "one.swf": inLevel("one", [1, 2, 3]), "five.swf": inLevel("five", [3]) }) },
  );
  try {
    movie.player.tick();
    await movie.deliver();
    movie.player.tick();
    const seen = [0, 1, 2, 3].map((column) => {
      const at = { x: column * 50 + 30, y: 20 };
      movie.player.pointer?.handle("move", at);
      movie.player.pointer?.handle("down", { ...at, button: 0 });
      movie.player.pointer?.handle("up", { ...at, button: 0 });
      movie.player.tick();
      return take(movie);
    });
    assert.deepEqual(seen, [
      ["main _level0.c0"],
      ["one _level1.c1"],
      ["one _level1.c2"],
      ["five _level5.c3"],
    ]);
  } finally {
    movie.player.destroy();
  }
});

test("a mask layer takes the pointer from what it leaves out, as in Flash", async () => {
  // A clip below in each column; above it, half out of the mask: a button, a button in a clip,
  // a clip with a handler, and one whose hitArea lies outside the layer.
  const below = [0, 1, 2, 3].map((c) => put(c, 1, 4, { name: `u${c}` }));
  const above = [
    put(0, 4, 3, { name: "m0" }),
    put(1, 4, 5, { name: "m1" }),
    put(2, 4, 4, { name: "m2" }),
    put(3, 4, 4, { name: "m3" }),
  ].flatMap((over, c) => [put(c, 2, 2, { clipDepth: c * 10 + 5 }), over]);
  const area = put(3, 8, 4, { name: "area" });
  const movie = await playSwf(
    stage(
      [...below, ...above, area],
      `var all = [u0, u1, u2, u3, m0, m1.b, m2, m3];
      for (var i = 0; i < all.length; i++) all[i].onPress = function() { trace(this); };
      m3.hitArea = area;
      trace(m2.hitTest(130, 30, true));`,
    ),
  );
  try {
    // A script's own hitTest does not mind the layer.
    assert.deepEqual(take(movie), ["true"]);
    movie.player.tick();
    const press = (column: number, y: number) => {
      const at = { x: column * 50 + 30, y };
      movie.player.pointer?.handle("move", at);
      movie.player.pointer?.handle("down", { ...at, button: 0 });
      movie.player.pointer?.handle("up", { ...at, button: 0 });
      movie.player.tick();
      return take(movie).join();
    };
    assert.deepEqual(
      [0, 1, 2, 3].map((column) => [press(column, 10), press(column, 30)]),
      [
        ["_level0.m0", "_level0.u0"],
        ["_level0.m1.b", "_level0.u1"],
        ["_level0.m2", "_level0.u2"],
        ["_level0.m3", "_level0.u3"],
      ],
    );
  } finally {
    movie.player.destroy();
  }
});

test("_droptarget names a button's clip, nothing for a level's own art or behind a mask layer, as in Flash", async () => {
  const movie = await playSwf(
    stage(
      [
        put(0, 1, 1),
        put(1, 1, 3, { name: "b" }),
        put(2, 1, 5, { name: "holder" }),
        put(3, 1, 4, { name: "under" }),
        put(3, 2, 2, { clipDepth: 35 }),
        put(3, 4, 4, { name: "over" }),
        put(4, 1, 4, { name: "low" }),
        put(4, 2, 3, { name: "high" }),
      ],
      `createEmptyMovieClip("dragged", 200).startDrag(true);
      onMouseUp = function() { trace("[" + dragged._droptarget + "]"); };`,
    ),
  );
  try {
    movie.player.tick();
    const seen = [0, 1, 2, 3, 4].map((column) =>
      [10, 30].map((y) => {
        const at = { x: column * 50 + 30, y };
        movie.player.pointer?.handle("move", at);
        movie.player.pointer?.handle("down", { ...at, button: 0 });
        movie.player.pointer?.handle("up", { ...at, button: 0 });
        movie.player.tick();
        return take(movie).join();
      }),
    );
    assert.deepEqual(seen, [
      ["[]", "[]"],
      ["[]", "[]"],
      ["[/holder]", "[/holder]"],
      ["[/over]", "[/under]"],
      ["[]", "[]"],
    ]);
  } finally {
    movie.player.destroy();
  }
});

test("startDrag's bounds are whole pixels, 0 where it is given fewer, and none without a left", async () => {
  // What each call lets a clip keep of -10000 and of 10000, a frame after it, as Flash Player 32
  // traced it in SWFs 6 and 8.
  const method: [string, string][] = [
    ["", "-10000..10000 -10000..10000"],
    ["7", "0..7 0..0"],
    ["7, 9", "0..7 0..9"],
    ["7, 9, 400", "7..400 0..9"],
    ["7, 9, 400, 410", "7..400 9..410"],
    ["400, 410, 7, 9, 60", "7..400 9..410"],
    ["-7, -9, -4", "-7..-4 -9..0"],
    ["undefined, 9, 400, 410", "-10000..10000 -10000..10000"],
    ["7, undefined, 400, 410", "7..400 0..410"],
    ["null", "0..0 0..0"],
    ["true", "0..1 0..0"],
    ["'7', 'a', 1/0, 410", "0..7 0..410"],
    ["7.7, 9.77, 400.55, 410.99", "7..400 9..410"],
    ["-7.7, -9.77, -4.4, -3.3", "-7..-4 -9..-3"],
    ["7, 9, 107374183, 107374182", "-10000..7 9..10000"],
  ];
  const action: [string, string][] = [
    ["7, 9, 400, 410", "7..400 9..410"],
    ["undefined, 9, 400, 410", "0..400 9..410"],
    ["-7.7, -9.77, -4.4, NaN", "-7..-4 -9..0"],
  ];
  const calls = [
    ...method.map(([args]) => `m.startDrag(false${args && ", "}${args});`),
    ...action.map(([args]) => `__op("StartDrag", ${args}, true, false, "m");`),
  ];
  const source = `
    this.createEmptyMovieClip("m", 1);
    var calls = [${calls.map((call) => `function () { ${call} }`).join(", ")}];
    var step = 0;
    var low = "";
    function put(at) { m.stopDrag(); m._x = at; m._y = at; }
    this.onEnterFrame = function () {
      if (step % 2 == 1) { low = [m._x, m._y]; }
      if (step > 0 && step % 2 == 0) { trace(low[0] + ".." + m._x + " " + low[1] + ".." + m._y); }
      if (step == calls.length * 2) { this.onEnterFrame = null; return; }
      put(step % 2 == 0 ? -10000 : 10000);
      calls[Math.floor(step / 2)]();
      step++;
    };
    stop();
  `;
  for (const version of [6, 8]) {
    const movie = await play(source, {}, version);
    try {
      for (let i = 0; i <= calls.length * 2; i++) {
        movie.player.tick();
      }

      assert.deepEqual(
        take(movie),
        [...method, ...action].map(([, kept]) => kept),
      );
    } finally {
      movie.player.destroy();
    }
  }
});

test("a button disabled while pressed goes up with the next event, a clip stays, as in Flash", async () => {
  const movie = await play(
    `
    function said(b, name) { trace(b._name + " " + name); }
    for (var i in {button: 0, clip: 0}) {
      var b = _root[i];
      b.onRollOver = function() { said(this, "rollOver"); };
      b.onRollOut = function() { said(this, "rollOut"); };
      b.onPress = function() { said(this, "press"); this.enabled = false; };
      b.onRelease = function() { said(this, "release"); };
      b.onReleaseOutside = function() { said(this, "releaseOutside"); };
    }
    var listener = {onMouseWheel: function() { _root.button.enabled = true; _root.clip.enabled = true; }};
    Mouse.addListener(listener);
    stop();`,
    {},
    8,
    [
      w.shape({
        id: 1,
        bounds: [0, 400, 0, 400],
        fills: [0x33aa22],
        paths: [{ fill1: 1, commands: rectPath(0, 0, 20, 20) }],
      }),
      w.button2Records(2, [{ states: 15, character: 1 }]),
      w.sprite(3, 3, [
        w.frameLabel("_up"),
        w.place({ depth: 1, character: 1 }),
        w.doAction([0x07]),
        w.showFrame(),
        w.frameLabel("_over"),
        w.showFrame(),
        w.frameLabel("_down"),
        w.showFrame(),
      ]),
      w.place({ character: 2, depth: 2, name: "button" }),
      w.place({ character: 3, depth: 3, name: "clip", matrix: { tx: 800 } }),
    ],
  );
  const pointer = movie.player.pointer;
  assert.ok(pointer);
  const root = movie.player.stage.children[0] as MovieClip;
  const shown = (name: string) => {
    const d = root.children.find((c) => c.name === name);
    return d instanceof ButtonObject ? d.state : (d as MovieClip).currentFrame;
  };
  const send = (kind: "move" | "down" | "up", x: number) => {
    pointer.handle(kind, { x, y: 10, button: 0 });
    movie.player.tick();
  };
  try {
    movie.player.tick();
    for (const [name, x, down, after] of [
      ["button", 10, "down", "up"],
      ["clip", 50, 3, 3],
    ] as const) {
      for (const where of [x, 100]) {
        send("move", 100);
        take(movie);
        send("move", x);
        send("down", x);
        assert.deepEqual(take(movie), [`${name} rollOver`, `${name} press`]);
        assert.equal(shown(name), down);
        send("up", where);
        assert.equal(shown(name), after, `${name} let go of at ${where}`);
        assert.deepEqual(take(movie), []);

        // Enabled again under the pointer, it begins anew.
        send("move", x);
        pointer.wheel({ x, y: 10 }, 1);
        movie.player.tick();
        assert.deepEqual(take(movie), [`${name} rollOver`]);
      }
    }
  } finally {
    movie.player.destroy();
  }
});

test("a click on a field's link calls its function or opens its page, as in Flash", async () => {
  // Two fields of the same text, the second not selectable, and one in a clip in button mode; a
  // button under the first two.
  const opened: [string, string][] = [];
  const movie = await play(
    `
    function called(arg) { trace("called " + arguments.length + " " + arg + " " + this); }
    function field(clip, name, depth, y, selectable, html) {
      clip.createTextField(name, depth, 10, y, 150, 22);
      var t = clip[name]; t.html = true; t.selectable = selectable;
      t.htmlText = html;
      t.onSetFocus = function() { trace("focus " + this._name); };
      t.onKillFocus = function() { trace("blur " + this._name); };
    }
    function button(name, depth, y) {
      var c = _root.createEmptyMovieClip(name, depth);
      c._y = y;
      c.beginFill(0x336699); c.moveTo(0, 0); c.lineTo(180, 0); c.lineTo(180, 24); c.lineTo(0, 24); c.endFill();
      c.onPress = function() { trace("press " + this._name); };
      return c;
    }
    button("below", 1, 10);
    button("under", 2, 40);
    var CALL = "<a href='asfunction:called,one, two'>abcdefgh</a> plain";
    field(_root, "first", 11, 10, true, CALL);
    field(_root, "second", 12, 40, false, CALL);
    field(button("held", 3, 70), "inner", 1, 0, false, CALL);
    field(_root, "page", 13, 100, false, "<a href='page.html'>abcdefgh</a> plain");
    field(_root, "help", 14, 130, true, "<a href='page.html' target='help'>abcdefgh</a> plain");
    field(_root, "bare", 15, 160, true, "<a href='ASFunction:called'>abcdefgh</a> plain");
    field(_root, "gone", 16, 190, true, "<a href='asfunction:nothing,x'>abcdefgh</a> plain");
    var heard = {};
    heard.onMouseUp = function() { trace("up"); };
    Mouse.addListener(heard);
    stop();`,
    { navigate: (url, window) => opened.push([url, window]) },
  );
  const pointer = movie.player.pointer;
  assert.ok(pointer);
  /** A press at the first point, a drag through the others and the release at the last. */
  const drag = (...points: [number, number][]) => {
    const [first] = points;
    pointer.handle("move", { x: first[0], y: first[1] });
    pointer.handle("down", { x: first[0], y: first[1], button: 0 });
    for (const [x, y] of points.slice(1)) {
      pointer.handle("move", { x, y });
    }

    const [x, y] = points[points.length - 1];
    pointer.handle("up", { x, y, button: 0 });
    return take(movie);
  };
  try {
    take(movie);
    const called = "called 1 one, two _level0";
    // On the release, after the listeners' onMouseUp.
    assert.deepEqual(drag([20, 20]), ["focus first", "up", called]);
    assert.deepEqual(drag([20, 50]), ["blur first", "focus second", "up", called]);
    // Beside the link a field that is not selectable lets the button below it have the press.
    assert.deepEqual(drag([80, 50]), ["blur second", "press under", "up"]);
    assert.deepEqual(drag([80, 20]), ["focus first", "up"]);
    // A clip in button mode takes the press from its fields' links.
    assert.deepEqual(drag([20, 80]), ["blur first", "press held", "up"]);

    // Let go of within 5 pixels of the press, wherever the drag has been...
    assert.deepEqual(drag([20, 20], [24, 20]), ["focus first", "up", called]);
    assert.deepEqual(drag([20, 20], [34, 20]), ["up"]);
    assert.deepEqual(drag([20, 20], [80, 20]), ["up"]);
    assert.deepEqual(drag([20, 20], [300, 300], [20, 20]), ["up", called]);
    // ...but where the field is not selectable, which drops the focus and the click off the link.
    assert.deepEqual(drag([20, 50], [34, 50], [20, 50]), [
      "blur first",
      "focus second",
      "up",
      called,
    ]);
    assert.deepEqual(drag([20, 50], [80, 50], [20, 50]), ["blur second", "up"]);

    assert.deepEqual(drag([20, 170]), ["focus bare", "up", "called 0 undefined _level0"]);
    assert.deepEqual(drag([20, 200]), ["blur bare", "focus gone", "up"]);
    assert.deepEqual(opened, []);
    drag([20, 110]);
    drag([20, 140]);
    assert.deepEqual(opened, [
      ["page.html", "_blank"],
      ["page.html", "help"],
    ]);

    const cursor = (x: number, y: number) => {
      pointer.handle("move", { x, y });
      return pointer.cursor();
    };
    assert.deepEqual(
      [cursor(20, 110), cursor(80, 110), cursor(20, 140), cursor(80, 140)],
      ["pointer", "default", "pointer", "text"],
    );
  } finally {
    movie.player.destroy();
  }
});

test("a link in a button's text finds its function from the clip the button is in, as in Flash", async () => {
  const text = (id: number, call: string) =>
    w.editText(id, `<a href='asfunction:${call}'>abcdefgh</a>`, 2000, 440, 0, {
      html: true,
      readOnly: true,
    });
  const movie = await play(
    `
    function fn(arg) { trace("root " + arg + " " + this); }
    sp.fn = function(arg) { trace("sp " + arg + " " + this); };
    stop();`,
    {},
    8,
    [
      text(1, "fn,one"),
      text(2, "_parent.fn,two"),
      w.button2Records(3, [{ states: 15, character: 1 }]),
      w.button2Records(4, [{ states: 15, character: 2 }]),
      w.sprite(5, 1, [
        w.place({ depth: 1, character: 3, name: "own" }),
        w.place({ depth: 2, character: 4, name: "up", matrix: { tx: 0, ty: 600 } }),
        w.showFrame(),
      ]),
      w.place({ depth: 1, character: 5, name: "sp" }),
    ],
  );
  try {
    take(movie);
    for (const [y, line] of [
      [10, "sp one _level0.sp"],
      [40, "root two _level0"],
    ] as const) {
      const at = { x: 10, y };
      movie.player.pointer?.handle("move", at);
      movie.player.pointer?.handle("down", { ...at, button: 0 });
      movie.player.pointer?.handle("up", { ...at, button: 0 });
      assert.deepEqual(take(movie), [line]);

      const open = movie.player.contextMenu(at).find((item) => item.caption === "Open");
      open?.select();
      assert.deepEqual(take(movie), [line]);
    }
  } finally {
    movie.player.destroy();
  }
});

test("a link that opens no page has its own target, not a new window for it", async () => {
  const opened: [string, string][] = [];
  const commands: [string, string][] = [];
  const link = (y: number, attributes: string) =>
    `createTextField("t${y}", ${y}, 0, ${y}, 150, 22); t${y}.html = true;
     t${y}.htmlText = "<a ${attributes}>abcdefgh</a>";`;
  const movie = await play(
    `${link(10, "href='FSCommand:bare'")}
     ${link(40, "href='FSCommand:named,x' target='help'")}
     ${link(70, "href='page.html'")}
     stop();`,
    {
      navigate: (url, window) => opened.push([url, window]),
      fsCommand: (command, args) => commands.push([command, args]),
    },
  );
  try {
    for (const y of [20, 50, 80]) {
      movie.player.pointer?.handle("move", { x: 10, y });
      movie.player.pointer?.handle("down", { x: 10, y, button: 0 });
      movie.player.pointer?.handle("up", { x: 10, y, button: 0 });
    }

    assert.deepEqual(commands, [
      ["bare", ""],
      ["named,x", "help"],
    ]);
    assert.deepEqual(opened, [["page.html", "_blank"]]);
  } finally {
    movie.player.destroy();
  }
});
