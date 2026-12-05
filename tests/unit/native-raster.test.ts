// Triangles rasterized by the render module's raster kernel (raster.zig,
// through raster-kernel.ts): what a draw is, by cases small enough to read;
// tests/fuzz/raster.ts holds random ones to the rule, and
// tests/player/raster-kernel.ts to the GPU.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RASTER_SNAP, RasterKernel, type RasterTarget } from "@swf2es/native/render";

const WHITE = 0xffffffff;

function target(width: number, height: number, samples = 1, clear = 0): RasterTarget {
  return { width, height, samples, view: [2 / width, 2 / height, -1, -1], unit: 1, clear };
}

function row(): Float32Array {
  const floats = new Float32Array(16);
  floats[0] = 1;
  floats[3] = 1;
  floats.fill(1, 8, 12);

  return floats;
}

/** A rectangle as two triangles, which share its diagonal. */
function rectangle(x0: number, y0: number, x1: number, y1: number) {
  return {
    positions: Float32Array.of(x0, y0, x1, y0, x1, y1, x0, y1),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
  };
}

interface Drawn {
  positions: Float32Array;
  indices: Uint32Array;
  colors?: Uint32Array;
  row?: Float32Array;
  flags?: number;
}

function draw(kernel: RasterKernel, into: RasterTarget, fills: Drawn[]): number[] {
  const out = new Uint32Array(into.width * into.height);
  kernel.begin(into);
  for (const fill of fills) {
    const colors = fill.colors ?? new Uint32Array(fill.positions.length / 2).fill(WHITE);
    kernel.fill(fill.positions, colors, fill.indices, fill.row ?? row(), 0, fill.flags ?? 0);
  }

  assert.ok(kernel.finish(out));

  return Array.from(out);
}

test("a sample on a left or a top edge is covered, on a right or a bottom edge not", () => {
  // Edges through samples' centres: two triangles, and their shared diagonal's samples once.
  const kernel = new RasterKernel();
  const o = WHITE;
  assert.deepEqual(draw(kernel, target(4, 4), [rectangle(0.5, 0.5, 2.5, 2.5)]), [
    ...[o, o, 0, 0],
    ...[o, o, 0, 0],
    ...[0, 0, 0, 0],
    ...[0, 0, 0, 0],
  ]);

  const half = { ...rectangle(0, 0, 4, 4), colors: new Uint32Array(4).fill(0x80ffffff) };
  assert.deepEqual(draw(kernel, target(4, 4), [half]), new Array(16).fill(0x80808080));
});

test("samples lie on a grid of 1, 2 or 4 a side of a pixel, and are halved a half up", () => {
  // A pixel's left 0.3: its centre is past it; of 2 samples a side the left ones are within,
  // two of four at 255, 127.5, up; of 4 a side the leftmost, which halve to 128, then to 64.
  const kernel = new RasterKernel();
  const strip = rectangle(0, 0, 0.3, 1);
  assert.deepEqual(draw(kernel, target(1, 1, 1), [strip]), [0]);
  assert.deepEqual(draw(kernel, target(1, 1, 2), [strip]), [0x80808080]);
  assert.deepEqual(draw(kernel, target(1, 1, 4), [strip]), [0x40404040]);
});

test("a vertex lies on a 16th of a sample, or on a 256th, and snapped on a quarter of a pixel", () => {
  // 0.53 of a pixel is 8.48 16ths, 8 of them: the centre, which a left edge takes; at 256ths
  // it is past the centre.
  const edge = rectangle(0.53, 0, 2, 1);
  assert.deepEqual(draw(new RasterKernel(), target(2, 1), [edge]), [WHITE, WHITE]);
  assert.deepEqual(draw(new RasterKernel({ subpixelBits: 8 }), target(2, 1), [edge]), [0, WHITE]);

  // 0.625 is two and a half quarters, snapped to two, the even one: the centre. 0.875 is 1.
  const kernel = new RasterKernel();
  const snapped = (x: number, flags: number) =>
    draw(kernel, target(2, 1), [{ ...rectangle(x, 0, 2, 1), flags }]);
  assert.deepEqual(snapped(0.625, 0), [0, WHITE]);
  assert.deepEqual(snapped(0.625, RASTER_SNAP), [WHITE, WHITE]);
  assert.deepEqual(snapped(0.375, RASTER_SNAP), [WHITE, WHITE]);
  assert.deepEqual(snapped(0.875, RASTER_SNAP), [0, WHITE]);
});

