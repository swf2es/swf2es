import assert from "node:assert/strict";
import { test } from "node:test";
import { Textures } from "../../../../packages/render/dist/textures.js";
import { GpuTextures } from "../../../../packages/render/dist/webgl/gpu-textures.js";

interface Call {
  method: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The first byte sent, and the texels from one row's to the next's, 0 for as many as are sent. */
  firstByte: number;
  rowLength: number;
}

test("texture updates in part upload that alone and fall back to whole uploads after resize or context loss", () => {
  const calls: Call[] = [];
  let rowLength = 0;
  const gl = {
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    NEAREST: 0x2600,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    UNPACK_ROW_LENGTH: 0x0cf2,
    pixelStorei(_name: number, value: number) {
      rowLength = value;
    },
    createTexture: () => ({}),
    deleteTexture() {},
    texParameteri() {},
    texImage2D(
      _target: number,
      _level: number,
      _internal: number,
      width: number,
      height: number,
      _border: number,
      _format: number,
      _type: number,
      pixels: Uint8Array | null,
    ) {
      calls.push({
        method: "texImage2D",
        x: 0,
        y: 0,
        width,
        height,
        firstByte: pixels?.[0] ?? -1,
        rowLength,
      });
    },
    texSubImage2D(
      _target: number,
      _level: number,
      x: number,
      y: number,
      width: number,
      height: number,
      _format: number,
      _type: number,
      pixels: Uint8Array,
      offset = 0,
    ) {
      calls.push({
        method: "texSubImage2D",
        x,
        y,
        width,
        height,
        firstByte: pixels[offset],
        rowLength,
      });
    },
  } as unknown as ConstructorParameters<typeof GpuTextures>[0];
  const state = {
    bindTexture() {},
    activeTexture() {},
    dropTexture() {},
  } as unknown as ConstructorParameters<typeof GpuTextures>[1];

  const gpu = new GpuTextures(gl, state);
  const textures = new Textures();
  const width = 4;
  const height = 16;
  const page = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      page[(y * width + x) * 4] = y * 10 + x;
    }
  }

  const handle = textures.add(width, height, page);
  const flush = () => {
    calls.length = 0;
    gpu.uploadTextures(textures, () => {});
    assert.equal(calls.length, 1);
    assert.equal(rowLength, 0, "as other uploads take it");
    return calls[0];
  };
  const whole = { x: 0, y: 0, width, height, firstByte: 0, rowLength: 0 };
  assert.deepEqual(flush(), { method: "texImage2D", ...whole });

  // Rows 5 to 8 alone, one after another in the pixels.
  textures.setPart(handle.id, page, { x: 0, y: 5, width: 4, height: 3 });
  const rows = { method: "texSubImage2D", x: 0, y: 5, width: 4, height: 3 };
  assert.deepEqual(flush(), { ...rows, firstByte: 50, rowLength: 0 });
  assert.equal(textures.get(handle.id)?.part, null);

  // A part of some rows, a whole row of the texture's from one to the next.
  textures.setPart(handle.id, page, { x: 1, y: 5, width: 2, height: 3 });
  assert.deepEqual(flush(), { ...rows, x: 1, width: 2, firstByte: 51, rowLength: 4 });

  // Set with no part, the whole texture.
  textures.set(handle.id, width, height, page);
  assert.deepEqual(flush(), { method: "texSubImage2D", ...whole });

  // Parts set before an upload widen to take each other in.
  textures.setPart(handle.id, page, { x: 2, y: 9, width: 1, height: 3 });
  textures.setPart(handle.id, page, { x: 1, y: 2, width: 1, height: 2 });
  const widened = { method: "texSubImage2D", x: 1, y: 2, width: 2, height: 10 };
  assert.deepEqual(flush(), { ...widened, firstByte: 21, rowLength: 4 });

  // A whole upload still waiting stays whole when a part is set after it.
  textures.set(handle.id, width, height, page);
  textures.setPart(handle.id, page, { x: 0, y: 5, width: 1, height: 1 });
  assert.deepEqual(flush(), { method: "texSubImage2D", ...whole });

  // After context loss (setUp), even a part uploads the whole texture, made again.
  gpu.setUp();
  textures.setPart(handle.id, page, { x: 0, y: 2, width: 4, height: 2 });
  assert.deepEqual(flush(), { method: "texImage2D", ...whole });

  // And so does another size.
  const taller = new Uint8Array(width * height * 2 * 4);
  textures.set(handle.id, width, height * 2, taller);
  assert.deepEqual(flush(), { method: "texImage2D", ...whole, height: 32 });
});
