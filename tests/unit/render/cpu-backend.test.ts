// The renderer's CPU backend (@swf2es/render/cpu): what it supports of a
// frame's commands, and how it draws scene lists built by hand through the
// raster kernel, as the WebGL backend draws them into a BitmapData. Its
// exactness against the GPU is the checking drawer's (?drawer=check), and
// the kernel's own against SwiftShader tests/player/raster-kernel.ts's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RASTER_SNAP, RasterKernel } from "@swf2es/native/render";
import { CpuBackend } from "../../../packages/render/dist/cpu/index.js";
import {
  ADD,
  CLEAR,
  type ColorRow,
  Commands,
  Filters,
  Geometries,
  type GeometryData,
  Keeps,
  MASK_BEGIN,
  MASK_POP,
  MASK_USE,
  MESH,
  MIRROR,
  NORMAL,
  PLANE,
  plan,
  RADIAL_FILL,
  REPEAT,
  Rows,
  RUN,
  SceneList,
  SHADED,
  SMOOTH,
  SNAP,
  TARGET_TEXEL,
  type Target,
  Textures,
} from "../../../packages/render/dist/index.js";

const WHITE = 0xffffffff;

/** A frame's lists, and a backend to draw them. */
function frame(options: ConstructorParameters<typeof CpuBackend>[0] = {}) {
  return {
    backend: new CpuBackend(options),
    geometries: new Geometries(),
    rows: new Rows(),
    scene: new SceneList(),
    commands: new Commands(),
    textures: new Textures(),
    filters: new Filters(),
    keeps: new Keeps(),
  };
}

type Frame = ReturnType<typeof frame>;

/** A rectangle as two triangles, which share its diagonal, of one straight RGBA colour. */
function rectangle(x0: number, y0: number, x1: number, y1: number, color = WHITE): GeometryData {
  return {
    positions: Float32Array.of(x0, y0, x1, y0, x1, y1, x0, y1),
    colors: new Uint32Array(4).fill(color),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
  };
}

/** BitmapData.draw's target for a `width` by `height` bitmap at `n` samples (drawAlone's). */
function drawTarget(width: number, height: number, n = 1): Target {
  return {
    width: width * n,
    height: height * n,
    scale: n,
    x: 0,
    y: 0,
    resolution: 1,
    pixel: n,
    filterPixel: n,
  };
}

/** The scene planned on `background` and drawn into a `width` by `height` bitmap at `n`. */
function draw(f: Frame, width: number, height: number, n = 1, background = 0, target?: Target) {
  plan(f.scene, background, f.commands);
  return Array.from(
    f.backend.snapshotArgb(
      f.commands,
      f.scene,
      f.rows,
      f.geometries,
      f.textures,
      f.filters,
      f.keeps,
      target ?? drawTarget(width, height, n),
      width,
      height,
      n,
    ),
  );
}

function supports(f: Frame): boolean {
  plan(f.scene, 0, f.commands);
  return f.backend.supports(f.commands, f.scene, f.geometries);
}

/** A fill of `data` drawn under a new row of `m` and `ct`, with `sampler`'s flags. */
function fill(
  f: Frame,
  data: GeometryData,
  m = [1, 0, 0, 1, 0, 0],
  ct: ColorRow | null = null,
  sampler = 0,
): number {
  const id = f.geometries.add(data).id;
  const row = f.rows.add(m[0], m[1], m[2], m[3], m[4], m[5], ct);
  f.scene.draw(id, row, NORMAL, -1, sampler);
  return id;
}

test("it supports CLEAR and RUN of untextured fills, snapped or not, alone", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 2, 2));
  fill(f, rectangle(1, 1, 3, 3), [2, 0, 0, 2, 1, 1], null, SNAP);
  assert.ok(supports(f));

  // A geometry gone draws nothing on the GPU, nor here; one whose arrays a GPU's copy let go
  // of draws there and cannot here.
  const gone = fill(f, rectangle(0, 0, 1, 1));
  f.geometries.remove(gone);
  assert.ok(supports(f));
  const released = fill(f, rectangle(0, 0, 1, 1));
  f.geometries.release(released);
  assert.ok(!supports(f));
});

