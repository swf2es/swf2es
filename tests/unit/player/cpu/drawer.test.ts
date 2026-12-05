// The CPU drawer (@swf2es/player/cpu, the CPU rasterizer's design, #1013,
// slices 1d and 2a): BitmapData's draws of display objects on the CPU in
// node, bitmaps and bitmap fills among them, read from their stores as they
// are now; what it does not draw yet drawn as nothing and counted, its
// kernel's instance let go of once draws stop coming, as the player's
// frames tell it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import { BitmapStore, type GpuCopy } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawDisplayObject } from "../../../../packages/player/dist/bitmap/draw.js";
import { CpuDrawer, cpuDrawer } from "../../../../packages/player/dist/cpu/index.js";
import { BitmapObject } from "../../../../packages/player/dist/display/bitmapobject.js";
import { ShapeObject } from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import type { Paint } from "../../../../packages/player/dist/display/shapes.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import * as w from "../../../swf-writer.ts";

const RED = 0xffff0000;
const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** A shape of a 10 pixel square at (x, y), (2, 3) if left out, filled with `paint`. */
function square(paint: Paint = { type: "solid", color: RED }, x = 2, y = 3): ShapeObject {
  const shape = new ShapeObject(null);
  const drawing = new Drawing();
  drawing.beginFill(paint);
  drawing.drawRect(x, y, 10, 10);
  drawing.endFill();
  shape.drawing = drawing;
  return shape;
}

test("a Shape drawn into a BitmapData is drawn on the CPU and composited into the store", () => {
  const drawer = cpuDrawer();
  assert.ok(drawer instanceof CpuDrawer);
  const store = new BitmapStore(20, 20, true, 0);
  drawDisplayObject(drawer, store, square(), identity, null, "normal", null, 4);

  // Inside the square, its colour; outside, as it was; its edges on whole pixels, whole.
  const pixels = store.pixels;
  assert.equal(pixels[5 * 20 + 5], RED);
  assert.equal(pixels[3 * 20 + 2], RED);
  assert.equal(pixels[12 * 20 + 11], RED);
  assert.equal(pixels[2 * 20 + 2], 0);
  assert.equal(pixels[5 * 20 + 12], 0);
  assert.equal(pixels[0], 0);
  assert.equal(drawer.unsupported, 0);
  assert.equal(drawer.refused, 0);
  assert.ok(drawer.held);
  drawer.destroy();
  assert.ok(!drawer.held);
});

test("its snapshot is premultiplied ARGB, and it never draws into a store itself", () => {
  const drawer = cpuDrawer();
  const pixels = drawer.snapshot(square({ type: "solid", color: 0x80ff0000 }), identity, 4, 4, 1);
  assert.equal(pixels.length, 16);
  // Half red, premultiplied: as the GPU's blend unit rounds 255 * 128 / 255.
  assert.equal(pixels[3 * 4 + 3], 0x80800000);
  assert.equal(pixels[0], 0);

  const store = new BitmapStore(4, 4, true, 0);
  assert.equal(drawer.drawInto(store, square(), identity, 0, 0, 4, 4, 1), false);
  assert.equal(drawer.displayDraws, false);
  assert.equal(store.pixels[3 * 4 + 3], 0);
  drawer.destroy();
});

test("what the CPU backend does not draw yet is drawn as nothing and counted", () => {
  const drawer = cpuDrawer();
  const gradient: Paint = {
    type: "gradient",
    radial: false,
    focal: 0,
    stops: [
      { ratio: 0, color: RED },
      { ratio: 255, color: 0xff0000ff },
    ],
    spread: 0,
    linearRgb: false,
    matrix: { a: 0.01, b: 0, c: 0, d: 0.01, tx: 7, ty: 8 },
  };
  const store = new BitmapStore(20, 20, true, 0xff00ff00);
  drawDisplayObject(drawer, store, square(gradient), identity, null, "normal", null, 4);
  assert.ok(store.pixels.every((p) => p === 0xff00ff00));
  assert.equal(drawer.unsupported, 1);
  assert.equal(drawer.refused, 0);

  // A draw it supports after it is drawn, and not counted.
  drawDisplayObject(drawer, store, square(), identity, null, "normal", null, 4);
  assert.equal(store.pixels[5 * 20 + 5], RED);
  assert.equal(drawer.unsupported, 1);
  drawer.destroy();
});

const BLUE = 0xff0000ff;
const GREEN = 0xff00ff00;

/** A 2 by 2 store: red and blue above, green and half-transparent white below. */
function quarters(): BitmapStore {
  const store = new BitmapStore(2, 2, true, 0);
  store.pixels.set([RED, BLUE, GREEN, 0x80808080]);
  return store;
}

