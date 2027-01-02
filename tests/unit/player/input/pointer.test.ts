import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { readMorphShape, readSwf } from "@swf2es/format";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  BitmapObject,
  ButtonObject,
  CONTENT,
  Container,
  ShapeObject,
  TextObject,
  TRANSFORM,
} from "../../../../packages/player/dist/display/display.js";
import { dropTargetOf } from "../../../../packages/player/dist/input/drag.js";
import {
  pickChecks,
  pointerTarget,
  setHitArea,
} from "../../../../packages/player/dist/input/hit-test.js";
import { PointerInput } from "../../../../packages/player/dist/input/pointer.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Clipboard } from "../../../../packages/player/dist/scripting/clipboard.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compileScripts } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";
import { equal } from "../../same.ts";

test("the topmost artwork targets its interactive parent, with mouseChildren and visibility respected", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const root = new Container();
  root.object = { $display: root } as never;
  root.loaderInfo = {} as never;
  stage.addChildAt(root, 0);
  const back = new Container();
  const front = new Container();
  back.object = {} as never;
  front.object = {} as never;
  for (const d of [back, front]) {
    d.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
    root.addChildAt(d, root.children.length);
  }

  equal(pointerTarget(stage, 10, 10, 100, 100), front);
  front.visible = false;
  equal(pointerTarget(stage, 10, 10, 100, 100), back);
  back.visible = false;
  equal(pointerTarget(stage, 10, 10, 100, 100), stage);
  back.visible = true;
  front.visible = true;
  assert.ok(root.object);
  root.object.$mouseChildren = false;
  equal(pointerTarget(stage, 50, 50, 100, 100), stage);
  // A sprite takes its children's hits itself; the main root is never the
  // target, as Flash Player 32 has it, and the stage takes them.
  equal(pointerTarget(stage, 10, 10, 100, 100), stage);
  const info = root.loaderInfo;
  root.loaderInfo = null;
  equal(pointerTarget(stage, 10, 10, 100, 100), root);
  root.loaderInfo = info;
  equal(pointerTarget(stage, -1, 10, 100, 100), null);

  const field = new TextObject(null);
  field.object = { $display: field } as never;
  field.matrix.tx = 40;
  root.addChildAt(field, root.children.length);
  root.object.$mouseChildren = true;
  equal(pointerTarget(stage, 50, 10, 100, 100), field);
});

test("a disabled overlay lets pointer input reach an interactive object below it", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const button = new Container();
  button.object = { $display: button } as never;
  button.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
  stage.addChildAt(button, 0);

  const overlay = new Container();
  overlay.object = {
    $display: overlay,
    $mouseEnabled: false,
    $mouseChildren: false,
  } as never;
  overlay.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
  stage.addChildAt(overlay, 1);

  equal(pointerTarget(stage, 10, 10, 100, 100), button);

  // A visible shape without an interactive object still blocks what is underneath.
  overlay.object.$mouseEnabled = true;
  equal(pointerTarget(stage, 10, 10, 100, 100), overlay);
});

test("a disabled field over a button lets the button take the hit, and its parent takes it where nothing does", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  // A sprite on the stage, not the main root, which would leave the hits it takes to the stage.
  const panel = new Container();
  panel.object = { $display: panel } as never;
  stage.addChildAt(panel, 0);
  const button = new Container();
  button.object = { $display: button } as never;
  button.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
  panel.addChildAt(button, 0);
  // A label wider than the button, above it, which takes no pointer itself.
  const label = new TextObject(null);
  label.object = { $display: label, $mouseEnabled: false } as never;
  panel.addChildAt(label, 1);

  equal(pointerTarget(stage, 10, 10, 100, 100), button);
  equal(pointerTarget(stage, 50, 10, 100, 100), panel);
  panel.object.$mouseEnabled = false;
  equal(pointerTarget(stage, 50, 10, 100, 100), stage);

  // Artwork above an interactive sibling does not hide it: interactive children are tried first.
  panel.object.$mouseEnabled = true;
  panel.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 2);
  equal(pointerTarget(stage, 10, 10, 100, 100), button);
});

test("a posted move waits for a flush or the next other input, and only the last counts", () => {
  const stage = new Container();
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    clipboard: new Clipboard(null),
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);
  input.post({ x: 1, y: 1 });
  input.post({ x: 2, y: 2 });
  equal(input.handled, 0);
  input.flush();
  equal(input.handled, 1);
  equal(scripting.mouseStageX, 2);
  input.flush();
  equal(input.handled, 1);

  input.post({ x: 3, y: 3 });
  input.handle("down", { x: 4, y: 4 });
  equal(input.handled, 3);
  input.post({ x: 5, y: 5 });
  input.handle("move", { x: 6, y: 6 });
  input.flush();
  equal(input.handled, 4);
  equal(scripting.mouseStageX, 6);
});

test("sprite dragging follows the pointer in parent coordinates, clamps, and stops globally", () => {
  const stage = new Container();
  const parent = new Container();
  parent.setMatrix({ a: 2, b: 0, c: 0, d: 2, tx: 0, ty: 0 });
  stage.addChildAt(parent, 0);
  const first = new Container();
  first.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 5, ty: 6 });
  parent.addChildAt(first, 0);
  const second = new Container();
  parent.addChildAt(second, 1);
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    mouseStageX: 10,
    mouseStageY: 20,
    clipboard: new Clipboard(null),
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);

  input.startDrag(first, false, { xMin: 0, yMin: 0, xMax: 12, yMax: 14 });
  input.handle("move", { x: 30, y: 40 });
  assert.deepEqual([first.matrix.tx, first.matrix.ty], [12, 14]);

  input.startDrag(second, true, null);
  assert.deepEqual([second.matrix.tx, second.matrix.ty], [15, 20]);
  input.handle("move", { x: 40, y: 50 });
  assert.deepEqual([first.matrix.tx, first.matrix.ty], [12, 14]);
  assert.deepEqual([second.matrix.tx, second.matrix.ty], [20, 25]);

  input.stopDrag();
  input.handle("move", { x: 50, y: 60 });
  assert.deepEqual([second.matrix.tx, second.matrix.ty], [20, 25]);
});

test("a touch drag begun with its point up waits for it, and the mouse neither moves nor stops it", () => {
  const stage = new Container();
  const sprite = new Container();
  sprite.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 5, ty: 6 });
  stage.addChildAt(sprite, 0);
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    mouseStageX: 0,
    mouseStageY: 0,
    clipboard: new Clipboard(null),
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);

  input.startTouchDrag(sprite, 7, false, null, null);
  assert.deepEqual([sprite.matrix.tx, sprite.matrix.ty], [5, 6]);
  input.dragTouch(8, 50, 50);
  input.dragTouch(7, 30, 30);
  assert.deepEqual([sprite.matrix.tx, sprite.matrix.ty], [5, 6]);
  input.dragTouch(7, 40, 35);
  assert.deepEqual([sprite.matrix.tx, sprite.matrix.ty], [15, 11]);

  input.handle("move", { x: 60, y: 60 });
  input.stopDrag();
  input.stopTouchDrag(8, null);
  input.dragTouch(7, 41, 35);
  assert.deepEqual([sprite.matrix.tx, sprite.matrix.ty], [16, 11]);

  input.stopTouchDrag(7, { x: 45, y: 35 });
  input.dragTouch(7, 50, 50);
  assert.deepEqual([sprite.matrix.tx, sprite.matrix.ty], [20, 11]);
});

/** A white square of `size` at (x, y), which takes no pointer itself. */
function square(x: number, y: number, size = 20): BitmapObject {
  const b = new BitmapObject(new BitmapStore(size, size, true, 0xffffffff));
  b.object = { $display: b } as never;
  b.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: x, ty: y });
  return b;
}

/** A stage with a root under it, as a SWF's, and a sprite on the root drawing a square at (0, 0). */
function stageWithSprite(): { stage: Container; root: Container; sprite: Container } {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  const root = new Container();
  root.object = { $display: root } as never;
  root.loaderInfo = {} as never;
  stage.addChildAt(root, 0);
  const sprite = new Container();
  sprite.object = { $display: sprite } as never;
  sprite.addChildAt(square(0, 0), 0);
  root.addChildAt(sprite, 0);
  return { stage, root, sprite };
}

test("a sprite with a hitArea is hit where the area draws, visible or not, and only there", () => {
  const { stage, root, sprite } = stageWithSprite();
  const area = new Container();
  area.object = { $display: area } as never;
  area.addChildAt(square(50, 50), 0);
  area.visible = false;
  root.addChildAt(area, 1);
  equal(pointerTarget(stage, 10, 10, 100, 100), sprite);

  setHitArea(sprite, area);
  equal(pointerTarget(stage, 10, 10, 100, 100), stage);
  equal(pointerTarget(stage, 60, 60, 100, 100), sprite);

  // Shown and enabled, the area on top takes the pointer itself, as Flash's documentation warns.
  area.visible = true;
  equal(pointerTarget(stage, 60, 60, 100, 100), area);
  assert.ok(area.object);
  area.object.$mouseEnabled = false;
  equal(pointerTarget(stage, 60, 60, 100, 100), sprite);

  // Its interactive children still pick for themselves, but not with mouseChildren false.
  const child = new Container();
  child.object = { $display: child } as never;
  child.addChildAt(square(0, 80), 0);
  sprite.addChildAt(child, 1);
  equal(pointerTarget(stage, 10, 90, 100, 100), child);
  assert.ok(sprite.object);
  sprite.object.$mouseChildren = false;
  equal(pointerTarget(stage, 10, 90, 100, 100), stage);
  equal(pointerTarget(stage, 60, 60, 100, 100), sprite);
  sprite.object.$mouseChildren = true;

  // An area inside the sprite moves with it; one off the display list hits nothing.
  root.removeChild(area);
  sprite.addChildAt(area, 0);
  sprite.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 10, ty: 0 });
  equal(pointerTarget(stage, 65, 60, 100, 100), sprite);
  sprite.removeChild(area);
  equal(pointerTarget(stage, 65, 60, 100, 100), stage);

  // Without it, the sprite is hit by its own drawing again.
  sprite.addChildAt(area, 0);
  setHitArea(sprite, null);
  equal(pointerTarget(stage, 15, 10, 100, 100), sprite);
  equal(pointerTarget(stage, 75, 90, 100, 100), stage);
});

test("what is hidden in a hitArea or a button's hit test state takes the pointer, in a sprite not", () => {
  // As Flash Player 32's mouse had them, a target each.
  const { stage, root, sprite } = stageWithSprite();
  const holder = (hidden: BitmapObject) => {
    const outer = new Container();
    const inner = new Container();
    inner.addChildAt(hidden, 0);
    hidden.visible = false;
    outer.addChildAt(inner, 0);
    return outer;
  };
  const area = holder(square(50, 50));
  area.object = { $display: area, $mouseEnabled: false } as never;
  root.addChildAt(area, 1);
  equal(pointerTarget(stage, 60, 60, 100, 100), stage);
  setHitArea(sprite, area);
  equal(pointerTarget(stage, 60, 60, 100, 100), sprite);

  const button = new ButtonObject();
  button.object = { $display: button } as never;
  button.hitTestState = holder(square(0, 80));
  root.addChildAt(button, 2);
  equal(pointerTarget(stage, 10, 90, 100, 100), button);
  assert.ok(button.hitTestState);
  button.hitTestState.visible = false;
  equal(pointerTarget(stage, 10, 90, 100, 100), button);
});

test("a stage resized from under a still pointer is picked again at the frame's end", () => {
  const { stage, root, sprite } = stageWithSprite();
  const area = new Container();
  area.object = { $display: area, $mouseEnabled: false } as never;
  area.addChildAt(square(50, 50), 0);
  root.addChildAt(area, 1);
  assert.ok(sprite.object);
  sprite.object.$buttonMode = true;
  setHitArea(sprite, area);
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    mouseCursor: "auto",
    rt: { classNamed: () => ({}), construct: () => ({ $stopped: 0 }), call: () => {} },
    clipboard: new Clipboard(null),
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);
  // The checked build's full pick beside each one left out, which must agree.
  const checks = pickChecks.on;
  pickChecks.on = true;
  try {
    input.handle("move", { x: 60, y: 60 });
    equal(input.cursor(), "pointer");
    input.frameEnded();
    equal(input.cursor(), "pointer");
    // Nothing on the list changed, but the pointer is off the stage now.
    (scripting as unknown as { stageWidth: number }).stageWidth = 40;
    input.frameEnded();
    equal(input.cursor(), "default");
  } finally {
    pickChecks.on = checks;
  }
});

