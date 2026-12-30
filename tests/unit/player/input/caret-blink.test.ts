// The caret's blinking as Flash Player 32 times it, whatever has the focus.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TextObject } from "../../../../packages/player/dist/display/display.js";
import { CaretBlink } from "../../../../packages/player/dist/input/caret-blink.js";
import { play } from "../avm1/network.ts";

/** The frames of `ms` each that `field`'s caret came or went with, over `frames` of them. */
function blinks(blink: CaretBlink, field: TextObject, ms: number, frames: number): number[] {
  const at: number[] = [];
  for (let i = 1; i <= frames; i++) {
    const was = field.caretShown;
    blink.frame(ms, field);
    if (field.caretShown !== was) {
      at.push(i);
    }
  }

  return at;
}

function focused(): TextObject {
  const field = new TextObject(null);
  field.type = "input";
  field.model.setText("abc");
  field.focused = true;
  return field;
}

test("a caret comes or goes with the first frame 400 ms or more after the last time", () => {
  assert.deepEqual(blinks(new CaretBlink(), focused(), 1000 / 24, 40), [10, 20, 30, 40]);
  assert.deepEqual(blinks(new CaretBlink(), focused(), 1000 / 60, 80), [24, 48, 72]);
  assert.deepEqual(blinks(new CaretBlink(), focused(), 100, 12), [4, 8, 12]);
  assert.deepEqual(blinks(new CaretBlink(), focused(), 1000, 3), [1, 2, 3]);
});

test("a caret that moves shows, the blinking going on as it was", () => {
  const blink = new CaretBlink();
  const field = focused();
  assert.deepEqual(blinks(blink, field, 1000 / 24, 15), [10]);
  assert.equal(field.caretShown, false);
  field.select(2, 2);
  assert.equal(field.caretShown, true);
  assert.deepEqual(blinks(blink, field, 1000 / 24, 15), [5, 15]);
  // One that has the focus taken and given again too.
  blink.frame(1000, field);
  field.focused = false;
  field.focused = true;
  assert.equal(field.caretShown, true);
  // A selection has none, nor has a field that takes no typing.
  field.select(0, 2);
  assert.deepEqual(blinks(blink, field, 1000, 3), []);
  field.select(1, 1);
  field.type = "dynamic";
  assert.deepEqual(blinks(blink, field, 1000, 3), []);
});

test("a host's time counts in place of the frames'", () => {
  const blink = new CaretBlink();
  const field = focused();
  // Frames of a 24th of a second that take a host 100 ms each.
  const at: number[] = [];
  for (let i = 1; i <= 8; i++) {
    const was = field.caretShown;
    blink.passed(100);
    blink.frame(1000 / 24, field);
    if (field.caretShown !== was) {
      at.push(i);
    }
  }

  assert.deepEqual(at, [4, 8]);
});

test("an AVM1 movie's field blinks as it plays", async () => {
  const p = await play(
    `createTextField("name", 1, 10, 10, 180, 25); name.type = "input"; Selection.setFocus(name); stop();`,
  );
  const field = p.avm1.focused;
  assert.ok(field instanceof TextObject);
  const changed: number[] = [];
  for (let i = 1; i <= 60; i++) {
    const was = field.caretShown;
    p.player.tick();
    if (field.caretShown !== was) {
      changed.push(i);
    }
  }

  assert.ok(changed.length >= 5, `blinks at ${changed}`);
  assert.deepEqual([...new Set(changed.slice(1).map((at, i) => at - changed[i]))], [10]);
});