test("a Bitmap and a bitmap fill are drawn from their stores' pixels", () => {
  const drawer = cpuDrawer();
  const source = quarters();
  const into = new BitmapStore(4, 4, true, 0);
  // A texel a pixel, a pixel right and down.
  const moved = { ...identity, tx: 1, ty: 1 };
  drawDisplayObject(drawer, into, new BitmapObject(source), moved, null, "normal", null, 4);
  assert.deepEqual(Array.from(into.pixels.subarray(4, 12)), [
    ...[0, RED, BLUE, 0],
    ...[0, GREEN, 0x80808080, 0],
  ]);

  // Twice as large, unsmoothed: each texel four pixels. Then a fill of it, repeated over a
  // square from (2, 3): the texture's corner is the shape's origin, so the square begins
  // at the texture's first column and second row.
  const twice = new BitmapStore(4, 4, true, 0);
  const doubled = { ...identity, a: 2, d: 2 };
  drawDisplayObject(drawer, twice, new BitmapObject(source), doubled, null, "normal", null, 4);
  assert.deepEqual(Array.from(twice.pixels.subarray(0, 4)), [RED, RED, BLUE, BLUE]);
  assert.deepEqual(Array.from(twice.pixels.subarray(8, 12)), [
    GREEN,
    GREEN,
    0x80808080,
    0x80808080,
  ]);
  const tiled = new BitmapStore(6, 6, true, 0);
  const fill: Paint = {
    type: "image",
    image: source,
    matrix: identity,
    repeat: true,
    smooth: false,
  };
  drawDisplayObject(drawer, tiled, square(fill), identity, null, "normal", null, 4);
  const half = 0x80808080;
  assert.deepEqual(Array.from(tiled.pixels.subarray(18, 24)), [0, 0, GREEN, half, GREEN, half]);
  assert.deepEqual(Array.from(tiled.pixels.subarray(24, 30)), [0, 0, RED, BLUE, RED, BLUE]);
  assert.deepEqual(Array.from(tiled.pixels.subarray(0, 18)), new Array(18).fill(0));

  // A store still the one colour it was made of is a texture of no pixels.
  const plain = new BitmapStore(3, 3, false, 0x336699);
  const over = new BitmapStore(3, 3, true, 0);
  drawDisplayObject(drawer, over, new BitmapObject(plain), identity, null, "normal", null, 4);
  assert.ok(over.pixels.every((pixel) => pixel === 0xff336699));
  assert.equal(drawer.unsupported, 0);
  assert.equal(drawer.refused, 0);
  drawer.destroy();
});

test("a store's pixels changed since it was drawn are the next draw's", () => {
  const drawer = cpuDrawer();
  const source = quarters();
  const bitmap = new BitmapObject(source);
  const draw = () => {
    const into = new BitmapStore(2, 2, true, 0);
    drawDisplayObject(drawer, into, bitmap, identity, null, "normal", null, 4);
    return Array.from(into.pixels);
  };
  assert.deepEqual(draw(), [RED, BLUE, GREEN, 0x80808080]);
  source.setPixel32(0, 0, BLUE);
  assert.deepEqual(draw(), [BLUE, BLUE, GREEN, 0x80808080]);
  source.fillRect({ x: 0, y: 0, width: 2, height: 2 }, GREEN);
  assert.deepEqual(draw(), [GREEN, GREEN, GREEN, GREEN]);
  drawer.destroy();
});

test("a store a GPU's draw left newest on the GPU is read back for the CPU's draw of it", () => {
  // As under the page's ?drawer=check, where the GPU's drawer draws into a store's texture and
  // leaves the pixels there (drawnOnGpu), and the CPU's drawer, a view of its own, next draws
  // an object that shows that store: its texture is made of the store's texels, which the
  // store reads back from the GPU's copy, once for each draw into it.
  const drawer = cpuDrawer();
  const source = quarters();
  const bitmap = new BitmapObject(source);
  const draw = () => {
    const into = new BitmapStore(2, 2, true, 0);
    drawDisplayObject(drawer, into, bitmap, identity, null, "normal", null, 4);
    return Array.from(into.pixels);
  };
  assert.deepEqual(draw(), [RED, BLUE, GREEN, 0x80808080]);

  let reads = 0;
  let onGpu = Uint32Array.of(GREEN, GREEN, BLUE, BLUE);
  const copy: GpuCopy = {
    version: 0,
    read: () => {
      reads++;
      return onGpu.slice();
    },
    copy: () => false,
    fill: () => false,
    destroy: () => {},
  };
  source.drawnOnGpu(copy);
  assert.ok(source.newerOnGpu);
  assert.deepEqual(draw(), [GREEN, GREEN, BLUE, BLUE]);
  assert.equal(reads, 1);
  assert.ok(!source.newerOnGpu);
  // Drawn again with nothing drawn into it since, it is not read again.
  assert.deepEqual(draw(), [GREEN, GREEN, BLUE, BLUE]);
  assert.equal(reads, 1);

  onGpu = Uint32Array.of(RED, RED, RED, RED);
  source.drawnOnGpu(copy);
  assert.deepEqual(draw(), [RED, RED, RED, RED]);
  assert.equal(reads, 2);
  assert.equal(drawer.unsupported, 0);
  drawer.destroy();
});