test("a row places and colours its fill, and colours run between a triangle's vertices", () => {
  // Twice as large and moved by 1; red doubled past 1, alpha a quarter, blue's offset below 0.
  const kernel = new RasterKernel();
  const floats = new Float32Array(32);
  floats.set(row(), 16);
  floats[16] = 2;
  floats[19] = 2;
  floats[20] = 1;
  floats[24] = 2;
  floats[27] = 0.25;
  floats[30] = -1;
  const out = new Uint32Array(4);
  kernel.begin(target(4, 1));
  const unit = rectangle(0, 0, 1, 1);
  // Red 200, green 100, blue 50, opaque: red lowest. The second row of the floats.
  kernel.fill(unit.positions, new Uint32Array(4).fill(0xff3264c8), unit.indices, floats, 1, 0);
  assert.ok(kernel.finish(out));
  // Alpha 63.75 is 64, and so red, 1 times it; green 100 of 255 times it is 25.
  assert.deepEqual(Array.from(out), [0, 0x40401900, 0x40401900, 0]);

  // Red from 0 at the left to 255 at the right: each sample its centre's share, to a level.
  const ramp = {
    ...rectangle(0, 0, 8, 2),
    colors: Uint32Array.of(0xff000000, 0xff0000ff, 0xff0000ff, 0xff000000),
  };
  draw(kernel, target(8, 2), [ramp]).forEach((pixel, i) => {
    assert.equal(pixel >>> 24, 255);
    assert.ok(Math.abs(((pixel >> 16) & 0xff) - (((i % 8) + 0.5) / 8) * 255) <= 1, `sample ${i}`);
  });
});

test("fills are drawn in the order named, the source not yet rounded over what is there", () => {
  // Red 78 at alpha 128 over opaque red 1: 39.15 and 0.50, 40 together, where a rounded
  // source, 39, over it would stay 39. Then over a clear colour.
  const kernel = new RasterKernel();
  const under = { ...rectangle(0, 0, 1, 1), colors: new Uint32Array(4).fill(0xff000001) };
  const over = { ...rectangle(0, 0, 2, 1), colors: new Uint32Array(4).fill(0x8000004e) };
  assert.deepEqual(draw(kernel, target(2, 1), [under, over]), [0xff280000, 0x80270000]);
  assert.deepEqual(draw(kernel, target(2, 1, 1, 0xff010000), [over]), [0xff280000, 0xff280000]);
});

test("the fills' arrays are read when the draw is finished, and none is kept", () => {
  const kernel = new RasterKernel();
  const fill = rectangle(0, 0, 1, 1);
  const out = new Uint32Array(2);
  kernel.begin(target(2, 1));
  kernel.fill(fill.positions, new Uint32Array(4).fill(WHITE), fill.indices, row(), 0, 0);
  fill.positions.set(rectangle(1, 0, 2, 1).positions);
  assert.ok(kernel.finish(out));
  assert.deepEqual(Array.from(out), [0, WHITE]);

  // A draw of no fills is its clear colour: the last one's are gone.
  kernel.begin(target(2, 1, 1, 0x11223344));
  assert.ok(kernel.finish(out));
  assert.deepEqual(Array.from(out), [0x11223344, 0x11223344]);
});

