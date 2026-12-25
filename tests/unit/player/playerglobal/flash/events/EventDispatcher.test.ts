// EventDispatcher's weak listeners (useWeakReference): what they hold and
// what they leave to the collector, as tests/player/scripts/WeakListeners.as
// has Flash show it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { Player } from "../../../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";
import { bare } from "../../../../../player/cases.ts";
import { libraryAbcs } from "../../../../../player/libraries.ts";
import { compiler } from "../../../../../player/scripts.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const out = fileURLToPath(new URL("../../../../out/event-dispatcher/", import.meta.url));
const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/**
 * A full collection once the test's job has ended: V8 keeps what a job made
 * or reached through a WeakRef alive until then.
 */
async function collect(): Promise<void> {
  await new Promise((done) => setTimeout(done, 0));
  gc();
  await new Promise((done) => setTimeout(done, 0));
}

async function setup() {
  const abc = compiler(out)(
    "WeakRoot",
    `package {
      import flash.display.Sprite;
      public class WeakRoot extends Sprite {
        public static var calls:int = 0;
        public static function staticTick(e:*):void { calls++; }
        public function tick(e:*):void { calls++; }
      }
    }`,
  );
  const s = new Scripting(await createCodegen(wasm), { print: () => {} });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "WeakRoot"), s);
  await player.start();
  const rt = s.rt;
  const call = (o: avm2.AsObject, name: string, ...args: avm2.Value[]) =>
    rt.callProperty(o, rt.publicName(name), ...args);
  const sprite = () => rt.construct(rt.classNamed("flash.display::Sprite")) as avm2.AsObject;
  const fn = (f: () => void) => rt.newFunctionObject(f, null);
  const counter = () => {
    const counted = { calls: 0 };
    return { counted, fn: fn(() => counted.calls++) };
  };
  return { s, player, rt, call, sprite, fn, counter };
}

test("a weak listener is called while its function lives, then dropped", async () => {
  const { player, call, sprite, fn } = await setup();
  const o = sprite();
  const counted = { calls: 0 };
  const listen = () =>
    call(
      o,
      "addEventListener",
      "enterFrame",
      fn(() => counted.calls++),
      false,
      0,
      true,
    );
  listen();
  player.tick();
  assert.equal(counted.calls, 1);
  assert.equal(call(o, "hasEventListener", "enterFrame"), true);

  await collect();
  player.tick();
  assert.equal(counted.calls, 1, "its function collected, the listener is heard no more");
  assert.equal(call(o, "hasEventListener", "enterFrame"), false);
  assert.equal(o.$listeners?.get("enterFrame")?.length, 0, "the dispatch dropped it");
});

test("hasEventListener and willTrigger leave out weak listeners collected", async () => {
  const { s, player, call, sprite, counter } = await setup();
  const parent = sprite();
  const child = sprite();
  call(parent, "addChild", child);
  call(player.root.object as avm2.AsObject, "addChild", parent);
  const listen = () => call(parent, "addEventListener", "click", counter().fn, false, 0, true);
  listen();
  assert.equal(call(parent, "hasEventListener", "click"), true);
  assert.equal(call(child, "willTrigger", "click"), true);

  await collect();
  assert.equal(call(parent, "hasEventListener", "click"), false);
  assert.equal(call(child, "willTrigger", "click"), false);
  // An event nothing hears now is not made, as for one with no listener.
  const event = s.rt.construct(s.rt.classNamed("flash.events::Event"), "click", true);
  assert.equal(call(child, "dispatchEvent", event), true);
});

test("a weak listener is removed by its function, and added twice stays as first added", async () => {
  const { player, call, sprite, counter, fn } = await setup();
  const removed = sprite();
  const { counted, fn: listener } = counter();
  call(removed, "addEventListener", "enterFrame", listener, false, 0, true);
  call(removed, "removeEventListener", "enterFrame", listener);
  assert.equal(call(removed, "hasEventListener", "enterFrame"), false);
  player.tick();
  assert.equal(counted.calls, 0);

  // Strong first: the weak add changes nothing, and the listener holds its function.
  const strongFirst = sprite();
  const strong = { calls: 0 };
  const weak = { calls: 0 };
  const strongThenWeak = () => {
    const f = fn(() => strong.calls++);
    call(strongFirst, "addEventListener", "enterFrame", f);
    call(strongFirst, "addEventListener", "enterFrame", f, false, 0, true);
  };
  // Weak first: the strong add at another priority changes nothing either.
  const weakFirst = sprite();
  const weakThenStrong = () => {
    const f = fn(() => weak.calls++);
    call(weakFirst, "addEventListener", "enterFrame", f, false, 0, true);
    call(weakFirst, "addEventListener", "enterFrame", f, false, 5, false);
  };
  strongThenWeak();
  weakThenStrong();
  assert.equal(strongFirst.$listeners?.get("enterFrame")?.length, 1);
  assert.equal(weakFirst.$listeners?.get("enterFrame")?.length, 1);
  player.tick();
  assert.deepEqual([strong.calls, weak.calls], [1, 1]);

  await collect();
  player.tick();
  assert.deepEqual([strong.calls, weak.calls], [2, 1]);
});