test("a sprite in buttonMode with a hitArea shows its hand over the area", () => {
  const { stage, root, sprite } = stageWithSprite();
  const area = new Container();
  area.object = { $display: area, $mouseEnabled: false } as never;
  area.addChildAt(square(50, 50), 0);
  root.addChildAt(area, 1);
  assert.ok(sprite.object);
  sprite.object.$buttonMode = true;
  setHitArea(sprite, area);
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    mouseCursor: "auto",
    rt: { classNamed: () => ({}), construct: () => ({ $stopped: 0 }), call: () => {} },
    clipboard: new Clipboard(null),
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);
  input.handle("move", { x: 10, y: 10 });
  equal(input.cursor(), "default");
  input.handle("move", { x: 60, y: 60 });
  equal(input.cursor(), "pointer");
});

test("dropTarget is the topmost object drawn under the pointer as a drag moves and ends, outside the dragged sprite", () => {
  const { stage, root, sprite } = stageWithSprite();
  const target = new Container();
  target.object = { $display: target } as never;
  const shape = square(40, 0);
  target.addChildAt(shape, 0);
  root.addChildAt(target, 0);
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    mouseStageX: 10,
    mouseStageY: 10,
    rt: { classNamed: () => ({}), construct: () => ({ $stopped: 0 }), call: () => {} },
    clipboard: new Clipboard(null),
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);

  equal(dropTargetOf(sprite), null);
  input.startDrag(sprite, false, null);
  equal(dropTargetOf(sprite), null);
  input.handle("move", { x: 50, y: 10 });
  equal(dropTargetOf(sprite), shape);
  input.handle("move", { x: 90, y: 90 });
  input.stopDrag();
  equal(dropTargetOf(sprite), null);

  input.startDrag(sprite, false, null);
  input.handle("move", { x: 45, y: 5 });
  input.stopDrag();
  equal(dropTargetOf(sprite), shape);
  input.handle("move", { x: 90, y: 90 });
  equal(dropTargetOf(sprite), shape);
});

test("the cursor is a hand under a sprite in buttonMode, as useHandCursor says, and an I-beam over selectable text", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const sprite = new Container();
  sprite.object = { $display: sprite, $buttonMode: true } as never;
  const art = new Container();
  art.object = { $display: art } as never;
  art.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
  sprite.addChildAt(art, 0);
  stage.addChildAt(sprite, 0);
  const field = new TextObject(null);
  field.object = { $display: field } as never;
  field.matrix.tx = 40;
  stage.addChildAt(field, 1);
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    rt: { classNamed: () => ({}), construct: () => ({ $stopped: 0 }), call: () => {} },
    clipboard: new Clipboard(null),
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);
  const shown: string[] = [];
  input.onCursor = (cursor) => shown.push(cursor);

  input.handle("move", { x: 10, y: 10 });
  input.handle("move", { x: 50, y: 10 });
  field.selectable = false;
  input.handle("move", { x: 51, y: 10 });
  assert.ok(sprite.object);
  sprite.object.$useHandCursor = false;
  input.handle("move", { x: 10, y: 10 });
  assert.deepEqual(shown, ["pointer", "text", "default"]);

  // The nearest sprite in buttonMode decides, and a disabled one shows none.
  sprite.object.$useHandCursor = true;
  art.object = { $display: art, $buttonMode: true, $useHandCursor: false } as never;
  input.handle("move", { x: 11, y: 10 });
  equal(input.cursor(), "default");
  art.object = { $display: art } as never;
  sprite.object.$enabled = false;
  input.handle("move", { x: 12, y: 10 });
  equal(input.cursor(), "default");
  sprite.object.$enabled = true;
  input.handle("move", { x: 13, y: 10 });
  equal(input.cursor(), "pointer");

  // A button: a hand where it uses one, enabled or not.
  const button = new ButtonObject();
  button.object = { $display: button } as never;
  const area = new Container();
  area.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
  button.hitTestState = area;
  button.matrix.ty = 50;
  stage.addChildAt(button, 2);
  button.enabled = false;
  input.handle("move", { x: 10, y: 60 });
  equal(input.cursor(), "pointer");
  button.useHandCursor = false;
  input.handle("move", { x: 11, y: 60 });
  equal(input.cursor(), "default");
});

test("Mouse.hide and show change the host cursor without changing pointer targets", async () => {
  const { mouseNatives } = await import(
    "../../../../packages/player/dist/playerglobal/flash/ui/Mouse.js"
  );
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const button = new ButtonObject();
  button.object = { $display: button } as never;
  const area = new Container();
  area.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
  button.hitTestState = area;
  stage.addChildAt(button, 0);
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    mouseVisible: true,
    rt: { classNamed: () => ({}), construct: () => ({ $stopped: 0 }), call: () => {} },
    clipboard: new Clipboard(null),
    showState: () => {},
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);
  scripting.pointer = input;
  const shown: string[] = [];
  input.onCursor = (cursor) => shown.push(cursor);
  const natives = mouseNatives(scripting);
  const hide = natives["flash.ui::Mouse.hide"](scripting.rt) as () => void;
  const show = natives["flash.ui::Mouse.show"](scripting.rt) as () => void;

  input.handle("move", { x: 10, y: 10 });
  hide();
  input.handle("move", { x: 11, y: 10 });
  show();
  equal(pointerTarget(stage, 11, 10, 100, 100), button);
  assert.deepEqual(shown, ["pointer", "none", "pointer"]);
});

test("a pointer event asks for a redraw only where a SimpleButton shows another state", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const plain = new Container();
  plain.object = { $display: plain } as never;
  plain.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
  stage.addChildAt(plain, 0);
  const sprite = new Container();
  sprite.object = { $display: sprite, $buttonMode: true } as never;
  sprite.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
  sprite.matrix.tx = 40;
  stage.addChildAt(sprite, 1);
  const button = new ButtonObject();
  button.object = { $display: button } as never;
  button.hitTestState = new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff));
  button.matrix.tx = 80;
  stage.addChildAt(button, 2);
  const scripting = {
    showState: () => {},
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    rt: { classNamed: () => ({}), construct: () => ({ $stopped: 0 }), call: () => {} },
    clipboard: new Clipboard(null),
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);

  // Moves over artwork, on and off a sprite, in buttonMode too, and presses show at the next
  // frame (Flash Player 32), so that nothing a listener has half done is seen.
  for (const x of [5, 10, 30, 10, 45, 50, 70]) {
    input.handle("move", { x, y: 5 });
  }

  for (const x of [5, 45, 70]) {
    input.handle("down", { x, y: 5 });
    input.handle("up", { x, y: 5 });
  }

  equal(input.redraws, 0);
  // Over, down, over, up.
  input.handle("move", { x: 85, y: 5 });
  equal(input.redraws, 1);
  input.handle("move", { x: 90, y: 5 });
  equal(input.redraws, 1);
  const over = input.redraws;
  input.handle("down", { x: 90, y: 5 });
  assert.ok(input.redraws > over);
  const down = input.redraws;
  input.handle("up", { x: 90, y: 5 });
  equal(input.redraws, down + 1);
  input.handle("leave", { x: 90, y: 5 });
  equal(input.redraws, down + 2);
});

test("a pointer down dispatches capture, target and bubble with target-local coordinates", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  const root = new Container();
  root.object = { $display: root } as never;
  root.loaderInfo = {} as never;
  stage.addChildAt(root, 0);
  const child = new Container();
  child.object = { $display: child } as never;
  child.matrix.tx = 10;
  child.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
  root.addChildAt(child, 0);
  const heard: string[] = [];
  const listen = (d: Container, capture: boolean, label: string) => {
    const object = d.object;
    assert.ok(object);
    object.$listeners ??= new Map();
    const list = object.$listeners.get("mouseDown") ?? [];
    list.push({
      fn: {
        $f: (_this: unknown, event: { $mouseX: number; $target: unknown }) => {
          equal(event.$mouseX, 5);
          equal(event.$target, child.object);
          heard.push(label);
        },
      },
      capture,
      priority: 0,
    });
    object.$listeners.set("mouseDown", list);
  };
  listen(root, true, "capture");
  listen(child, false, "target");
  listen(root, false, "bubble");
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    mouseStageX: 0,
    mouseStageY: 0,
    rt: {
      classNamed: () => ({}),
      construct: (
        _cls: unknown,
        type: string,
        bubbles: boolean,
        _cancelable: boolean,
        x: number,
        y: number,
      ) => ({
        $type: type,
        $bubbles: bubbles,
        $mouseX: x,
        $mouseY: y,
        $stopped: 0,
      }),
      call: (fn: { $f: (self: unknown, event: unknown) => void }, self: unknown, event: unknown) =>
        fn.$f(self, event),
    },
    clipboard: new Clipboard(null),
  } as unknown as Scripting;

  const input = new PointerInput(stage, scripting);
  input.handle("down", { x: 15, y: 5, button: 0, buttons: 1 });
  assert.deepEqual(heard, ["capture", "target", "bubble"]);
  equal(scripting.mouseStageX, 15);

  assert.ok(child.object);
  child.object.$listeners.set("click", [
    { fn: { $f: () => heard.push("click") }, capture: false, priority: 0 },
  ]);
  // A leave while the button is down is held back, as Flash keeps the mouse
  // until the release; the release outside is no click, and the leave after it counts.
  input.handle("leave", { x: 120, y: 5, button: 0, buttons: 1 });
  equal(input.handled, 1);
  input.handle("up", { x: 120, y: 5, button: 0, buttons: 0 });
  input.handle("leave", { x: 120, y: 5, button: 0, buttons: 0 });
  assert.deepEqual(heard, ["capture", "target", "bubble"]);
  // Each event counts as a change a host draws for.
  equal(input.handled, 3);
});

test("roll events reach only the objects entered or left when the pointer changes branches", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  const root = new Container();
  root.object = { $display: root } as never;
  root.loaderInfo = {} as never;
  stage.addChildAt(root, 0);
  const left = new Container();
  const right = new Container();
  for (const child of [left, right]) {
    child.object = { $display: child } as never;
    child.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
    root.addChildAt(child, root.children.length);
  }

  right.matrix.tx = 40;
  const heard: string[] = [];
  const listen = (d: Container, label: string) => {
    const object = d.object;
    assert.ok(object);
    object.$listeners = new Map(
      ["rollOver", "rollOut"].map((type) => [
        type,
        [
          {
            fn: {
              $f: (_self: unknown, event: { $bubbles: boolean; $related: unknown }) => {
                equal(event.$bubbles, false);
                const related =
                  event.$related === left.object
                    ? "left"
                    : event.$related === right.object
                      ? "right"
                      : "none";
                heard.push(`${label}:${type}:${related}`);
              },
            },
            capture: false,
            priority: 0,
          },
        ],
      ]),
    );
  };
  listen(root, "root");
  listen(left, "left");
  listen(right, "right");
  const scripting = {
    fullScreen: { mouseLock: false },
    stageWidth: 100,
    stageHeight: 100,
    rt: {
      classNamed: () => ({}),
      construct: (
        _cls: unknown,
        type: string,
        bubbles: boolean,
        _cancelable: boolean,
        _x: number,
        _y: number,
        related: unknown,
      ) => ({ $type: type, $bubbles: bubbles, $related: related, $stopped: 0 }),
      call: (fn: { $f: (self: unknown, event: unknown) => void }, self: unknown, event: unknown) =>
        fn.$f(self, event),
    },
    clipboard: new Clipboard(null),
  } as unknown as Scripting;
  const input = new PointerInput(stage, scripting);

  equal(pointerTarget(stage, 10, 10, 100, 100), left);
  input.handle("move", { x: 10, y: 10 });
  assert.deepEqual(heard.splice(0), ["left:rollOver:none", "root:rollOver:none"]);
  input.handle("move", { x: 45, y: 10 });
  assert.deepEqual(heard.splice(0), ["left:rollOut:right", "right:rollOver:left"]);
  input.handle("leave", { x: 120, y: 10 });
  assert.deepEqual(heard, ["right:rollOut:none", "root:rollOut:none"]);
});