test("what is no draw is refused, and its pixels left as they were", () => {
  const kernel = new RasterKernel();
  const fill = rectangle(0, 0, 1, 1);
  const colors = new Uint32Array(4).fill(WHITE);
  const out = new Uint32Array(4).fill(7);
  // Two rows, so that half a row lies within them.
  const rows = new Float32Array(32);
  rows.set(row());
  rows.set(row(), 16);
  const attempt = (into: RasterTarget, positions = fill.positions, at = 0, flags = 0) => {
    kernel.begin(into);
    kernel.fill(positions, colors, fill.indices, rows, at, flags);

    return kernel.finish(out);
  };
  assert.ok(!attempt(target(2, 2, 3)), "three samples a side");
  assert.ok(!attempt(target(0, 2)), "no width");
  assert.ok(!attempt(target(1.5, 2)), "half a pixel");
  assert.ok(!attempt(target(4, 2)), "more pixels than the array holds");
  assert.ok(!attempt(target(2, 2), new Float32Array(6)), "positions for three of four vertices");
  assert.ok(!attempt(target(2, 2, 2.5)), "two and a half samples a side");
  assert.ok(!attempt(target(2, 2), fill.positions, 2), "a row past the rows");
  assert.ok(!attempt(target(2, 2), fill.positions, 0.5), "half a row");
  assert.ok(!attempt(target(2, 2), fill.positions, 0, 2), "a flag that is none");
  assert.deepEqual(Array.from(out), [7, 7, 7, 7]);

  // Numbers that are none, and indices past the vertices, draw nothing and are no trap.
  const odd = Float32Array.of(0, 0, Number.NaN, 0, 2, 2, Infinity, 2);
  kernel.begin(target(2, 2));
  kernel.fill(odd, colors, Uint32Array.of(0, 1, 2, 0, 2, 3, 0, 9, 2, 1), row(), 0, 0);
  assert.ok(kernel.finish(out));
  assert.deepEqual(Array.from(out), [0, 0, 0, 0]);
  assert.ok(kernel.held);
});

test("an instance grown past what it keeps is let go of at the next draw far smaller", () => {
  const kernel = new RasterKernel();
  assert.equal(kernel.capacity, 0);
  assert.equal(draw(kernel, target(2400, 2400), [rectangle(0, 0, 2400, 1200)])[0], WHITE);
  const grown = kernel.capacity;
  assert.ok(grown > 16 << 20, `${grown} bytes for 5.76 million pixels`);

  // Another as large keeps it, the same instance: its memory is not grown again.
  const instance = Reflect.get(kernel, "wasm");
  assert.equal(draw(kernel, target(2400, 2400), [rectangle(0, 0, 2400, 1200)])[0], WHITE);
  assert.equal(Reflect.get(kernel, "wasm"), instance);
  assert.equal(kernel.capacity, grown);

  assert.deepEqual(draw(kernel, target(1, 1), [rectangle(0, 0, 1, 1)]), [WHITE]);
  assert.ok(kernel.capacity < grown, `${kernel.capacity} bytes kept of ${grown}`);

  kernel.release();
  assert.ok(!kernel.held);
  assert.deepEqual(draw(kernel, target(1, 1), [rectangle(0, 0, 1, 1)]), [WHITE]);
});

test("draws just under what an instance keeps keep one instance", () => {
  // 2000 by 2000 pixels are 15.3 MiB, which the module's own memory takes past 16: each such
  // draw would else let go of the instance the one before grew.
  const kernel = new RasterKernel();
  draw(kernel, target(2000, 2000), [rectangle(0, 0, 2000, 2000)]);
  assert.ok(kernel.capacity > 16 << 20, `${kernel.capacity} bytes`);
  const instance = Reflect.get(kernel, "wasm");
  for (let k = 0; k < 3; k++) {
    assert.equal(draw(kernel, target(2000, 2000), [rectangle(0, 0, 2000, 2000)])[0], WHITE);
    assert.equal(Reflect.get(kernel, "wasm"), instance, `draw ${k}`);
  }
});