test("a frame's broadcast holds a display object with a strong listener, not one with weak ones only", async () => {
  const { player, call, sprite, counter } = await setup();
  // The listeners' functions are held here: only the broadcast could hold the sprites.
  const strongListener = counter();
  const weakListener = counter();
  const mixedListeners = [counter(), counter()];
  const make = () => {
    const strong = sprite();
    call(strong, "addEventListener", "enterFrame", strongListener.fn);
    const weak = sprite();
    call(weak, "addEventListener", "enterFrame", weakListener.fn, false, 0, true);
    // A weak listener for one event and a strong one for another: the strong one holds it.
    const mixed = sprite();
    call(mixed, "addEventListener", "enterFrame", mixedListeners[0].fn, false, 0, true);
    call(mixed, "addEventListener", "exitFrame", mixedListeners[1].fn);
    return [new WeakRef(strong), new WeakRef(weak), new WeakRef(mixed)];
  };
  const [strong, weak, mixed] = make();
  player.tick();
  assert.deepEqual(
    [strongListener.counted.calls, weakListener.counted.calls, mixedListeners[0].counted.calls],
    [1, 1, 1],
    "each hears the frame while it lives",
  );

  await collect();
  assert.ok(strong.deref(), "a strong listener's sprite is held");
  assert.ok(mixed.deref(), "a sprite with a strong listener for another frame event is held");
  assert.equal(weak.deref(), undefined, "a sprite with weak listeners only is collected");
  player.tick();
  assert.deepEqual(
    [strongListener.counted.calls, weakListener.counted.calls, mixedListeners[0].counted.calls],
    [2, 1, 2],
  );

  // Its strong listener removed, a sprite with a weak one left goes too.
  const release = () =>
    call(mixed.deref() as avm2.AsObject, "removeEventListener", "exitFrame", mixedListeners[1].fn);
  release();
  await collect();
  assert.equal(mixed.deref(), undefined);
});

test("a broadcast reaches its targets in the order they first listened, strong or weak", async () => {
  const { player, call, sprite, fn } = await setup();
  const heard: number[] = [];
  const objects = Array.from({ length: 4 }, () => sprite());
  const fns = objects.map((_, i) => fn(() => heard.push(i)));
  for (let i = 0; i < objects.length; i++) {
    call(objects[i], "addEventListener", "enterFrame", fns[i], false, 0, i % 2 === 1);
  }

  // Held strongly now, the second keeps its place, and so does the third, held weakly now;
  // the first, listening anew, goes last.
  call(
    objects[1],
    "addEventListener",
    "enterFrame",
    fn(() => {}),
  );
  const weakly = fn(() => heard.push(-2));
  call(objects[2], "addEventListener", "enterFrame", weakly, false, 0, true);
  call(objects[2], "removeEventListener", "enterFrame", fns[2]);
  call(objects[0], "removeEventListener", "enterFrame", fns[0]);
  call(objects[0], "addEventListener", "enterFrame", fns[0]);
  player.tick();
  assert.deepEqual(heard, [1, -2, 3, 0]);
});

test("a broadcast keeps its order once the places of those that left are given back", async () => {
  const { player, call, sprite, fn } = await setup();
  const heard: number[] = [];
  const objects = Array.from({ length: 200 }, () => sprite());
  const fns = objects.map((_, i) => fn(() => heard.push(i)));
  for (let i = 0; i < objects.length; i++) {
    call(objects[i], "addEventListener", "enterFrame", fns[i], false, 0, i % 3 === 0);
  }

  // Most leave, which compacts the list; those left, and one back, keep their order.
  for (let i = 0; i < 180; i++) {
    call(objects[i], "removeEventListener", "enterFrame", fns[i]);
  }

  call(objects[5], "addEventListener", "enterFrame", fns[5], false, 0, true);
  player.tick();
  assert.deepEqual(heard, [...Array.from({ length: 20 }, (_, i) => 180 + i), 5]);
});

test("a weak listener's method lives as long as its object, a static one as its class", async () => {
  const { player, rt, call, sprite } = await setup();
  const root = player.root.object as avm2.AsObject;
  const cls = rt.getProperty(root, rt.publicName("constructor")) as avm2.AsObject;
  const instance = sprite();
  const statics = sprite();
  const listen = () => {
    call(
      instance,
      "addEventListener",
      "enterFrame",
      rt.getProperty(root, rt.publicName("tick")),
      false,
      0,
      true,
    );
    call(
      statics,
      "addEventListener",
      "enterFrame",
      rt.getProperty(cls, rt.publicName("staticTick")),
      false,
      0,
      true,
    );
  };
  listen();
  player.tick();
  await collect();
  player.tick();
  assert.equal(rt.getProperty(cls, rt.publicName("calls")), 4);
  assert.equal(call(instance, "hasEventListener", "enterFrame"), true);
});

test("targets back from weak listeners in one frame keep their places", async () => {
  const { player, call, sprite, fn } = await setup();
  const heard: number[] = [];
  const objects = Array.from({ length: 6 }, () => sprite());
  const fns = objects.map((_, i) => fn(() => heard.push(i)));
  for (let i = 0; i < objects.length; i++) {
    call(objects[i], "addEventListener", "enterFrame", fns[i], false, 0, i < 3);
  }

  // The first three come back to strong after the last three listened, the second twice.
  for (const i of [2, 0, 1, 1]) {
    call(
      objects[i],
      "addEventListener",
      "enterFrame",
      fn(() => {}),
    );
  }

  player.tick();
  assert.deepEqual(heard, [0, 1, 2, 3, 4, 5]);
});
