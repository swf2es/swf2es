// An AVM1 movie's own pointer, played alone: presses dragged between
// buttons and clips that do and do not track as a menu's, as Flash Player
// 32's Windows debug projector traced dragsMovie under real presses.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { mouseMovie } from "../../../avm1-input.ts";
import { DRAG_STEPS, DRAGS_ALONE, dragsMovie } from "../../../avm1-picks.ts";

import { rectPath } from "../../../player/cases/common.ts";
import * as w from "../../../swf-writer.ts";
import { play, take } from "./network.ts";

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