test("a list under a timeline's mask layer takes no click where the mask hides it", () => {
  // Flash picks through mask layers as it draws them (the corpus's
  // `mouse_pick_masking`): a scrolled list's rows below the mask are hidden
  // and take no clicks, so what is under the pointer there is the stage.
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const list = new Container();
  list.object = { $display: list } as never;
  stage.addChildAt(list, 0);
  const mask = new BitmapObject(new BitmapStore(100, 50, true, 0xffffffff));
  mask.clipDepth = 5;
  list.placeAtDepth(mask, 1);
  const row = new Container();
  row.object = { $display: row } as never;
  row.addChildAt(new BitmapObject(new BitmapStore(100, 100, true, 0xffffffff)), 0);
  list.placeAtDepth(row, 2);

  equal(pointerTarget(stage, 10, 10, 200, 200), row);
  equal(pointerTarget(stage, 10, 70, 200, 200), stage);

  // One placed past the mask's depth is not under it.
  const below = new Container();
  below.object = { $display: below } as never;
  below.addChildAt(new BitmapObject(new BitmapStore(100, 100, true, 0xffffffff)), 0);
  list.placeAtDepth(below, 6);
  equal(pointerTarget(stage, 10, 70, 200, 200), below);
});

// Its own: node runs test files at once, and a compile writes its job list into `out`.
const out = fileURLToPath(new URL("../../out/player-pointer/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

// Boxes "a" holding "a1", "b" beside them and a SimpleButton "btn": the
// stage traces the mouse events it hears, and each object its roll events.
const ORDER_SOURCE = readFileSync(new URL("./MouseOrder.as", import.meta.url), "utf8");

test("the pointer's events come in Flash Player 32's order, to its targets", { skip }, async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const abc = compileScripts([{ name: "MouseOrder", source: ORDER_SOURCE }], out).get(
    "MouseOrder",
  ) as Uint8Array;
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "MouseOrder", 300, 200), scripting);
  await player.start();
  const pointer = player.pointer;
  assert.ok(pointer);
  let buttons = 0;
  const input = (
    type: "move" | "down" | "up" | "leave",
    x: number,
    y: number,
    button = 0,
  ): string[] => {
    buttons = type === "down" ? buttons | (1 << button) : type === "up" ? 0 : buttons;
    pointer.handle(type, { x, y, button, buttons });
    return lines.splice(0);
  };

  // Each of these is what Flash Player 32 traced for the same input (in
  // Electron's PepperFlash, driven over the DevTools protocol): a move sends
  // mouseMove first, then the hover's out, roll outs, roll overs and over.
  // The empty stage takes the move but no hover, so it has no over or out.
  assert.deepEqual(input("move", 150, 150), ["mouseMove stage null false 150,150 @150,150"]);
  assert.deepEqual(input("move", 10, 10), [
    "mouseMove a null false 10,10 @10,10",
    "rollOver a null false 10,10 @10,10",
    "rollOver root null false 10,10 @10,10",
    "mouseOver a null false 10,10 @10,10",
  ]);
  // Into a child, and out of it to a sibling of its parent.
  assert.deepEqual(input("move", 30, 30), [
    "mouseMove a1 null false 10,10 @30,30",
    "mouseOut a a1 false 30,30 @30,30",
    "rollOver a1 a false 10,10 @30,30",
    "mouseOver a1 a false 10,10 @30,30",
  ]);
  assert.deepEqual(input("move", 110, 10), [
    "mouseMove b null false 10,10 @110,10",
    "mouseOut a1 b false 90,-10 @110,10",
    "rollOut a1 b false 90,-10 @110,10",
    "rollOut a b false 110,10 @110,10",
    "rollOver b a1 false 10,10 @110,10",
    "mouseOver b a1 false 10,10 @110,10",
  ]);
  // Out to the stage, then onto a SimpleButton.
  assert.deepEqual(input("move", 150, 150), [
    "mouseMove stage null false 150,150 @150,150",
    "mouseOut b null false 50,150 @150,150",
    "rollOut b null false 50,150 @150,150",
    "rollOut root null false 150,150 @150,150",
  ]);
  assert.deepEqual(input("move", 210, 10), [
    "mouseMove btn null false 10,10 @210,10",
    "rollOver btn null false 10,10 @210,10",
    "rollOver root null false 210,10 @210,10",
    "mouseOver btn null false 10,10 @210,10",
  ]);
  // A move to where the mouse already is sends nothing.
  assert.deepEqual(input("move", 210, 10), []);

  // A press at a new point is a move there, with the button still up, then
  // the press; its release where it was is the release's own events.
  assert.deepEqual(input("down", 110, 10), [
    "mouseMove b null false 10,10 @110,10",
    "mouseOut btn b false -90,10 @110,10",
    "rollOut btn b false -90,10 @110,10",
    "rollOver b btn false 10,10 @110,10",
    "mouseOver b btn false 10,10 @110,10",
    "mouseDown b null true 10,10 @110,10",
  ]);
  assert.deepEqual(input("up", 110, 10), [
    "mouseUp b null false 10,10 @110,10",
    "click b null false 10,10 @110,10",
  ]);

  // A release at a new point is a move there with the button down, then the release.
  input("move", 10, 10);
  input("down", 10, 10);
  assert.deepEqual(input("up", 110, 10), [
    "mouseMove b null true 10,10 @110,10",
    "mouseOut a b true 110,10 @110,10",
    "rollOut a b true 110,10 @110,10",
    "rollOver b a true 10,10 @110,10",
    "mouseOver b a true 10,10 @110,10",
    "mouseUp b null false 10,10 @110,10",
  ]);

  // Dragged off the player, the mouse stays the player's: no leave, and
  // the moves outside go to the stage, as does the release, a host's leave
  // after it the mouse's leave then.
  input("move", 30, 30);
  input("down", 30, 30);
  assert.deepEqual(input("leave", 400, 100), []);
  assert.deepEqual(input("move", 400, 100), [
    "mouseMove stage null true 400,100 @400,100",
    "mouseOut a1 null true 380,80 @400,100",
    "rollOut a1 null true 380,80 @400,100",
    "rollOut a null true 400,100 @400,100",
    "rollOut root null true 400,100 @400,100",
  ]);
  assert.deepEqual(input("up", 400, 100), ["mouseUp stage null false 400,100 @400,100"]);
  assert.deepEqual(input("leave", 400, 100), ["mouseLeave stage @400,100"]);

  // Left with the button up: out of what it was over, at the stage point
  // (-1, -1), though the mouse stays where it was, then the stage's leave.
  input("move", 30, 30);
  assert.deepEqual(input("leave", 400, 100), [
    "mouseOut a1 null false -21,-21 @30,30",
    "rollOut a1 null false -21,-21 @30,30",
    "rollOut a null false -1,-1 @30,30",
    "rollOut root null false -1,-1 @30,30",
    "mouseLeave stage @30,30",
  ]);
  // Back where it left, the mouse has not moved: nothing, until it does.
  assert.deepEqual(input("move", 30, 30), []);
  assert.deepEqual(input("move", 31, 31), [
    "mouseMove a1 null false 11,11 @31,31",
    "rollOver a1 null false 11,11 @31,31",
    "rollOver a null false 31,31 @31,31",
    "rollOver root null false 31,31 @31,31",
    "mouseOver a1 null false 11,11 @31,31",
  ]);

  // A leave told twice, as a right button's release outside follows its leave, is one.
  assert.deepEqual(input("down", 31, 31, 2), []);
  assert.deepEqual(input("leave", 400, 100), [
    "mouseOut a1 null false -21,-21 @31,31",
    "rollOut a1 null false -21,-21 @31,31",
    "rollOut a null false -1,-1 @31,31",
    "rollOut root null false -1,-1 @31,31",
    "mouseLeave stage @31,31",
  ]);
  assert.deepEqual(input("up", 400, 100, 2), []);
  assert.deepEqual(input("leave", 400, 100), []);

  // The left button let go while the right stays down, which Chrome tells as
  // a move, is the release: the leave after it is not held back.
  input("move", 110, 10);
  input("down", 110, 10);
  input("down", 110, 10, 2);
  buttons = 2;
  assert.deepEqual(input("move", 110, 10), [
    "mouseUp b null false 10,10 @110,10",
    "click b null false 10,10 @110,10",
  ]);
  assert.deepEqual(input("leave", 400, 100), [
    "mouseOut b null false -101,-1 @110,10",
    "rollOut b null false -101,-1 @110,10",
    "rollOut root null false -1,-1 @110,10",
    "mouseLeave stage @110,10",
  ]);

  // A release lost outside the browser shows on the next move as one, there,
  // and the leave after it.
  buttons = 0;
  input("move", 110, 10);
  input("down", 110, 10);
  input("move", 400, 100);
  buttons = 0;
  assert.deepEqual(input("move", 500, 100), [
    "mouseMove stage null true 500,100 @500,100",
    "mouseUp stage null false 500,100 @500,100",
    "mouseLeave stage @500,100",
  ]);
});

const GAPS_SOURCE = readFileSync(new URL("./MouseGaps.as", import.meta.url), "utf8");

/**
 * MouseGaps playing, and the input a test gives it: each call returns the
 * lines traced since the last. Moves, presses and releases are 300 ms apart
 * unless a call says otherwise, too far apart for a double click.
 */
async function gaps(label = false, options: ConstructorParameters<typeof Scripting>[1] = {}) {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const abc = compileScripts([{ name: "MouseGaps", source: GAPS_SOURCE }], out).get(
    "MouseGaps",
  ) as Uint8Array;
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    ...options,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const movie = label
    ? w.swf({
        width: 400,
        height: 300,
        frameCount: 1,
        tags: [
          w.fileAttributes(true),
          w.editText(1, "", 2000, 400, 0, { wasStatic: true, readOnly: true }),
          w.doAbc(abc, "MouseGaps"),
          w.symbolClass([[0, "MouseGaps"]]),
          w.place({ character: 1, depth: 1, name: "label", matrix: { tx: 0, ty: 4000 } }),
          w.showFrame(),
          w.end(),
        ],
      })
    : bare(abc, 1, "MouseGaps", 400, 300);
  const player = new Player(movie, scripting);
  await player.start();
  lines.length = 0;
  const pointer = player.pointer;
  assert.ok(pointer);
  let buttons = 0;
  let time = 0;
  const input = (type: "move" | "down" | "up", x: number, y: number, wait = 300): string[] => {
    buttons = type === "down" ? 1 : type === "up" ? 0 : buttons;
    time += wait;
    pointer.handle(type, { x, y, button: 0, buttons, time });
    return lines.splice(0);
  };
  const cmd = (op: string, name: string, key: string | null = null, value: unknown = null) => {
    const rt = scripting.rt;
    rt.callProperty(player.root.object, rt.publicName("cmd"), op, name, key, value as never);
    return lines.splice(0);
  };
  const frame = (): string[] => {
    player.tick();
    return lines.splice(0);
  };

  return { input, cmd, frame, player, pointer, scripting };
}

test("text links take the hand and dispatch their text before mouseUp, unless dragged", {
  skip,
}, async () => {
  const { cmd, input, pointer } = await gaps();
  cmd("field", "links");
  cmd("set", "links", "htmlText", "<a href='event:hello'><u>abcdefgh</u></a> plain");
  cmd("listen", "stage", "link");
  for (const selectable of [true, false]) {
    cmd("set", "links", "selectable", selectable);
    input("move", 6, 208);
    assert.equal(pointer.cursor(), "pointer");
    input("down", 6, 208);
    assert.deepEqual(input("up", 6, 208), [
      "link links hello true false @6,208",
      "mouseUp links null false 6,8 @6,208",
      "click links null false 6,8 @6,208",
    ]);

    input("down", 6, 208);
    input("move", 18, 208);
    assert.ok(input("up", 18, 208).every((line) => !line.startsWith("link ")));
    input("down", 6, 208);
    input("move", 18, 208);
    input("move", 6, 208);
    assert.equal(input("up", 6, 208)[0], "link links hello true false @6,208");
    input("move", 54, 208);
    assert.equal(pointer.cursor(), selectable ? "text" : "default");
  }
});