test("it refuses every other command, flag and kind of fill", () => {
  const refused = (build: (f: Frame) => void, why: string) => {
    const f = frame();
    fill(f, rectangle(0, 0, 2, 2));
    build(f);
    assert.ok(!supports(f), why);
  };

  for (const sampler of [SMOOTH, REPEAT, MIRROR, MESH, PLANE, SHADED, RADIAL_FILL]) {
    refused((f) => fill(f, rectangle(0, 0, 1, 1), undefined, null, sampler), `sampler ${sampler}`);
  }

  refused((f) => {
    const id = f.geometries.add(rectangle(0, 0, 1, 1)).id;
    f.scene.draw(id, f.rows.add(1, 0, 0, 1, 0, 0, null), NORMAL, 0, 0);
  }, "a texture");
  refused((f) => {
    const id = f.geometries.add(rectangle(0, 0, 1, 1)).id;
    f.scene.draw(id, f.rows.add(1, 0, 0, 1, 0, 0, null), ADD);
  }, "a run in another blend mode");
  refused((f) => {
    const data = { ...rectangle(0, 0, 1, 1), texels: new Float32Array(8).fill(TARGET_TEXEL) };
    fill(f, data);
  }, "the stage's pixel");
  refused((f) => fill(f, { ...rectangle(0, 0, 1, 1), depths: new Float32Array(4) }), "a mesh");
  refused((f) => {
    const glyphs = {
      vertices: new Float32Array(0),
      mode: new Float32Array(0),
      table: new Float32Array(0),
    };
    fill(f, { ...rectangle(0, 0, 1, 1), glyphs });
  }, "advanced text");
  refused((f) => {
    f.scene.marker(MASK_BEGIN);
    const first = f.scene.length;
    fill(f, rectangle(0, 0, 1, 1));
    f.scene.marker(MASK_USE, first, 1);
    fill(f, rectangle(0, 0, 2, 2));
    f.scene.marker(MASK_POP, first, 1);
  }, "a mask");
  refused((f) => {
    const layer = f.scene.layerBegin(-1, -1, 0, true);
    f.scene.layerRect(layer, 0, 0, 2, 2);
    fill(f, rectangle(0, 0, 2, 2));
    f.scene.layerEnd(ADD, -1);
  }, "a layer");
});

test("a fill is drawn under its row's transform, on the GPU's sample grid", () => {
  // Edges through the samples' centres: those on a left or a top edge are covered, on a right
  // or a bottom edge not, and the diagonal's once.
  const f = frame();
  fill(f, rectangle(0.5, 0.5, 2.5, 2.5));
  const o = WHITE;
  assert.deepEqual(draw(f, 4, 4), [
    ...[o, o, 0, 0],
    ...[o, o, 0, 0],
    ...[0, 0, 0, 0],
    ...[0, 0, 0, 0],
  ]);

  // Its row moves it a pixel right and down, then scales it by half across.
  const moved = frame();
  fill(moved, rectangle(0.5, 0.5, 2.5, 2.5), [1, 0, 0, 1, 1, 1]);
  assert.deepEqual(draw(moved, 4, 4), [
    ...[0, 0, 0, 0],
    ...[0, o, o, 0],
    ...[0, o, o, 0],
    ...[0, 0, 0, 0],
  ]);
  const narrow = frame();
  fill(narrow, rectangle(0, 0, 4, 1), [0.5, 0, 0, 1, 0, 0]);
  assert.deepEqual(draw(narrow, 4, 1), [o, o, 0, 0]);
});

test("a draw at 2 or 4 samples a side is its samples halved, and SNAP rounds to quarters", () => {
  // A pixel's left 0.3, as drawAlone's target puts the stage n samples a pixel.
  const strip = (n: number) => {
    const f = frame();
    fill(f, rectangle(0, 0, 0.3, 1));
    return draw(f, 1, 1, n);
  };
  assert.deepEqual(strip(1), [0]);
  assert.deepEqual(strip(2), [0x80808080]);
  assert.deepEqual(strip(4), [0x40404040]);

  // 0.625 is two and a half quarters, snapped to two, the even one: the first pixel's centre.
  const snapped = (sampler: number) => {
    const f = frame();
    fill(f, rectangle(0.625, 0, 2, 1), undefined, null, sampler);
    return draw(f, 2, 1);
  };
  assert.deepEqual(snapped(0), [0, WHITE]);
  assert.deepEqual(snapped(SNAP), [WHITE, WHITE]);
});

