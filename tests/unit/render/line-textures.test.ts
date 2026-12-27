// Line textures (Textures.addLine): ramps kept as lines of one texture, drawn on their line by
// their row, and sharing one of the fill program's units.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RAMP_BYTES,
  RAMP_COLORS,
  RAMP_COUNT,
  RAMP_RATIOS,
  rampOf,
} from "../../../packages/render/dist/ramps.js";
import { RADIAL, RADIAL_LEAST_STEP, ROW_FLOATS, Rows } from "../../../packages/render/dist/rows.js";
import { LINE_TEXELS, Textures } from "../../../packages/render/dist/textures.js";
import { Draws } from "../../../packages/render/dist/webgl/draws.js";
import { GpuTextures } from "../../../packages/render/dist/webgl/gpu-textures.js";
import { FILL_TEXTURES } from "../../../packages/render/dist/webgl/programs.js";

/** As many lines as the lines' texture has room for at most. */
const LINES_MOST = 2048;

const ramp = () => new Uint8Array(LINE_TEXELS * 4);

test("a line texture is a ramp on a line of its own, 256 by 1, and a texture added is on none", () => {
  const textures = new Textures();
  const a = textures.addLine(ramp());
  const b = textures.addLine(ramp());
  const own = textures.add(2, 2, new Uint8Array(16));
  assert.ok(a && b);
  assert.equal(textures.lineOf(a.id), 0);
  assert.equal(textures.lineOf(b.id), 1);
  assert.equal(textures.lineOf(own.id), -1);
  assert.equal(textures.get(a.id)?.width, LINE_TEXELS);
  assert.equal(textures.get(a.id)?.height, 1);
  assert.equal(textures.lines, 2);
});

test("lines run out at the lines' texture's height, and one let go of is given again", () => {
  const textures = new Textures();
  const handles = Array.from({ length: LINES_MOST }, () => textures.addLine(ramp()));
  assert.ok(handles.every((h) => h !== null));
  assert.equal(textures.addLine(ramp()), null);

  const freed = handles[100];
  assert.ok(freed);
  const line = textures.lineOf(freed.id);
  textures.remove(freed.id);
  const again = textures.addLine(ramp());
  assert.ok(again);
  assert.equal(textures.lineOf(again.id), line);
  assert.equal(textures.lines, LINES_MOST);
});

test("a lost context lets every line go, to be given again from the first free", () => {
  const textures = new Textures();
  for (let i = 0; i < 5; i++) {
    textures.addLine(ramp());
  }

  textures.lost();
  const lines = Array.from({ length: 5 }, () => {
    const h = textures.addLine(ramp());
    assert.ok(h);
    return textures.lineOf(h.id);
  });
  assert.deepEqual([...lines].sort(), [0, 1, 2, 3, 4]);
  assert.ok(textures.addLine(ramp()));
});

test("a row's line is read on its centre, and a row made anew reads none", () => {
  const rows = new Rows();
  const places = Float64Array.of(1, 0, 0, 1, 0, 0);
  const row = rows.addPlaced(places, 0, null);
  rows.line(row, 7);
  assert.equal(rows.data[row * ROW_FLOATS + 6], 7.5);

  const next = rows.addPlaced(places, 0, null);
  assert.equal(rows.data[next * ROW_FLOATS + 6], 0);
});

test("a radial gradient's row carries its focal point past RADIAL and its least entry, any other row 0 there", () => {
  const rows = new Rows();
  const places = Float64Array.of(1, 0, 0, 1, 0, 0);
  const row = rows.addPlaced(places, 0, null);
  rows.radial(row, -0.5);
  assert.equal(rows.data[row * ROW_FLOATS + 7], RADIAL - 0.5);
  assert.ok(RADIAL - 1 > 0);
  // Read no lower than entry 8, past every focal point's span.
  rows.radial(row, 1, 8);
  assert.equal(rows.data[row * ROW_FLOATS + 7], RADIAL + 1 + 8 * RADIAL_LEAST_STEP);
  assert.ok(RADIAL + 1 < RADIAL - 1 + RADIAL_LEAST_STEP);

  const next = rows.addPlaced(places, 0, null);
  assert.equal(rows.data[next * ROW_FLOATS + 7], 0);
});