test("a click on a link opens its page, as Flash Player 32 and AIR do", { skip }, async () => {
  const opened: [string, string | null][] = [];
  const options = {
    url: "http://example.test/dir/main.swf",
    navigate: ({ url }: { url: string }, window: string | null) => opened.push([url, window]),
  };
  const { player, cmd, input, pointer } = await gaps(false, options);
  const html = (link: string) => cmd("set", "links", "htmlText", `${link} plain`);
  try {
    cmd("field", "links");
    cmd("listen", "stage", "link");
    html("<a href='page.html'>abcdefgh</a>");
    const page: [string, string] = ["http://example.test/dir/page.html", "_blank"];
    for (const selectable of [true, false]) {
      cmd("set", "links", "selectable", selectable);
      input("move", 6, 208);
      input("down", 6, 208);
      assert.deepEqual(opened, []);
      // No TextEvent.LINK, which tells of an "event:" link alone.
      assert.deepEqual(input("up", 6, 208), [
        "mouseUp links null false 6,8 @6,208",
        "click links null false 6,8 @6,208",
      ]);
      assert.deepEqual(opened.splice(0), [page]);

      // By where the release is, wherever the drag has been.
      for (const [to, opens] of [
        [[10, 208], true],
        [[18, 208], false],
        [[54, 208], false],
        [[300, 100], false],
        [[300, 100, 6, 208], true],
      ] as const) {
        input("down", 6, 208);
        for (let i = 0; i < to.length; i += 2) {
          input("move", to[i], to[i + 1]);
        }

        input("up", to[to.length - 2], to[to.length - 1]);
        assert.deepEqual(opened.splice(0), opens ? [page] : [], `${selectable} ${to}`);
      }

      input("down", 54, 208);
      input("move", 6, 208);
      input("up", 6, 208);
      input("down", 6, 208);
      pointer.handle("up", { x: 6, y: 208, button: 0, buttons: 0, canceled: true });
      assert.deepEqual(opened, []);
    }

    const click = () => {
      input("down", 6, 208);
      input("up", 6, 208);
      return opened.splice(0);
    };
    html("<a href='http://other.test/' target='help'>abcdefgh</a>");
    assert.deepEqual(click(), [["http://other.test/", "help"]]);
    html("<a href=''>abcdefgh</a>");
    assert.deepEqual(click(), []);
    html("<a href='page.html'>abcdefgh</a>");
    cmd("set", "links", "mouseEnabled", false);
    assert.deepEqual(click(), []);
  } finally {
    player.destroy();
  }

  const kept = await gaps(false, { ...options, allowNetworking: "internal" });
  try {
    kept.cmd("field", "links");
    kept.cmd("set", "links", "htmlText", "<a href='page.html'>abcdefgh</a>");
    kept.input("down", 6, 208);
    kept.input("up", 6, 208);
    assert.deepEqual(opened, []);
  } finally {
    kept.player.destroy();
  }
});

test("a host that throws for a link's page keeps the click its events", { skip }, async () => {
  const errors: unknown[] = [];
  const refused = new Error("no page");
  const { player, cmd, input } = await gaps(false, {
    url: "http://example.test/dir/main.swf",
    navigate: () => {
      throw refused;
    },
    onUncaught: (error) => errors.push(error),
  });
  try {
    cmd("field", "links");
    cmd("set", "links", "htmlText", "<a href='page.html'>abcdefgh</a> plain");
    input("down", 6, 208);
    assert.deepEqual(input("up", 6, 208), [
      "mouseUp links null false 6,8 @6,208",
      "click links null false 6,8 @6,208",
    ]);
    assert.deepEqual(errors, [refused]);
  } finally {
    player.destroy();
  }
});

test("published static labels take selection, links and wheel input while ordinary mouse events pass over them", {
  skip,
}, async () => {
  const { player, scripting, cmd, input, pointer, frame } = await gaps(true);
  try {
    const field = player.root.depths.get(1);
    assert.ok(field instanceof TextObject && field.object);
    const rt = scripting.rt;
    const set = (key: string, value: string | boolean) =>
      rt.setProperty(field.object, rt.publicName(key), value);
    set("htmlText", "<a href='event:hello'>abcdefgh</a> plain");
    cmd("listen", "stage", "link");
    set("selectable", false);

    input("move", 110, 10);
    assert.deepEqual(input("move", 2, 208), []);
    assert.equal(pointer.cursor(), "pointer");
    assert.deepEqual(input("down", 2, 208), []);
    assert.deepEqual(input("up", 2, 208), ["link label hello true false @2,208"]);
    assert.equal(pointer.wheel({ x: 2, y: 208 }, 3), true);
    assert.deepEqual(cmd("set", "b", "visible", true), [
      "mouseWheel label null false 2,8 3 @2,208",
    ]);
    assert.ok(input("move", 90, 208).some((line) => line.startsWith("mouseOut b ")));
    set("selectable", true);
    frame();
    assert.equal(pointer.cursor(), "text");
    assert.deepEqual(input("down", 90, 208), []);
    assert.deepEqual(input("up", 90, 208), []);
    set("selectable", false);
    frame();
    assert.equal(pointer.cursor(), "default");
  } finally {
    player.destroy();
  }
});

test("what the main root would take goes to the stage, and a disabled object's hit to its nearest enabled ancestor", {
  skip,
}, async () => {
  const { input, cmd } = await gaps();

  // Each of these is what Flash Player 32 traced (PepperFlash, over the
  // DevTools protocol). A sprite whose mouseEnabled is false, under the
  // root, leaves its art's hits to the stage, not to the root.
  cmd("set", "a", "mouseEnabled", false);
  assert.deepEqual(input("move", 10, 10), ["mouseMove stage null false 10,10 @10,10"]);
  assert.deepEqual(input("move", 30, 30), [
    "mouseMove a1 null false 10,10 @30,30",
    "rollOver a1 null false 10,10 @30,30",
    "rollOver a null false 30,30 @30,30",
    "rollOver root null false 30,30 @30,30",
    "mouseOver a1 null false 10,10 @30,30",
  ]);
  assert.deepEqual(input("move", 10, 10), [
    "mouseMove stage null false 10,10 @10,10",
    "mouseOut a1 null false -10,-10 @10,10",
    "rollOut a1 null false -10,-10 @10,10",
    "rollOut a null false 10,10 @10,10",
    "rollOut root null false 10,10 @10,10",
  ]);
  assert.deepEqual(input("down", 10, 10), ["mouseDown stage null true 10,10 @10,10"]);
  assert.deepEqual(input("up", 10, 10), [
    "mouseUp stage null false 10,10 @10,10",
    "click stage null false 10,10 @10,10",
  ]);
  input("move", 150, 150);
  cmd("set", "a", "mouseEnabled", true);

  // Deeper, the hit goes up to the nearest ancestor that takes the pointer,
  // past one or two that do not, and to the stage where that is the root.
  cmd("set", "c1", "mouseEnabled", false);
  assert.deepEqual(input("move", 30, 130), [
    "mouseMove c null false 30,30 @30,130",
    "rollOver c null false 30,30 @30,130",
    "rollOver root null false 30,130 @30,130",
    "mouseOver c null false 30,30 @30,130",
  ]);
  assert.deepEqual(input("move", 50, 150), [
    "mouseMove c2 null false 10,10 @50,150",
    "mouseOut c c2 false 50,50 @50,150",
    "rollOver c2 c false 10,10 @50,150",
    "rollOver c1 c false 30,30 @50,150",
    "mouseOver c2 c false 10,10 @50,150",
  ]);
  input("move", 150, 150);
  cmd("set", "c2", "mouseEnabled", false);
  assert.deepEqual(input("move", 50, 150), [
    "mouseMove c null false 50,50 @50,150",
    "rollOver c null false 50,50 @50,150",
    "rollOver root null false 50,150 @50,150",
    "mouseOver c null false 50,50 @50,150",
  ]);
  input("move", 150, 150);
  cmd("set", "c", "mouseEnabled", false);
  assert.deepEqual(input("move", 50, 150), ["mouseMove stage null false 50,150 @50,150"]);
  assert.deepEqual(input("move", 10, 110), ["mouseMove stage null false 10,110 @10,110"]);
  input("move", 150, 150);
  for (const name of ["c", "c1", "c2"]) {
    cmd("set", name, "mouseEnabled", true);
  }

  // A sprite whose mouseChildren is false takes its children's hits.
  cmd("set", "c1", "mouseChildren", false);
  assert.deepEqual(input("move", 50, 150), [
    "mouseMove c1 null false 30,30 @50,150",
    "rollOver c1 null false 30,30 @50,150",
    "rollOver c null false 50,50 @50,150",
    "rollOver root null false 50,150 @50,150",
    "mouseOver c1 null false 30,30 @50,150",
  ]);
  input("move", 150, 150);
  cmd("set", "c1", "mouseChildren", true);

  // The root's own art, and all of it with its mouseChildren false, are the stage's.
  cmd("draw", "root", null, "300,200,80,80");
  assert.deepEqual(input("move", 310, 210), ["mouseMove stage null false 310,210 @310,210"]);
  assert.deepEqual(input("down", 310, 210), ["mouseDown stage null true 310,210 @310,210"]);
  assert.deepEqual(input("up", 310, 210), [
    "mouseUp stage null false 310,210 @310,210",
    "click stage null false 310,210 @310,210",
  ]);
  cmd("set", "root", "mouseChildren", false);
  assert.deepEqual(input("move", 30, 30), ["mouseMove stage null false 30,30 @30,30"]);
  input("move", 150, 150);
  cmd("set", "root", "mouseChildren", true);

  // The root's mouseEnabled false leaves its children theirs.
  cmd("set", "root", "mouseEnabled", false);
  assert.deepEqual(input("move", 30, 30), [
    "mouseMove a1 null false 10,10 @30,30",
    "rollOver a1 null false 10,10 @30,30",
    "rollOver a null false 30,30 @30,30",
    "rollOver root null false 30,30 @30,30",
    "mouseOver a1 null false 10,10 @30,30",
  ]);
  input("move", 150, 150);
  cmd("set", "root", "mouseEnabled", true);

  // A sprite on the stage itself, beside the root, takes its hits as any other.
  cmd("add", "b", "stage");
  cmd("set", "b", "mouseChildren", false);
  assert.deepEqual(input("move", 110, 10), [
    "mouseMove b null false 10,10 @110,10",
    "rollOver b null false 10,10 @110,10",
    "mouseOver b null false 10,10 @110,10",
  ]);
  assert.deepEqual(input("move", 150, 150), [
    "mouseMove stage null false 150,150 @150,150",
    "mouseOut b null false 50,150 @150,150",
    "rollOut b null false 50,150 @150,150",
  ]);
});

test("a pressed button dragged off shows over, and down again back on; one dragged onto stays up", {
  skip,
}, async () => {
  const { input, player } = await gaps();
  const btn = player.root.children.find((c) => c instanceof ButtonObject) as ButtonObject;
  // The state a step leaves the button in, and the events it traced.
  const step = (type: "move" | "down" | "up", x: number, y: number) => {
    const lines = input(type, x, y).filter((line) => !line.startsWith("mouseMove"));
    return [btn.state, lines];
  };

  // The states Flash Player 32 showed: each state a sprite whose
  // ADDED_TO_STAGE traced as the button showed it (PepperFlash).
  input("move", 210, 10);
  assert.deepEqual(step("down", 210, 10), ["down", ["mouseDown btn null true 10,10 @210,10"]]);
  assert.deepEqual(step("move", 300, 10), [
    "over",
    [
      "mouseOut btn null true 100,10 @300,10",
      "rollOut btn null true 100,10 @300,10",
      "rollOut root null true 300,10 @300,10",
    ],
  ]);
  assert.deepEqual(step("move", 220, 10), [
    "down",
    [
      "rollOver btn null true 20,10 @220,10",
      "rollOver root null true 220,10 @220,10",
      "mouseOver btn null true 20,10 @220,10",
    ],
  ]);
  assert.deepEqual(step("up", 220, 10), [
    "over",
    ["mouseUp btn null false 20,10 @220,10", "click btn null false 20,10 @220,10"],
  ]);

  // Released off it, it is up.
  input("down", 220, 10);
  assert.deepEqual(step("move", 300, 10)[0], "over");
  assert.deepEqual(step("up", 300, 10), ["up", ["mouseUp stage null false 300,10 @300,10"]]);

  // Pressed elsewhere and dragged on, it stays up until the release over it.
  assert.deepEqual(step("down", 300, 10), ["up", ["mouseDown stage null true 300,10 @300,10"]]);
  assert.deepEqual(step("move", 220, 20)[0], "up");
  assert.deepEqual(step("up", 220, 20), ["over", ["mouseUp btn null false 20,20 @220,20"]]);

  // Pressed on it and dragged onto another object, over; released there, up.
  input("down", 220, 20);
  assert.deepEqual(step("move", 150, 20), [
    "over",
    [
      "mouseOut btn b true -50,20 @150,20",
      "rollOut btn b true -50,20 @150,20",
      "rollOver b btn true 50,20 @150,20",
      "mouseOver b btn true 50,20 @150,20",
    ],
  ]);
  assert.deepEqual(step("up", 150, 20), ["up", ["mouseUp b null false 50,20 @150,20"]]);
});