test("a row's colour transform is taken through, and fills are drawn source over in order", () => {
  // Red 200, green 100, blue 50, opaque, at half alpha: 127.5 is 128, ties to even.
  const f = frame();
  const half = { rMul: 1, gMul: 1, bMul: 1, aMul: 0.5, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
  fill(f, rectangle(0, 0, 1, 1, 0xff3264c8), undefined, half);
  // Red 255 over it at an offset of -255 in blue, nothing else changed.
  const blue = { rMul: 1, gMul: 1, bMul: 1, aMul: 1, rAdd: 0, gAdd: 0, bAdd: 255, aAdd: 0 };
  fill(f, rectangle(1, 0, 2, 1, 0xff0000ff), undefined, blue);
  assert.deepEqual(draw(f, 2, 1), [0x80643219, 0xffff00ff]);

  // Red 78 at alpha 128 over opaque red 1: 39.15 and 0.50, 40 together, where a rounded
  // source, 39, over it would stay 39.
  const over = frame();
  fill(over, rectangle(0, 0, 1, 1, 0xff000001));
  fill(over, rectangle(0, 0, 2, 1, 0x8000004e));
  assert.deepEqual(draw(over, 2, 1), [0xff280000, 0x80270000]);
});

test("CLEAR clears to its premultiplied colour, and what was drawn before it goes", () => {
  // Opaque red at half alpha: 128 red and alpha.
  const f = frame();
  assert.deepEqual(draw(f, 2, 1, 1, 0x80ff0000), [0x80800000, 0x80800000]);

  fill(f, rectangle(0, 0, 1, 1));
  assert.deepEqual(draw(f, 2, 1, 1, 0xff00ff00), [WHITE, 0xff00ff00]);
  // A CLEAR after the run: the fill is gone.
  f.commands.push(CLEAR, f.commands.param4(0, 0, 1, 1));
  const drawn = f.backend.snapshotArgb(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(2, 1),
    2,
    1,
    1,
  );
  assert.deepEqual(Array.from(drawn), [0xff0000ff, 0xff0000ff]);
});

test("it draws what the kernel draws given the WebGL backend's view, rows and flags", () => {
  // Random fills under random rows, colour transforms and snapping, at each grid, on a target
  // whose origin is moved, every other one a stage shown twice as large (drawAlone's zoom: its
  // scale twice its pixel, which a snapped fill's quarters are of): each the kernel's own draw
  // with the view and unit drawInto sets.
  let seed = 7;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const kernel = new RasterKernel();
  for (let k = 0; k < 60; k++) {
    const f = frame();
    const n = 1 << (k % 3);
    const width = 3 + Math.floor(rand() * 20);
    const height = 3 + Math.floor(rand() * 20);
    const named: { data: GeometryData; row: number; snap: boolean }[] = [];
    for (let i = 0; i < 3; i++) {
      const positions = new Float32Array(12);
      for (let p = 0; p < positions.length; p++) {
        positions[p] = rand() * (p & 1 ? height : width) * 1.4 - 2;
      }

      const colors = new Uint32Array(6);
      for (let c = 0; c < colors.length; c++) {
        colors[c] = (Math.floor(rand() * 2 ** 32) | 0x40000000) >>> 0;
      }

      const data = { positions, colors, indices: Uint32Array.of(0, 1, 2, 3, 4, 5) };
      const turn = rand() * Math.PI;
      const m = [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), rand(), rand()];
      const ct =
        rand() < 0.5
          ? null
          : {
              rMul: rand() * 2,
              gMul: rand(),
              bMul: 1,
              aMul: rand(),
              rAdd: Math.round(rand() * 100 - 50),
              gAdd: 0,
              bAdd: 20,
              aAdd: Math.round(rand() * 40 - 20),
            };
      const snap = rand() < (k & 1 ? 0.7 : 0.3);
      fill(f, data, m, ct, snap ? SNAP : 0);
      named.push({ data, row: f.rows.count - 1, snap });
    }

    const zoom = k & 1 ? 2 : 1;
    const target = {
      ...drawTarget(width, height, n),
      scale: n * zoom,
      x: rand() * 4 - 2,
      y: rand() * 4 - 2,
    };
    const drawn = draw(f, width, height, n, 0, target);

    const view = [
      (2 * target.scale) / target.width,
      (2 * target.scale) / target.height,
      -1 + (2 * target.x) / target.width,
      -1 + (2 * target.y) / target.height,
    ];
    const own = new Uint32Array(width * height);
    kernel.begin({ width, height, samples: n, view, unit: zoom, clear: 0 });
    for (const { data, row, snap } of named) {
      kernel.fill(
        data.positions,
        data.colors,
        data.indices,
        f.rows.data,
        row,
        snap ? RASTER_SNAP : 0,
      );
    }

    assert.ok(kernel.finish(own));
    assert.deepEqual(drawn, Array.from(own), `case ${k}`);
  }
});

test("snapshot gives the same pixels as RGBA bytes", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 1, 1, 0x80c06020));
  fill(f, rectangle(1, 0, 2, 1));
  const words = draw(f, 2, 1);
  const bytes = f.backend.snapshot(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(2, 1),
    2,
    1,
    1,
  );
  const rgba = words.flatMap((p) => [(p >>> 16) & 255, (p >>> 8) & 255, p & 255, p >>> 24]);
  assert.deepEqual(Array.from(bytes), rgba);
  assert.notEqual(words[0], 0);
});