test("a texture limit below the draw's samples takes fewer, as on a GPU", () => {
  assert.throws(() => cpuDrawer({ textureLimit: 40000 }), RangeError);
  const fine = cpuDrawer();
  const coarse = cpuDrawer({ textureLimit: 20 });
  const shape = square(undefined, 2.3, 3.6);
  // 20 pixels at 4 samples a side is past 20, at 1 not: drawn at 1, its edges not averaged.
  const a = fine.snapshot(shape, identity, 20, 20, 4);
  const b = coarse.snapshot(shape, identity, 20, 20, 4);
  const c = fine.snapshot(shape, identity, 20, 20, 1);
  assert.notDeepEqual(a, b);
  assert.deepEqual(b, c);
  assert.equal(coarse.refused, 0);

  // Past it even at a sample a pixel: drawn as nothing, as on a GPU, and counted as refused.
  const store = new BitmapStore(30, 10, true, 0xff00ff00);
  const wide = { a: 2.5, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  drawDisplayObject(coarse, store, square(), wide, null, "normal", null, 4);
  assert.ok(store.pixels.every((p) => p === 0xff00ff00));
  assert.deepEqual(Array.from(new Set(coarse.snapshot(shape, identity, 21, 4, 1))), [0]);
  assert.equal(coarse.refused, 2);
  assert.equal(coarse.unsupported, 0);
  fine.destroy();
  coarse.destroy();
});

const codegen = await createCodegen(
  await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  ),
);

/** A 20 pixel red square, shape 1. */
const redSquare = w.shape({
  id: 1,
  bounds: [0, 400, 0, 400],
  fills: [0xff0000],
  paths: [
    {
      fill1: 1,
      commands: [{ move: [0, 0] }, { line: [400, 0] }, { line: [400, 400] }, { line: [0, 400] }],
    },
  ],
});

/**
 * An AVM1 SWF 8 whose root places `a`, a clip of the red square, at (10,
 * 5) and runs `source` on its first frame, played with a CPU drawer as
 * AVM1's: what it traced, the drawer, the player, and how many frames the
 * player told the drawer of.
 */
async function avm1Play(source: string) {
  const swf = w.swf({
    version: 8,
    width: 40,
    height: 30,
    frameCount: 1,
    tags: [
      redSquare,
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 2, name: "a", matrix: { tx: 200, ty: 100 } }),
      w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const errors: unknown[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
  });
  const player = new Player(swf, null, avm1);
  const drawer = cpuDrawer();
  const told = { frames: 0 };
  const frame = drawer.frame.bind(drawer);
  drawer.frame = () => {
    told.frames++;
    frame();
  };
  avm1.drawer = drawer;
  await player.start();
  assert.deepEqual(errors, []);
  return { lines, drawer, player, told };
}

// In decimal: AVM1's toString(16) casts to int.
const px = `function px(b, x, y) { var p = b.getPixel32(x, y); return p < 0 ? p + 4294967296 : p; }
var b = new flash.display.BitmapData(40, 30, true, 0);
`;

test("AVM1's BitmapData.draw draws through the same drawer", async () => {
  const { lines, drawer, player } = await avm1Play(`${px}b.draw(this);
trace(px(b, 15, 10) + " " + px(b, 5, 5) + " " + px(b, 30, 10));`);
  assert.deepEqual(lines, [`${RED} 0 0`]);
  assert.equal(drawer.unsupported, 0);
  player.destroy();
  drawer.destroy();
});

test("a draw in a blend mode is drawn as nothing, and counted", async () => {
  const { lines, drawer, player } = await avm1Play(`${px}a.blendMode = "multiply";
b.draw(this); trace(px(b, 15, 10));`);
  assert.deepEqual(lines, ["0"]);
  assert.equal(drawer.unsupported, 1);
  player.destroy();
  drawer.destroy();
});

test("device text, with no canvas in node, is left out, the rest drawn, and counted", async () => {
  const { lines, drawer, player } = await avm1Play(`${px}this.createTextField("t", 5, 0, 0, 40, 20);
t.text = "WWWW"; b.draw(t); trace(px(b, 2, 5));
b.draw(this); trace(px(b, 15, 10));`);
  assert.deepEqual(lines, ["0", `${RED}`]);
  assert.equal(drawer.unsupported, 2);
  player.destroy();
  drawer.destroy();
});

test("the player tells the drawer its frames; idle, its kernel's instance goes", async () => {
  const { player, drawer, told } = await avm1Play(`${px}b.draw(this);`);
  assert.ok(drawer.held);
  const before = told.frames;
  player.tick();
  assert.equal(told.frames, before + 1);

  // Kept while frames with no draw are few, let go of after 120 of them.
  for (let i = 0; i < 100; i++) {
    player.tick();
  }

  assert.ok(drawer.held);
  for (let i = 0; i < 30; i++) {
    player.tick();
  }

  assert.ok(!drawer.held);

  // The next draw makes another, the registries having let go of what no draw used meanwhile.
  const again = drawer.snapshot(player.root, identity, 40, 30, 4);
  assert.equal(again[10 * 40 + 15], RED);
  assert.ok(drawer.held);
  player.destroy();
  drawer.destroy();
});