/**
 * A script of this directory with a button at 40, 40 playing, ButtonPointer
 * or the SWF `swf` makes of `name`: `at` gives it the pointer, whose button
 * is down or not, at a point of the button's.
 */
async function buttonPointer(
  name = "ButtonPointer",
  swf = (abc: Uint8Array) => bare(abc, 1, name, 200, 200),
) {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const source = readFileSync(new URL(`./${name}.as`, import.meta.url), "utf8");
  const abc = compileScripts([{ name, source }], out).get(name) as Uint8Array;
  const lines: string[] = [];
  const errors: unknown[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(swf(abc), scripting);
  await player.start();
  player.tick();
  lines.length = 0;
  const pointer = player.pointer;
  assert.ok(pointer);
  let pressed = 0;
  const at = (x: number, y: number, down = 0): string => {
    const type = down === pressed ? "move" : down ? "down" : "up";
    pressed = down;
    pointer.handle(type, { x: 40 + x, y: 40 + y, button: 0, buttons: down });
    return lines.splice(0).join(", ");
  };
  const leave = (): string => {
    pointer.handle("leave", { x: 0, y: 0, buttons: 0 });
    return lines.splice(0).join(", ");
  };
  // Until nothing is told but the frame itself.
  const frames = (): string => {
    const heard: string[] = [];
    for (let i = 0; i < 3; i++) {
      player.tick();
      heard.push(...lines.splice(0));
    }

    return heard.slice(0, -1).join(", ");
  };
  const button = player.root.children.find((c) => c instanceof ButtonObject) as ButtonObject;
  const set = (name: string, value: unknown) => {
    const rt = scripting.rt;
    rt.setProperty(button.object, rt.publicName(name), value as never);
  };

  return { at, leave, frames, button, set, player, scripting, errors };
}

test("a button's states come and go as the pointer moves and presses, in Flash Player 32's order", {
  skip,
}, async () => {
  const { at, leave } = await buttonPointer();
  // What the FP32 debug projector traced at each of these points: a state's
  // clips have a frame each, here the up state's two and the others' one.
  const toOver = "up gone, over shown, frame";
  const toUp = "over gone, up shown, frame, frame";
  const toDown = "over gone, down shown, frame";
  const release = "down gone, over shown, frame, mouseUp b, click b";
  assert.equal(at(20, 20), `${toOver}, mouseMove b, rollOver b, mouseOver b`);
  // A press has the button it rests on up and over again first.
  assert.equal(at(20, 20, 1), `${toUp}, ${toOver}, ${toDown}, mouseDown b`);
  assert.equal(at(20, 20), release);
  assert.equal(at(90, 20), `${toUp}, mouseMove s, mouseOut b, rollOut b, rollOver s, mouseOver s`);
  assert.equal(at(90, 20, 1), "mouseDown s");
  assert.equal(at(90, 20), "mouseUp s, click s");
  assert.equal(
    at(20, 20),
    `${toOver}, mouseMove b, mouseOut s, rollOut s, rollOver b, mouseOver b`,
  );

  // Pressed, off it, on it again and let go.
  at(20, 20, 1);
  const off = "down gone, over shown, frame, mouseMove s, mouseOut b, rollOut b, rollOver s";
  assert.equal(at(90, 20, 1), `${off}, mouseOver s`);
  assert.equal(
    at(22, 20, 1),
    `${toDown}, mouseMove b, mouseOut s, rollOut s, rollOver b, mouseOver b`,
  );
  assert.equal(at(22, 20), release);
  // Pressed, and let go off it.
  at(22, 20, 1);
  assert.equal(at(90, 20, 1), `${off}, mouseOver s`);
  assert.equal(at(90, 20), `${toUp}, mouseUp s`);
  // Pressed on the stage, dragged on and let go there.
  assert.equal(at(90, 120), "mouseMove stage, mouseOut s, rollOut s");
  assert.equal(at(90, 120, 1), "mouseDown stage");
  assert.equal(at(22, 22, 1), "mouseMove b, rollOver b, mouseOver b");
  assert.equal(at(22, 22), `${toOver}, mouseUp b`);
  // Out of the player: the events come first.
  assert.equal(leave(), `mouseOut b, rollOut b, mouseLeave stage, ${toUp}`);
});

/** ButtonRestart's SWF: its Clip is a square on three frames. */
function buttonRestart(abc: Uint8Array): Uint8Array {
  const commands = [
    { move: [0, 0] },
    { line: [1200, 0] },
    { line: [1200, 1200] },
    { line: [0, 1200] },
    { line: [0, 0] },
  ] as w.PathCommand[];
  const square = {
    id: 1,
    bounds: [0, 1200, 0, 1200],
    fills: [0xff0000],
    paths: [{ fill1: 1, commands }],
  } as Parameters<typeof w.shape>[0];

  return w.swf({
    width: 200,
    height: 200,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.shape(square),
      w.sprite(2, 3, [
        w.place({ depth: 1, character: 1 }),
        w.showFrame(),
        w.showFrame(),
        w.showFrame(),
        w.end(),
      ]),
      w.doAbc(abc),
      w.symbolClass([
        [0, "ButtonRestart"],
        [2, "Clip"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
}

test("a button's state plays from its first frame each time the pointer shows it", {
  skip,
}, async () => {
  const { at, player, scripting, errors } = await buttonPointer("ButtonRestart", buttonRestart);
  // Each clip on to its third frame, where it stops.
  const wait = () => {
    for (let i = 0; i < 4; i++) {
      player.tick();
    }
  };

  // As the FP32 debug projector traced it, the pointer moved as here.
  wait();
  const over = "script u3 o1 p3 d3, script u3 o1 p1 d3, rollOver u3 o1 p1 d3";
  assert.equal(at(20, 20), over);
  wait();
  // Up and over again, then down.
  const press = [
    "script u1 o3 p3 d3",
    "script u1 o1 p3 d3",
    "script u1 o1 p1 d3",
    "script u1 o1 p1 d1",
    "mouseDown u1 o1 p1 d1",
  ].join(", ");
  assert.equal(at(20, 20, 1), press);
  // Let go within the frame, the over state's clips are on their first frame yet: no script.
  assert.equal(at(20, 20), "mouseUp u1 o1 p1 d1, click u1 o1 p1 d1");
  wait();
  assert.equal(at(20, 20, 1), press);
  assert.equal(at(95, 20, 1), "rollOut u1 o1 p1 d1");
  assert.equal(at(95, 20), "");
  wait();
  assert.equal(at(20, 20), over);
  wait();
  assert.equal(at(95, 20), "script u1 o3 p3 d3, rollOut u1 o3 p3 d3");

  // A clip its sibling's script takes off as the state is shown: Flash Player
  // 32 crashes, where a script that shows it so is thrown #2006
  // (button-state-restart). Here it is reported, and the events go on.
  wait();
  const { rt } = scripting;
  rt.setProperty(player.root.object, rt.publicName("takes"), true);
  assert.equal(at(20, 20), "script u3 o1 p3 d3, rollOver u3 o1 p3 d3");
  assert.equal(errors.length, 1);
  assert.match(rt.toString(errors[0] as never), /^RangeError: Error #2006/);
});

test("a button changes state under a still pointer, disabled goes up, and off the stage keeps its state", {
  skip,
}, async () => {
  // As FP32 traced it moved, disabled and taken off under a pointer that stood still.
  const { at, frames, button, set, player, scripting } = await buttonPointer();
  at(20, 20);
  set("x", 400);
  assert.equal(frames(), "frame, over gone, up shown, frame, frame, mouseOut b, rollOut b, frame");
  set("x", 40);
  assert.equal(frames(), "frame, up gone, over shown, frame, rollOver b, mouseOver b, frame");

  // Taken off as it is over, it is over still when it is back, wherever.
  const { rt } = scripting;
  const root = player.root.object;
  rt.callProperty(root, rt.publicName("removeChild"), button.object);
  assert.equal(frames(), "over gone, frame, rollOut b, frame");
  set("x", 400);
  rt.callProperty(root, rt.publicName("addChild"), button.object);
  assert.equal(frames(), "over shown, frame, frame");
  assert.equal(button.state, "over");

  // Disabled, the pointer has it up as it comes and as it goes.
  set("enabled", false);
  set("x", 40);
  assert.equal(
    frames(),
    "frame, over gone, up shown, frame, frame, rollOver b, mouseOver b, frame",
  );
  assert.equal(at(20, 20, 1), "mouseDown b");
  assert.equal(at(20, 20), "mouseUp b, click b");
  set("x", 400);
  assert.equal(frames(), "frame, mouseOut b, rollOut b, frame");
});

/** ButtonClip's SWF: a square's clip on a frame of no label and one for each state, a clip more in the over one. */
function buttonClip(abc: Uint8Array): Uint8Array {
  const square = w.shape({
    id: 1,
    bounds: [0, 1600, 0, 1200],
    fills: [0x3366cc],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [1600, 0] },
          { line: [1600, 1200] },
          { line: [0, 1200] },
          { line: [0, 0] },
        ],
      },
    ],
  });
  const clip = w.sprite(2, 4, [
    w.place({ depth: 1, character: 1 }),
    w.showFrame(),
    w.frameLabel("_up"),
    w.showFrame(),
    w.frameLabel("_OVER"),
    w.place({ depth: 2, character: 3 }),
    w.showFrame(),
    w.frameLabel("_down"),
    w.remove(2),
    w.showFrame(),
    w.end(),
  ]);
  return w.swf({
    width: 200,
    height: 200,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.doAbc(abc, "ButtonClip"),
      square,
      w.sprite(3, 1, [w.showFrame(), w.end()]),
      clip,
      w.symbolClass([[0, "ButtonClip"]]),
      w.place({ depth: 1, character: 2, name: "clip", matrix: { tx: 800, ty: 800 } }),
      w.showFrame(),
      w.end(),
    ],
  });
}

test("a clip in buttonMode shows its frames labelled _up, _over and _down under the pointer", {
  skip,
}, async () => {
  // As FP32 traced them: the frame there before the events, its script and the clip it places
  // in the next frame.
  const { at, leave, frames, player, scripting } = await buttonPointer("ButtonClip", buttonClip);
  const { rt } = scripting;
  const root = player.root.object;
  const clip = player.root.children[0];
  const set = (name: string, value: unknown) =>
    rt.setProperty(clip.object, rt.publicName(name), value as never);
  assert.equal(at(20, 20), "rollOver 3, mouseOver 3");
  assert.equal(frames(), "frame, script 3 of 3, frame");
  assert.equal(at(20, 20, 1), "mouseDown 4");
  assert.equal(frames(), "frame, script 4 of 2, frame");
  assert.equal(at(20, 20), "mouseUp 3");
  assert.equal(at(120, 20), "mouseOut 2, rollOut 2");
  assert.equal(frames(), "frame, script 2 of 2, frame");

  // Pressed, off it, on it again, and let go off it.
  at(20, 20);
  at(20, 20, 1);
  assert.equal(at(120, 20, 1), "mouseOut 3, rollOut 3");
  assert.equal(at(20, 20, 1), "rollOver 4, mouseOver 4");
  at(120, 20, 1);
  assert.equal(at(120, 20), "");
  assert.equal(frames(), "frame, script 2 of 2, frame");

  // Pressed elsewhere and dragged on, it stays up until the release; a child
  // under the pointer is no part of it; out of the player, the events come first.
  at(120, 20, 1);
  assert.equal(at(20, 20, 1), "rollOver 2, mouseOver 2");
  assert.equal(at(20, 20), "mouseUp 3");
  assert.equal(at(20, 70), "mouseOut 2, mouseOver child 2");
  assert.equal(at(20, 70, 1), "mouseDown child 2");
  assert.equal(at(20, 70), "mouseUp child 2");
  at(20, 20);
  assert.equal(leave(), "mouseOut 3, rollOut 3");
  assert.equal(frames(), "frame, script 2 of 2, frame");

  // Disabled, or in buttonMode no more, it stays where it is.
  set("enabled", false);
  assert.equal(at(24, 20), "rollOver 2, mouseOver 2");
  set("enabled", true);
  assert.equal(at(24, 20, 1), "mouseDown 4");
  set("buttonMode", false);
  assert.equal(at(24, 20), "mouseUp 4");
  assert.equal(frames(), "frame, script 4 of 2, frame");

  // Taken off the list from under the pointer, it hears its mouseOut and keeps its frame.
  set("buttonMode", true);
  rt.callProperty(root, rt.publicName("removeChild"), clip.object);
  assert.equal(frames(), "frame, mouseOut 4, rollOut 4, frame");
});

test("a double click on an object whose doubleClickEnabled is true sends doubleClick for the second click", {
  skip,
}, async () => {
  const { input, cmd } = await gaps();
  // A click's events, the press 30 ms after the step before it.
  const click = (x: number, y: number) => [...input("down", x, y, 30), ...input("up", x, y, 30)];
  cmd("set", "a", "doubleClickEnabled", true);
  input("move", 10, 10);

  // What Flash Player 32 traced: the second click of a double is the
  // doubleClick, in the click's place, and the third a click again.
  assert.deepEqual(click(10, 10), [
    "mouseDown a null true 10,10 @10,10",
    "mouseUp a null false 10,10 @10,10",
    "click a null false 10,10 @10,10",
  ]);
  assert.deepEqual(click(10, 10), [
    "mouseDown a null true 10,10 @10,10",
    "mouseUp a null false 10,10 @10,10",
    "doubleClick a null false 10,10 @10,10",
  ]);
  assert.deepEqual(click(10, 10).at(-1), "click a null false 10,10 @10,10");

  // Two clicks 600 ms apart are two clicks.
  input("move", 11, 11, 800);
  click(10, 10);
  input("move", 10, 10, 570);
  assert.deepEqual(click(10, 10).at(-1), "click a null false 10,10 @10,10");

  // Only the target's own doubleClickEnabled counts, not its parent's.
  input("move", 30, 30, 800);
  click(30, 30);
  assert.deepEqual(click(30, 30).at(-1), "click a1 null false 10,10 @30,30");

  // A second press released elsewhere is no click, nor a double.
  input("move", 10, 10, 800);
  click(10, 10);
  input("down", 10, 10, 30);
  assert.deepEqual(input("up", 110, 10, 30).at(-1), "mouseUp b null false 10,10 @110,10");

  // Nor is one whose first press was on another object, there: Flash
  // Player 32 sent a click where the browser counted a double whose first
  // click was on another object.
  cmd("set", "b", "doubleClickEnabled", true);
  input("move", 10, 10, 800);
  click(10, 10);
  cmd("set", "b", "x", 0);
  assert.deepEqual(click(10, 10).at(-1), "click b null false 10,10 @10,10");
});

test("the middle and right buttons send their own events, and a right press heard keeps the menu", {
  skip,
}, async () => {
  const { input, cmd, pointer } = await gaps();
  const lines: string[] = [];
  // A press and its release where the pointer has moved to, which the stage hears.
  const press = (button: number, x: number, y: number): string[] => {
    input("move", x, y);
    lines.length = 0;
    for (const type of ["down", "up"] as const) {
      pointer.handle(type, { x, y, button, buttons: type === "down" ? [1, 4, 2][button] : 0 });
      lines.push(...cmd("set", "a", "name", "a"));
    }

    return lines.slice();
  };
  for (const type of ["rightMouseUp", "middleMouseUp"]) {
    cmd("listen", "stage", type);
  }

  // Over the empty stage, which hears only the Ups: the menu is the browser's.
  assert.deepEqual(press(2, 300, 250), ["rightMouseUp stage null false 300,250 @300,250"]);
  equal(pointer.taken(2), false);

  // Over a, which hears a rightClick: the press is the SWF's, the Down with the button down.
  // Each line names the event's target; the stage's Up is the one bubbled from a.
  cmd("listen", "a", "rightClick");
  cmd("listen", "a", "rightMouseDown");
  assert.deepEqual(press(2, 10, 10), [
    "rightMouseDown a null true 10,10 @10,10",
    "rightMouseUp a null false 10,10 @10,10",
    "rightClick a null false 10,10 @10,10",
  ]);
  equal(pointer.taken(2), true);

  // Let go where the page never heard of it, it is no click.
  lines.length = 0;
  pointer.handle("down", { x: 10, y: 10, button: 2, buttons: 2 });
  pointer.handle("up", { x: 10, y: 10, button: 2, buttons: 0, canceled: true });
  assert.deepEqual(cmd("set", "a", "name", "a"), [
    "rightMouseDown a null true 10,10 @10,10",
    "rightMouseUp a null false 10,10 @10,10",
  ]);

  // The middle button's are its own, and hearing them leaves the right's as they were.
  cmd("listen", "b", "middleClick");
  assert.deepEqual(press(1, 110, 10), [
    "middleMouseUp b null false 10,10 @110,10",
    "middleClick b null false 10,10 @110,10",
  ]);
  equal(pointer.taken(1), true);
  equal(pointer.taken(2), true);
  press(2, 110, 10);
  equal(pointer.taken(2), false);
});

test("a frame's end moves the hover under a mouse that stands still, and the cursor with it", {
  skip,
}, async () => {
  const { input, cmd, frame, pointer } = await gaps();
  input("move", 10, 10);

  // What Flash Player 32 traced, the changes made between frames: after
  // the next frame's EXIT_FRAME, before its RENDER, outs and overs as a
  // move's, with no mouseMove. (Flash notices an object moved in under
  // the mouse a frame later than one moved out; the player, at once.)
  assert.deepEqual(cmd("set", "a", "x", 300), []);
  assert.deepEqual(frame(), [
    "mouseOut a null false -290,10 @10,10",
    "rollOut a null false -290,10 @10,10",
    "rollOut root null false 10,10 @10,10",
  ]);
  cmd("set", "a", "x", 0);
  assert.deepEqual(frame(), [
    "rollOver a null false 10,10 @10,10",
    "rollOver root null false 10,10 @10,10",
    "mouseOver a null false 10,10 @10,10",
  ]);
  cmd("set", "b", "x", 0);
  assert.deepEqual(frame(), [
    "mouseOut a b false 10,10 @10,10",
    "rollOut a b false 10,10 @10,10",
    "rollOver b a false 10,10 @10,10",
    "mouseOver b a false 10,10 @10,10",
  ]);
  cmd("set", "b", "x", 100);
  frame();
  // Nothing changed, nothing sent.
  assert.deepEqual(frame(), []);

  // One taken off the list hears no mouseOut, only roll outs of the
  // ancestors it had, the root's too; put back, it is over again.
  input("move", 30, 30);
  cmd("remove", "a");
  assert.deepEqual(frame(), [
    "rollOut a1 null false 10,10 @30,30",
    "rollOut a null false 30,30 @30,30",
    "rollOut root null false 30,30 @30,30",
  ]);
  cmd("add", "a");
  assert.deepEqual(frame(), [
    "rollOver a1 null false 10,10 @30,30",
    "rollOver a null false 30,30 @30,30",
    "rollOver root null false 30,30 @30,30",
    "mouseOver a1 null false 10,10 @30,30",
  ]);
  cmd("remove", "a1");
  assert.deepEqual(frame(), [
    "rollOut a1 a false 10,10 @30,30",
    "mouseOver a a1 false 30,30 @30,30",
  ]);
  cmd("add", "a1", "a");
  frame();

  // Hidden, it is out as by a move; so is one whose mouseEnabled turns false.
  cmd("set", "a", "visible", false);
  assert.deepEqual(frame(), [
    "mouseOut a1 null false 10,10 @30,30",
    "rollOut a1 null false 10,10 @30,30",
    "rollOut a null false 30,30 @30,30",
    "rollOut root null false 30,30 @30,30",
  ]);
  cmd("set", "a", "visible", true);
  frame();
  cmd("set", "a1", "mouseEnabled", false);
  assert.deepEqual(frame(), [
    "mouseOut a1 a false 10,10 @30,30",
    "rollOut a1 a false 10,10 @30,30",
    "mouseOver a a1 false 30,30 @30,30",
  ]);
  cmd("set", "a1", "mouseEnabled", true);
  frame();

  // With the button held too, the events saying so; the button on top again, over a put back.
  cmd("add", "btn");
  frame();
  input("down", 30, 30);
  cmd("set", "btn", "x", 0);
  assert.deepEqual(frame(), [
    "mouseOut a1 btn true 10,10 @30,30",
    "rollOut a1 btn true 10,10 @30,30",
    "rollOut a btn true 30,30 @30,30",
    "rollOver btn a1 true 30,30 @30,30",
    "mouseOver btn a1 true 30,30 @30,30",
  ]);
  cmd("set", "btn", "x", 200);
  frame();
  input("up", 30, 30);

  // A sprite in buttonMode that comes under the mouse shows the hand.
  input("move", 350, 50);
  const cursors: string[] = [];
  pointer.onCursor = (cursor) => cursors.push(cursor);
  cmd("set", "b", "buttonMode", true);
  cmd("set", "b", "x", 300);
  frame();
  cmd("set", "b", "x", 100);
  frame();
  assert.deepEqual(cursors, ["pointer", "default"]);
});

// The corpus's `mouse_wheel_events`, without its embedded font: two
// sprites, a shape of the root's, and a field of 13 lines under them.
const WHEEL_SOURCE = readFileSync(new URL("./MouseWheel.as", import.meta.url), "utf8");

test("the wheel sends mouseWheel to what is under the pointer, then scrolls a field there", {
  skip,
}, async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const abc = compileScripts([{ name: "MouseWheel", source: WHEEL_SOURCE }], out).get(
    "MouseWheel",
  ) as Uint8Array;
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "MouseWheel", 300, 200), scripting);
  await player.start();
  const pointer = player.pointer;
  assert.ok(pointer);
  const wheel = (x: number, y: number, delta: number) => {
    const taken = pointer.wheel({ x, y }, delta);
    return [taken, ...lines.splice(0).filter((line) => line.startsWith("mouseWheel"))];
  };

  // As Flash traced the corpus's test: to the sprite under the pointer,
  // bubbling and not cancelable; over the root's shape, to the stage; over
  // the field, which scrolls by the delta after the event, up positive.
  assert.deepEqual(wheel(10, 10, -3), [true, "mouseWheel sprite1 -3 true false 1"]);
  assert.deepEqual(wheel(110, 10, 3), [true, "mouseWheel sprite2 3 true false 1"]);
  assert.deepEqual(wheel(210, 10, -3), [true, "mouseWheel stage -3 true false 1"]);
  assert.deepEqual(wheel(10, 110, -3), [true, "mouseWheel text -3 true false 1"]);
  assert.deepEqual(wheel(10, 110, -3), [true, "mouseWheel text -3 true false 4"]);
  assert.deepEqual(wheel(10, 110, 3), [true, "mouseWheel text 3 true false 7"]);
  assert.deepEqual(wheel(10, 110, -3), [true, "mouseWheel text -3 true false 4"]);

  // Part of a line sends nothing, but says the SWF takes the wheel there.
  assert.deepEqual(wheel(10, 10, 0), [true]);
});