test("a gradient read elsewhere says so by its row's signs, a radial one how far in the next", () => {
  const rows = new Rows();
  const places = Float64Array.of(1, 0, 0, 1, 0, 0);
  const by = Float64Array.of(-3.5, 0.25);
  const linear = rows.addPlaced(places, 0, null);
  rows.lineFrom(linear, 7, by);
  assert.deepEqual(Array.from(rows.data.subarray(6, 8)), [-7.5, -3.5]);

  // As the store grows, the row it is said in is taken in the grown one.
  while (rows.count * ROW_FLOATS < rows.data.length - ROW_FLOATS) {
    rows.addPlaced(places, 0, null);
  }

  const radial = rows.addPlaced(places, 0, null);
  rows.radial(radial, 0.5, 8);
  const at = radial * ROW_FLOATS;
  const held = rows.data[at + 7];
  rows.radialFrom(by);
  assert.equal(rows.count, radial + 2);
  assert.equal(rows.data[at + 7], -held);
  assert.deepEqual(Array.from(rows.data.subarray(at + ROW_FLOATS, at + 2 * ROW_FLOATS)), [
    -3.5,
    0.25,
    ...new Array(14).fill(0),
  ]);

  // One read at its texels takes as many rows, so that those after it keep their numbers.
  const still = rows.addPlaced(places, 0, null);
  rows.radial(still, 0.5, 8);
  rows.radialFrom(null);
  assert.equal(rows.count, still + 2);
  assert.equal(rows.data[still * ROW_FLOATS + 7], held);
  assert.deepEqual(
    Array.from(rows.data.subarray((still + 1) * ROW_FLOATS, (still + 2) * ROW_FLOATS)),
    new Array(16).fill(0),
  );
});

test("the backend keeps the lines in one texture, which every line's id names and none deletes", () => {
  const created: object[] = [];
  const deleted: object[] = [];
  const uploads: { call: string; height: number; offset: number }[] = [];
  const gl = {
    TEXTURE_2D: 1,
    RGBA8: 2,
    RGBA: 3,
    UNSIGNED_BYTE: 4,
    createTexture: () => {
      const t = {};
      created.push(t);
      return t;
    },
    deleteTexture: (t: object) => deleted.push(t),
    texImage2D: (...args: unknown[]) =>
      uploads.push({ call: "image", height: args[4] as number, offset: 0 }),
    texSubImage2D: (...args: unknown[]) =>
      uploads.push({ call: "sub", height: args[5] as number, offset: args[9] as number }),
  } as unknown as ConstructorParameters<typeof GpuTextures>[0];
  const state = {
    bindTexture() {},
    activeTexture() {},
    dropTexture() {},
  } as unknown as ConstructorParameters<typeof GpuTextures>[1];
  const gpu = new GpuTextures(gl, state);
  const textures = new Textures();
  const a = textures.addLine(ramp());
  const b = textures.addLine(ramp());
  assert.ok(a && b);
  const before = created.length;
  gpu.uploadTextures(textures, () => {});
  // The lines' texture made once, with room for 32 lines, uploaded whole.
  assert.equal(created.length, before + 1);
  assert.equal(gpu.textures[a.id], gpu.textures[b.id]);
  assert.deepEqual(uploads, [{ call: "image", height: 32, offset: 0 }]);

  // One line set again: its line alone, from its offset.
  uploads.length = 0;
  textures.set(b.id, LINE_TEXELS, 1, ramp());
  gpu.uploadTextures(textures, () => {});
  assert.deepEqual(uploads, [{ call: "sub", height: 1, offset: LINE_TEXELS * 4 }]);

  // A line let go of leaves the texture to the others.
  textures.remove(a.id);
  gpu.uploadTextures(textures, () => {});
  assert.ok(!deleted.includes(gpu.textures[b.id] as object));
});

test("a frame's few ramps are spanned into the lines' bytes, its many marked to be built on the GPU", () => {
  const uploaded: Uint8Array[] = [];
  const gl = {
    TEXTURE_2D: 1,
    RGBA8: 2,
    RGBA: 3,
    UNSIGNED_BYTE: 4,
    createTexture: () => ({}),
    deleteTexture() {},
    texImage2D: (...args: unknown[]) => uploaded.push((args[8] as Uint8Array).slice()),
    texSubImage2D() {},
  } as unknown as ConstructorParameters<typeof GpuTextures>[0];
  const state = {
    bindTexture() {},
    activeTexture() {},
    dropTexture() {},
  } as unknown as ConstructorParameters<typeof GpuTextures>[1];
  // Red to blue over the ramp, opaque.
  const record = new Uint8Array(RAMP_BYTES);
  record[RAMP_COUNT] = 2;
  record[RAMP_RATIOS + 1] = 255;
  record.set([255, 0, 0, 255, 0, 0, 255, 255], RAMP_COLORS);
  const expected = new Uint8Array(rampOf(record, new Uint32Array(LINE_TEXELS), true).buffer);

  const gpu = new GpuTextures(gl, state);
  const textures = new Textures();
  const few = Array.from({ length: 15 }, () => textures.addRamp(record));
  gpu.uploadTextures(textures, () => {});
  assert.equal(gpu.builds.length, 0);
  const line = textures.lineOf((few[3] as { id: number }).id);
  const bytes = uploaded[0] as Uint8Array;
  assert.deepEqual(bytes.subarray(line * LINE_TEXELS * 4, (line + 1) * LINE_TEXELS * 4), expected);

  for (let i = 0; i < 16; i++) {
    textures.addRamp(record);
  }

  gpu.uploadTextures(textures, () => {});
  assert.equal(gpu.builds.length, 16);
});