test("what it does not support, or the kernel cannot take, is drawn as nothing", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 2, 1));
  fill(f, rectangle(0, 0, 2, 1), undefined, null, SMOOTH);
  assert.deepEqual(draw(f, 2, 1), [0, 0]);
  assert.equal(f.backend.unsupported, 1);
  assert.equal(f.backend.refused, 0);

  // Three samples a side, which no grid has.
  const odd = frame();
  fill(odd, rectangle(0, 0, 2, 1));
  assert.deepEqual(draw(odd, 2, 1, 3, 0xff00ff00), [0, 0]);
  assert.equal(odd.backend.refused, 1);
  assert.equal(odd.backend.unsupported, 0);
  assert.deepEqual(draw(odd, 2, 1, 2), [WHITE, WHITE]);
  assert.deepEqual(draw(odd, 0, 4), []);
});

test("each draw and frame takes what the registries added and removed", () => {
  const f = frame();
  const id = fill(f, rectangle(0, 0, 1, 1));
  f.textures.add(1, 1, new Uint8Array(4));
  f.keeps.remove(f.keeps.add().id);
  f.geometries.markFlat(id);
  draw(f, 1, 1);
  for (const list of [
    f.geometries.added,
    f.geometries.flattened,
    f.textures.pending,
    f.keeps.removed,
  ]) {
    assert.deepEqual(list, []);
  }

  // The arrays stay the registry's, as no copy was made of them.
  assert.ok(f.geometries.get(id));
  f.geometries.remove(id);
  f.backend.execute(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(1, 1),
  );
  assert.deepEqual(f.geometries.removed, []);
});

test("a run leaves out its entries that are no draw, and draws whose geometry is gone", () => {
  const f = frame();
  fill(f, rectangle(0, 0, 1, 1));
  f.scene.marker(MASK_BEGIN);
  f.geometries.remove(fill(f, rectangle(0, 0, 3, 1)));
  fill(f, rectangle(2, 0, 3, 1));
  f.commands.push(CLEAR, f.commands.param4(0, 0, 0, 0));
  f.commands.push(RUN, 0, f.scene.length, NORMAL);
  assert.ok(f.backend.supports(f.commands, f.scene, f.geometries));
  const drawn = f.backend.snapshotArgb(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(3, 1),
    3,
    1,
    1,
  );
  assert.deepEqual(Array.from(drawn), [WHITE, 0, WHITE]);
});

test("its texture limit may be a GPU's, and another backend may take the registries' lists", () => {
  const f = frame({ textureLimit: 8192, drainsRegistries: false });
  assert.equal(f.backend.textureLimit, 8192);
  for (const textureLimit of [0, 1.5, 32769]) {
    assert.throws(() => new CpuBackend({ textureLimit }), RangeError);
  }

  const id = fill(f, rectangle(0, 0, 1, 1));
  assert.deepEqual(draw(f, 1, 1), [WHITE]);
  assert.deepEqual(f.geometries.added, [id]);
});

test("its kernel's instance is made by a draw and let go of by release, for the next to make again", () => {
  const f = frame();
  assert.equal(f.backend.held, false);
  fill(f, rectangle(0, 0, 1, 1));
  assert.deepEqual(draw(f, 1, 1), [WHITE]);
  assert.equal(f.backend.held, true);
  f.backend.release();
  assert.equal(f.backend.held, false);
  assert.deepEqual(draw(f, 1, 1), [WHITE]);
  assert.equal(f.backend.held, true);
  f.backend.destroy();
  assert.equal(f.backend.held, false);
});

test("it is never lost nor stale, and holds no textures", () => {
  const f = frame();
  const backend = f.backend;
  assert.equal(backend.lost, false);
  assert.equal(backend.stale, false);
  assert.equal(backend.resume(), true);
  assert.equal(backend.textureLimit, 32768);
  backend.resize(640, 480);
  assert.deepEqual([backend.targetWidth, backend.targetHeight], [640, 480]);
  let restored = false;
  backend.onRestore(() => {
    restored = true;
  });
  backend.restore(f.geometries);
  assert.equal(restored, false);

  const texture = f.textures.add(1, 1, new Uint8Array(4)).id;
  assert.equal(backend.readTexture(texture, 1, 1), null);
  assert.equal(backend.fillTexture(f.textures, texture, 0, 0, 1, 1, 0), false);
  assert.equal(backend.copyTexture(f.textures, texture, 0, 0, 1, 1, texture, 0, 0), false);
  plan(f.scene, 0, f.commands);
  const into = backend.drawIntoTexture(
    f.commands,
    f.scene,
    f.rows,
    f.geometries,
    f.textures,
    f.filters,
    f.keeps,
    drawTarget(1, 1),
    1,
    1,
    1,
    texture,
    0,
    0,
    false,
  );
  assert.equal(into, false);
  backend.destroy();
});