test("a button's new hit test state under a still mouse is picked at the frame's end", {
  skip,
}, async () => {
  const { input, cmd, frame, player } = await gaps();
  const c = player.root.children.find((child) => child.name === "c")?.object;
  cmd("remove", "c");
  input("move", 210, 150);
  frame();

  // c, off the list, 90 pixels square 100 below the button's origin: the point is in it now.
  cmd("set", "btn", "hitTestState", c);
  assert.deepEqual(frame(), [
    "rollOver btn null false 10,150 @210,150",
    "rollOver root null false 210,150 @210,150",
    "mouseOver btn null false 10,150 @210,150",
  ]);
});

test("a still mouse over a list that stood still sees what comes, goes, scrolls, is masked, grows or is scaled under it", {
  skip,
}, async () => {
  const { input, cmd, frame, player } = await gaps();
  const c = player.root.children.find((child) => child.name === "c")?.object;
  // Twenty rows of a list 12 pixels apart, beside the button, each hearing its roll events.
  cmd("box", "list", null, "300,0,1");
  for (let i = 0; i < 20; i++) {
    cmd("box", `r${i}`, "list", `0,${i * 12},10`);
    cmd("listen", `r${i}`, "rollOver");
    cmd("listen", `r${i}`, "rollOut");
  }

  // Frames enough that the picks keep the list's bounds, which a change must reach.
  const idle = () => {
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(frame(), []);
    }
  };
  assert.deepEqual(input("move", 305, 125), [
    "mouseMove r10 null false 5,5 @305,125",
    "rollOver r10 null false 5,5 @305,125",
    "rollOver root null false 305,125 @305,125",
    "mouseOver r10 null false 5,5 @305,125",
  ]);
  idle();

  cmd("set", "r10", "x", 50);
  assert.deepEqual(frame(), [
    "mouseOut r10 null false -45,5 @305,125",
    "rollOut r10 null false -45,5 @305,125",
    "rollOut root null false 305,125 @305,125",
  ]);
  idle();
  cmd("box", "n", "list", "0,118,12");
  assert.deepEqual(frame(), [
    "rollOver root null false 305,125 @305,125",
    "mouseOver n null false 5,7 @305,125",
  ]);
  idle();
  cmd("remove", "n");
  assert.deepEqual(frame(), ["rollOut root null false 305,125 @305,125"]);
  cmd("set", "r10", "x", 0);
  assert.deepEqual(frame(), [
    "rollOver r10 null false 5,5 @305,125",
    "rollOver root null false 305,125 @305,125",
    "mouseOver r10 null false 5,5 @305,125",
  ]);
  idle();

  // A scroll is applied as the frame is drawn, after its end's pick: the next frame's sees it.
  cmd("scroll", "list", null, "0,0,20,100");
  assert.deepEqual(frame(), []);
  assert.deepEqual(frame(), [
    "mouseOut r10 null false 5,5 @305,125",
    "rollOut r10 null false 5,5 @305,125",
    "rollOut root null false 305,125 @305,125",
  ]);
  idle();
  cmd("scroll", "list", null, "0,12,20,200");
  assert.deepEqual(frame(), []);
  assert.deepEqual(frame(), [
    "rollOver r11 null false 5,5 @305,125",
    "rollOver root null false 305,125 @305,125",
    "mouseOver r11 null false 5,5 @305,125",
  ]);
  idle();
  cmd("scroll", "list", null, "");
  assert.deepEqual(frame(), []);
  assert.deepEqual(frame(), [
    "mouseOut r11 r10 false 5,-7 @305,125",
    "rollOut r11 r10 false 5,-7 @305,125",
    "rollOver r10 r11 false 5,5 @305,125",
    "mouseOver r10 r11 false 5,5 @305,125",
  ]);
  idle();

  cmd("box", "m", null, "300,0,10");
  cmd("mask", "list", "m");
  assert.deepEqual(frame(), [
    "mouseOut r10 null false 5,5 @305,125",
    "rollOut r10 null false 5,5 @305,125",
    "rollOut root null false 305,125 @305,125",
  ]);
  idle();
  cmd("mask", "list", null);
  assert.deepEqual(frame(), [
    "rollOver r10 null false 5,5 @305,125",
    "rollOver root null false 305,125 @305,125",
    "mouseOver r10 null false 5,5 @305,125",
  ]);
  idle();

  // What takes the hit changes too with no change drawn.
  cmd("set", "list", "mouseChildren", false);
  assert.deepEqual(frame(), [
    "mouseOut r10 list false 5,5 @305,125",
    "rollOut r10 list false 5,5 @305,125",
    "mouseOver list r10 false 5,125 @305,125",
  ]);
  idle();
  cmd("set", "list", "hitArea", player.root.children.find((child) => child.name === "m")?.object);
  assert.deepEqual(frame(), [
    "mouseOut list null false 5,125 @305,125",
    "rollOut root null false 305,125 @305,125",
  ]);
  idle();
  cmd("set", "list", "hitArea", null);
  assert.deepEqual(frame(), [
    "rollOver root null false 305,125 @305,125",
    "mouseOver list null false 5,125 @305,125",
  ]);
  idle();
  cmd("set", "list", "mouseChildren", true);
  assert.deepEqual(frame(), [
    "mouseOut list r10 false 5,125 @305,125",
    "rollOver r10 list false 5,5 @305,125",
    "mouseOver r10 list false 5,5 @305,125",
  ]);
  idle();

  cmd("field", "f");
  assert.deepEqual(input("move", 60, 210), [
    "mouseMove stage null false 60,210 @60,210",
    "mouseOut r10 null false -240,90 @60,210",
    "rollOut r10 null false -240,90 @60,210",
    "rollOut root null false 60,210 @60,210",
  ]);
  idle();
  cmd("set", "f", "text", "aaaaaaaaaaaaaaaaaaaaaaaa");
  assert.deepEqual(frame(), [
    "rollOver f null false 60,10 @60,210",
    "rollOver root null false 60,210 @60,210",
    "mouseOver f null false 60,10 @60,210",
  ]);
  idle();

  cmd("remove", "c");
  cmd("set", "btn", "hitTestState", c);
  assert.deepEqual(input("move", 330, 150), [
    "mouseMove stage null false 330,150 @330,150",
    "mouseOut f null false 330,-50 @330,150",
    "rollOut f null false 330,-50 @330,150",
    "rollOut root null false 330,150 @330,150",
  ]);
  idle();
  cmd("set", "c", "scaleX", 2);
  assert.deepEqual(frame(), [
    "rollOver btn null false 130,150 @330,150",
    "rollOver root null false 330,150 @330,150",
    "mouseOver btn null false 130,150 @330,150",
  ]);
  idle();
});