test("lines built on the GPU that a frame's few ramps upload over are built again", () => {
  const uploads: { call: string; from: number; height: number }[] = [];
  const gl = {
    TEXTURE_2D: 1,
    RGBA8: 2,
    RGBA: 3,
    UNSIGNED_BYTE: 4,
    createTexture: () => ({}),
    deleteTexture() {},
    texImage2D: (...args: unknown[]) =>
      uploads.push({ call: "image", from: 0, height: args[4] as number }),
    texSubImage2D: (...args: unknown[]) =>
      uploads.push({ call: "sub", from: args[3] as number, height: args[5] as number }),
  } as unknown as ConstructorParameters<typeof GpuTextures>[0];
  const state = {
    bindTexture() {},
    activeTexture() {},
    dropTexture() {},
  } as unknown as ConstructorParameters<typeof GpuTextures>[1];
  const record = new Uint8Array(RAMP_BYTES);
  record[RAMP_COUNT] = 2;
  record[RAMP_RATIOS + 1] = 255;
  record.set([255, 0, 0, 255, 0, 0, 255, 255], RAMP_COLORS);
  const other = record.slice();
  other.set([0, 255, 0, 255], RAMP_COLORS);
  const sorted = (lines: number[]) => [...lines].sort((a, b) => a - b);

  const gpu = new GpuTextures(gl, state);
  const textures = new Textures();
  const ids = Array.from({ length: 16 }, () => (textures.addRamp(record) as { id: number }).id);
  gpu.uploadTextures(textures, () => {});
  assert.deepEqual(
    sorted(gpu.builds),
    Array.from({ length: 16 }, (_, i) => i),
  );
  gpu.builtAll();

  // Lines 0 and 15 spanned on the CPU, uploaded with the 14 between, whose bytes are none.
  uploads.length = 0;
  textures.refill(ids[0] as number, LINE_TEXELS, 1, other.slice());
  textures.refill(ids[15] as number, LINE_TEXELS, 1, other.slice());
  gpu.uploadTextures(textures, () => {});
  assert.deepEqual(uploads, [{ call: "sub", from: 0, height: 16 }]);
  assert.deepEqual(
    sorted(gpu.builds),
    Array.from({ length: 14 }, (_, i) => i + 1),
  );
  // The records kept, line 0's the new one.
  assert.deepEqual(gpu.rampRecords.subarray(0, RAMP_BYTES), other);
  assert.deepEqual(gpu.rampRecords.subarray(3 * RAMP_BYTES, 4 * RAMP_BYTES), record);
  gpu.builtAll();

  // The lines' texture grown past 32 lines by lines of bytes: uploaded whole, the 14 built again,
  // their records kept.
  uploads.length = 0;
  for (let i = 0; i < 17; i++) {
    textures.addLine(ramp());
  }

  gpu.uploadTextures(textures, () => {});
  assert.equal(gpu.lineRoom, 64);
  assert.deepEqual(uploads, [{ call: "image", from: 0, height: 64 }]);
  assert.deepEqual(
    sorted(gpu.builds),
    Array.from({ length: 14 }, (_, i) => i + 1),
  );
  assert.deepEqual(gpu.rampRecords.subarray(3 * RAMP_BYTES, 4 * RAMP_BYTES), record);
});

test("line textures share one of the fill program's units, so that they never end a run", () => {
  // The run's slots alone: what runSlot reads and writes.
  const lines = {};
  const textures: (object | null)[] = [];
  const draws = Object.assign(Object.create(Draws.prototype), {
    gpu: { textures },
    runUnits: 0,
    unitNext: 0,
    unitIds: new Int32Array(FILL_TEXTURES).fill(-1),
    unitSampling: new Int32Array(FILL_TEXTURES),
  }) as { runSlot(id: number, sampling: number): number };
  // Ids 0 to 99 lines, 100 on textures of their own.
  for (let id = 0; id < 100; id++) {
    textures[id] = lines;
  }

  for (let id = 100; id < 100 + FILL_TEXTURES; id++) {
    textures[id] = {};
  }

  const lineSlot = draws.runSlot(0, 0);
  assert.ok(lineSlot > 0);
  for (let id = 1; id < 100; id++) {
    assert.equal(draws.runSlot(id, 0), lineSlot);
  }

  // The other units still free for textures of their own, past them the run ends.
  for (let id = 100; id < 100 + FILL_TEXTURES - 1; id++) {
    assert.ok(draws.runSlot(id, 0) > 0);
  }

  assert.equal(draws.runSlot(100 + FILL_TEXTURES - 1, 0), 0);
  // A line sampled another way, as another spread wraps it, takes a unit of its own.
  assert.equal(draws.runSlot(5, 1), 0);
});