test("a pick passes over what stood still away from the point, and sees what moved, scrolled or came since", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const box = (x: number) => {
    const s = new Container();
    s.object = { $display: s } as never;
    s.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
    s.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: x, ty: 0 });
    return s;
  };
  const group = box(0);
  const inner = box(0);
  group.addChildAt(inner, 1);
  stage.addChildAt(group, 0);
  // Picks enough that the group's bounds are worked out and kept.
  const pick = (x: number, y: number) => {
    for (let i = 0; i < 3; i++) {
      pointerTarget(stage, x, y, 200, 200);
    }

    return pointerTarget(stage, x, y, 200, 200);
  };

  equal(pick(10, 10), inner);
  equal(pick(110, 10), stage);
  // A child moved out to the point, its parent's bounds kept until then.
  inner.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 100, ty: 0 });
  equal(pick(110, 10), inner);
  // A child put in where nothing was.
  const late = box(150);
  group.addChildAt(late, 2);
  equal(pick(160, 10), late);
  // A scroll that shows the child's other part.
  late.scrollRect = { xMin: 10, yMin: 0, xMax: 20, yMax: 20 };
  late.scroll = late.scrollRect;
  late.invalidate(TRANSFORM);
  equal(pick(155, 10), late);
  equal(pick(165, 10), stage);

  // A button is hit by its hit test state, wherever that is, however long its parent stood still.
  const button = new ButtonObject();
  button.object = { $display: button } as never;
  const area = new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff));
  area.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 100 });
  button.hitTestState = area;
  group.addChildAt(button, 3);
  equal(pick(10, 110), button);
  area.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 150 });
  equal(pick(10, 160), button);
});

test("a still pointer's pick over a list of buttons sees each change under it, however long the list stood still", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const at = (d: { setMatrix: (m: never) => void }, x: number, y: number, scale = 1) =>
    d.setMatrix({ a: scale, b: 0, c: 0, d: scale, tx: x, ty: y } as never);
  const sprite = (x: number, y: number) => {
    const s = new Container();
    s.object = { $display: s } as never;
    s.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
    at(s, x, y);
    return s;
  };
  // Rows 30 pixels apart, each a sprite and a button whose hit test state,
  // in no container, holds the square it is hit by.
  const list = new Container();
  list.object = { $display: list } as never;
  stage.addChildAt(list, 0);
  const rows: Container[] = [];
  const buttons: ButtonObject[] = [];
  for (let i = 0; i < 20; i++) {
    const row = sprite(0, i * 30);
    const button = new ButtonObject();
    button.object = { $display: button } as never;
    at(button, 100, 0);
    const state = new Container();
    state.addChildAt(sprite(0, 0), 0);
    button.hitTestState = state;
    row.addChildAt(button, 1);
    list.addChildAt(row, i);
    rows.push(row);
    buttons.push(button);
  }

  // Each pick made again in full too, which must find the same.
  const checks = pickChecks.on;
  pickChecks.on = true;
  try {
    // Picks enough that every bounds is worked out and kept.
    const pick = (x: number, y: number) => {
      for (let i = 0; i < 3; i++) {
        pointerTarget(stage, x, y, 400, 700);
      }

      return pointerTarget(stage, x, y, 400, 700);
    };

    equal(pick(110, 70), buttons[2]);
    equal(pick(150, 70), stage);
    // The square inside a hit test state, in no container, moved under the point.
    const square = buttons[2].hitTestState as Container;
    at(square.children[0], 40, 0);
    equal(pick(150, 70), buttons[2]);
    equal(pick(110, 70), stage);
    // A hit test state scaled: the square, 40 to 60 across in it, is 120
    // to 180 across the button, off the point it was under. Then one put
    // in its place.
    at(square, 0, 0, 3);
    equal(pick(150, 70), stage);
    equal(pick(250, 70), buttons[2]);
    buttons[3].hitTestState = sprite(200, 0);
    equal(pick(310, 100), buttons[3]);
    // One on the list elsewhere, hit in the button's space wherever its
    // parent is; then moved, and a square put in it.
    const holder = sprite(300, 0);
    stage.addChildAt(holder, 1);
    const elsewhere = sprite(0, 0);
    holder.addChildAt(elsewhere, 1);
    buttons[5].hitTestState = elsewhere;
    equal(pick(110, 160), buttons[5]);
    at(holder, 340, 0);
    equal(pick(110, 160), buttons[5]);
    at(elsewhere, 40, 0);
    equal(pick(150, 160), buttons[5]);
    equal(pick(110, 160), stage);
    elsewhere.addChildAt(sprite(-40, 20), 1);
    equal(pick(110, 175), buttons[5]);
    // A row moved out from under the point, another in; one taken off, one scrolled away.
    at(rows[7], 0, 400);
    equal(pick(110, 220), stage);
    at(rows[8], 0, 210);
    equal(pick(110, 220), buttons[8]);
    list.removeChild(rows[8]);
    equal(pick(110, 220), stage);
    rows[9].scrollRect = { xMin: 0, yMin: 0, xMax: 50, yMax: 20 };
    rows[9].scroll = rows[9].scrollRect;
    rows[9].invalidate(TRANSFORM);
    equal(pick(110, 280), stage);
    equal(pick(10, 280), rows[9]);
    // Its bounds worked out again while scrolled, then the scroll taken off.
    at(buttons[9], 100, 0);
    equal(pick(110, 280), stage);
    rows[9].scrollRect = null;
    rows[9].scroll = null;
    rows[9].invalidate(TRANSFORM);
    equal(pick(110, 280), buttons[9]);
    // One state shared by two buttons moves both; let go of by one, only the other.
    const shared = sprite(0, 0);
    buttons[12].hitTestState = shared;
    buttons[13].hitTestState = shared;
    equal(pick(110, 370), buttons[12]);
    at(shared, 40, 0);
    equal(pick(150, 370), buttons[12]);
    equal(pick(150, 400), buttons[13]);
    buttons[12].hitTestState = sprite(0, 0);
    at(shared, 60, 0);
    equal(pick(170, 370), stage);
    equal(pick(110, 370), buttons[12]);
    equal(pick(170, 400), buttons[13]);
  } finally {
    pickChecks.on = checks;
  }
});

test("a change after a pick whose bounds settled a field's fit is seen above the field", () => {
  // The field in a panel, then in a button's hit test state, in no container.
  for (const inButton of [false, true]) {
    const stage = new Container();
    stage.object = { $display: stage } as never;
    stage.loaderInfo = {} as never;
    const panel = new Container();
    panel.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
    const button = new ButtonObject();
    button.object = { $display: button } as never;
    if (inButton) {
      button.hitTestState = panel;
      stage.addChildAt(button, 0);
    } else {
      panel.object = { $display: panel } as never;
      stage.addChildAt(panel, 0);
    }

    // A hidden field, which no pick goes into, whose fit waits.
    const field = new TextObject(null);
    field.object = { $display: field } as never;
    field.autoSize = "left";
    field.visible = false;
    panel.addChildAt(field, 1);
    const hit = inButton ? button : panel;

    const checks = pickChecks.on;
    pickChecks.on = true;
    try {
      for (let i = 0; i < 4; i++) {
        equal(pointerTarget(stage, 10, 10, 400, 400), hit);
      }

      field.model.setText("a");
      field.deferFit();
      field.invalidate(CONTENT);
      // The third pick works the bounds out, which settles the fit and so
      // marks them stale while that pick makes them.
      for (let i = 0; i < 3; i++) {
        equal(pointerTarget(stage, 10, 10, 400, 400), hit);
      }

      field.visible = true;
      field.invalidate(TRANSFORM);
      field.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 200, ty: 200 });
      equal(pointerTarget(stage, 205, 205, 400, 400), inButton ? button : field);
    } finally {
      pickChecks.on = checks;
    }
  }
});

test("a pick sees a morph's new blend once drawn, though picks came between its ratio and its draw", () => {
  // A square of 20 pixels growing to 120.
  const square = (size: number): w.PathCommand[] => [
    { move: [0, 0] },
    { line: [size, 0] },
    { line: [size, size] },
    { line: [0, size] },
    { line: [0, 0] },
  ];
  const swf = readSwf(
    w.swf({
      width: 100,
      height: 100,
      frameRate: 12,
      frameCount: 1,
      tags: [
        w.morphShape({
          id: 1,
          startBounds: [0, 400, 0, 400],
          endBounds: [0, 2400, 0, 2400],
          fills: [{ start: 0xffff0000, end: 0xff0000ff }],
          start: [{ fill0: 0, fill1: 1, commands: square(400) }],
          end: [square(2400)],
        }),
      ],
    }),
  );
  const tag = swf.tags[0];
  const morph = {
    type: "morph",
    id: 1,
    morph: readMorphShape(swf.bytes, tag.code, tag.offset, tag.length),
    blends: new Map(),
    bitmap: () => null,
  };
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const clip = new Container();
  clip.object = { $display: clip } as never;
  stage.addChildAt(clip, 0);
  const shape = ShapeObject.ofMorph(morph as never);
  clip.addChildAt(shape, 0);
  for (let i = 0; i < 4; i++) {
    pointerTarget(stage, 5, 5, 200, 200);
  }

  // A frame sets the ratio, frames pick before the view draws the new blend.
  shape.ratio = 65535;
  shape.invalidate(CONTENT);
  for (let i = 0; i < 3; i++) {
    pointerTarget(stage, 150, 150, 200, 200);
  }

  shape.drawn();
  equal(pointerTarget(stage, 100, 100, 200, 200), clip);
});

test("an object with a NaN or infinite matrix, or drawn infinite, keeps nothing else from the pointer", () => {
  const sprite = () => {
    const s = new Container();
    s.object = { $display: s } as never;
    s.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
    return s;
  };
  for (const odd of [
    { a: Number.NaN, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
    { a: Number.POSITIVE_INFINITY, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
    { a: 1, b: 0, c: 0, d: 1, tx: Number.NaN, ty: 0 },
  ]) {
    const stage = new Container();
    stage.object = { $display: stage } as never;
    stage.loaderInfo = {} as never;
    const root = new Container();
    root.object = { $display: root } as never;
    root.loaderInfo = {} as never;
    stage.addChildAt(root, 0);
    const button = sprite();
    button.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 100, ty: 100 });
    root.addChildAt(button, 0);
    const other = sprite();
    other.setMatrix(odd);
    root.addChildAt(other, 1);
    // Picks enough that the stage's bounds are worked out and kept.
    for (let i = 0; i < 4; i++) {
      equal(pointerTarget(stage, 110, 110, 200, 200), button, JSON.stringify(odd));
    }
  }
});

test("a sprite's hitArea elsewhere on the list is picked for it however long both stood still, and as it moves", () => {
  const sprite = (x: number, y: number) => {
    const s = new Container();
    s.object = { $display: s } as never;
    s.addChildAt(new BitmapObject(new BitmapStore(20, 20, true, 0xffffffff)), 0);
    s.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: x, ty: y });
    return s;
  };
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const group = new Container();
  group.object = { $display: group } as never;
  stage.addChildAt(group, 0);
  const owner = sprite(0, 0);
  group.addChildAt(owner, 0);
  // The area in another branch, far from the owner's own drawing, and not shown.
  const area = sprite(150, 150);
  area.visible = false;
  stage.addChildAt(area, 1);
  setHitArea(owner, area);
  const pick = (x: number, y: number) => {
    for (let i = 0; i < 3; i++) {
      pointerTarget(stage, x, y, 200, 200);
    }

    return pointerTarget(stage, x, y, 200, 200);
  };

  equal(pick(160, 160), owner);
  equal(pick(10, 10), stage);
  // Beyond all the owner's bounds took in before.
  area.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 100, ty: 180 });
  equal(pick(110, 190), owner);
  // The owner moving moves where its area is, from the owner's side, not at all.
  owner.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 50, ty: 0 });
  equal(pick(110, 190), owner);
  setHitArea(owner, null);
  equal(pick(110, 190), stage);
});

// A card turned 60 degrees about y, nearer on its right, over a sprite as
// large as the stage: the stage traces where each mouse event lands.
const PERSPECTIVE_SOURCE = readFileSync(new URL("./MousePerspective.as", import.meta.url), "utf8");

test("a card turned in 3D takes the pointer where it is drawn in perspective", {
  skip,
}, async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const abc = compileScripts([{ name: "MousePerspective", source: PERSPECTIVE_SOURCE }], out).get(
    "MousePerspective",
  ) as Uint8Array;
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "MousePerspective", 500, 400), scripting);
  await player.start();
  const pointer = player.pointer;
  assert.ok(pointer);
  const input = (type: "move" | "down" | "up", x: number, y: number): string[] => {
    pointer.handle(type, { x, y, button: 0, buttons: type === "down" ? 1 : 0 });
    return lines.splice(0);
  };

  // What Flash Player 32 traced for the same input (PepperFlash in Electron, driven over the
  // DevTools protocol). The card's plane runs from x 295 to 373 on the stage, its nearer right
  // edge from y 110 to 290: drawn without perspective it would be x 300 to 360, y 120 to 280.
  assert.deepEqual(input("move", 330, 200), ["mouseMove card 0,0 true true"]);
  assert.deepEqual(input("move", 370, 200), ["mouseMove card 56,0 true true"]);
  assert.deepEqual(input("move", 298, 125), ["mouseMove back 298,125 false true"]);
  assert.deepEqual(input("move", 365, 115), ["mouseMove card 49,-77 true true"]);
  assert.deepEqual(input("move", 250, 200), ["mouseMove back 250,200 false false"]);
  assert.deepEqual(input("move", 372, 150), ["mouseMove card 58,-45 true true"]);
  assert.deepEqual(input("down", 370, 200), [
    "mouseMove card 56,0 true true",
    "mouseDown card 56,0 true true",
  ]);
  assert.deepEqual(input("up", 370, 200), ["click card 56,0 true true"]);
});

test("pointer targets cover the translated viewport, including negative stage coordinates", () => {
  const stage = new Container();
  stage.object = { $display: stage } as never;
  stage.loaderInfo = {} as never;
  const button = new Container();
  button.object = { $display: button } as never;
  button.matrix.tx = -16;
  button.matrix.ty = -16;
  button.addChildAt(new BitmapObject(new BitmapStore(8, 8, true, 0xffffffff)), 0);
  stage.addChildAt(button, 0);
  equal(pointerTarget(stage, -12, -12, 192, 144, undefined, -96, -48), button);
  equal(pointerTarget(stage, -90, -40, 192, 144, undefined, -96, -48), stage);
  equal(pointerTarget(stage, -97, -12, 192, 144, undefined, -96, -48), null);
  equal(pointerTarget(stage, -12, -49, 192, 144, undefined, -96, -48), null);
  equal(pointerTarget(stage, 96, 0, 192, 144, undefined, -96, -48), null);
  equal(pointerTarget(stage, 0, 96, 192, 144, undefined, -96, -48), null);
  equal(pointerTarget(stage, -12, -12, 192, 144), null);
});

async function mouseLockPlayer() {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const source = readFileSync(new URL("./MouseLockInput.as", import.meta.url), "utf8");
  const abc = compileScripts([{ name: "MouseLockInput", source }], out).get(
    "MouseLockInput",
  ) as Uint8Array;
  const lines: string[] = [];
  const s = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "MouseLockInput", 300, 200), s);
  await player.start();
  const pointer = player.pointer;
  assert.ok(pointer);
  return { player, s, pointer, lines };
}

test("a locked mouse delivers screen deltas to Stage at a stationary cursor", {
  skip,
}, async () => {
  const { s, pointer, lines } = await mouseLockPlayer();
  const point = { x: 20, y: 35 };

  pointer.handle("move", point);
  s.fullScreen.mouseLock = true;
  pointer.post({ ...point, movementX: -50, movementY: -6 });
  pointer.post({ ...point, movementX: -30, movementY: -5 });
  pointer.flush();
  pointer.post({ ...point, movementX: 30, movementY: 3 });
  pointer.handle("down", { ...point, button: 0, buttons: 1 });
  assert.equal(pointer.captured, true);
  // The physical release happened while the window was unfocused.
  pointer.handle("move", { ...point, buttons: 0, movementX: 7, movementY: -3 });
  assert.equal(pointer.captured, false);
  pointer.handle("down", { ...point, button: 2 });
  pointer.wheel(point, 1);
  // Leaving before the next frame discards the last locked sample.
  pointer.post({ ...point, movementX: 99, movementY: 99 });
  s.fullScreen.mouseLock = false;
  pointer.flush();
  pointer.handle("move", { x: 22, y: 35 });

  // adl 51.3: event coordinates, motion deltas, and the Stage's mouse position.
  assert.deepEqual(lines, [
    "mouseMove box 20 35 20 35 0 0 20 35",
    "mouseMove stage 0 0 0 0 -80 -11 -80 -11",
    "mouseMove stage 0 0 0 0 30 3 30 3",
    "mouseDown stage 0 0 0 0 0 0 0 0",
    "mouseUp stage 0 0 0 0 0 0 0 0",
    "click stage 0 0 0 0 0 0 0 0",
    "mouseMove stage 0 0 0 0 7 -3 7 -3",
    "rightMouseDown stage 0 0 0 0 0 0 0 0",
    "mouseWheel stage 0 0 0 0 0 0 0 0",
    "mouseMove box 22 35 22 35 0 0 22 35",
  ]);
});

test("moves hit a child until the host confirms the lock", { skip }, async () => {
  const { s, pointer, lines } = await mouseLockPlayer();
  const point = { x: 20, y: 35, movementX: 2, movementY: 4 };
  const requests: boolean[] = [];
  s.fullScreen.onMouseLock = (wanted) => requests.push(wanted);
  s.fullScreen.mouseLock = true;
  assert.deepEqual(requests, [true]);
  pointer.handle("move", point);
  s.fullScreen.setMouseLocked(true);
  pointer.handle("move", point);
  assert.deepEqual(lines, [
    "mouseMove box 20 35 20 35 0 0 20 35",
    "mouseMove stage 0 0 0 0 2 4 2 4",
  ]);
});

test("a queued move can unlock the mouse before the wheel picks a target", { skip }, async () => {
  const { player, s, pointer, lines } = await mouseLockPlayer();
  const point = { x: 20, y: 35 };
  s.fullScreen.hostChanged(true);
  s.fullScreen.mouseLock = true;
  s.rt.setProperty(player.root.object, s.rt.publicName("unlockOnMove"), true);
  pointer.post({ ...point, movementX: 2, movementY: 4 });
  assert.equal(pointer.wheel(point, 1), true);
  assert.equal(s.fullScreen.mouseLock, false);
  assert.deepEqual(lines, [
    "mouseMove stage 0 0 0 0 2 4 2 4",
    "mouseMove box 20 35 20 35 0 0 20 35",
    "mouseWheel box 20 35 20 35 0 0 20 35",
  ]);
});

test("a locked wheel is taken when its only listener removes itself", { skip }, async () => {
  const { player, s, pointer } = await mouseLockPlayer();
  s.fullScreen.mouseLock = true;
  s.rt.setProperty(player.root.object, s.rt.publicName("lastWheel"), true);
  assert.equal(pointer.wheel({ x: 20, y: 35 }, 1), true);
  assert.equal(pointer.wheel({ x: 20, y: 35 }, 1), false);
});
