import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Filter,
  type FilterKind,
  filterDefaults,
  paddingCap,
} from "../../../../packages/player/dist/display/filters.js";
import { planFilters } from "../../../../packages/player/dist/scene/filters.js";
import { BLUR, COLOR_MATRIX, CONVOLUTION, GLOW } from "../../../../packages/render/dist/index.js";

test("filters pad by their reach at the units a stage pixel, each inset by those after it", () => {
  const blur = { ...filterDefaults("blur"), blurX: 8, blurY: 4, quality: 2 };
  const shadow = { ...filterDefaults("dropShadow"), distance: 10 };
  const convolution = { ...filterDefaults("convolution"), matrixX: 5, matrixY: 3 };
  const plan = planFilters([blur, shadow, convolution], 2);
  assert.ok(plan);
  // The blur's bitmap on the stage reaches 9 stage pixels, the shadow 2 of blur plus 10 away, the
  // convolution its taps and a pixel, whatever the units.
  assert.deepEqual(plan.wanted, [18, 24, 3]);
  assert.equal(plan.padding, 45);
  assert.deepEqual(
    plan.passes.map((p) => p.kind),
    [BLUR, GLOW, CONVOLUTION],
  );
  // How far in the object's pixels start for the convolution: its padding alone.
  assert.equal(plan.passes[2].values[11], 3);
});

test("blurs drawn outside the object pad as far as adl's bitmap of them on the stage reaches", () => {
  const padding = (kind: FilterKind, more: object) => {
    const plan = planFilters([{ ...filterDefaults(kind), ...more }], 1);
    assert.ok(plan);
    return [plan.padding, plan.solid];
  };

  // A pixel past what a glow draws, rounded half up where generateFilterRect rounds half to even.
  assert.deepEqual(padding("glow", { blurX: 4, blurY: 4 }), [3, true]);
  assert.deepEqual(padding("glow", { blurX: 5, blurY: 5 }), [3, true]);
  assert.deepEqual(padding("glow", { blurX: 8, blurY: 8, quality: 2 }), [9, true]);
  // A blur's as far as its rect, which its passes' spread keeps short of their number at quality 3.
  assert.deepEqual(padding("blur", { blurX: 6, blurY: 6, quality: 2 }), [7, true]);
  assert.deepEqual(padding("blur", { blurX: 8, blurY: 8, quality: 3 }), [11, true]);
  assert.deepEqual(padding("bevel", { type: "outer", distance: 0 }), [3, true]);
  assert.deepEqual(padding("gradientGlow", { type: "outer", distance: 0 }), [3, true]);
  // Longer one way it pads its furthest each way and is not the bitmap.
  assert.deepEqual(padding("glow", { blurX: 8, blurY: 1 }), [5, false]);
  // Cast, it pads its passes and its distance, which adl's bitmap reaches past between pixels.
  assert.deepEqual(padding("dropShadow", { distance: 4 }), [6, false]);
  assert.deepEqual(padding("bevel", { type: "outer" }), [6, false]);
  // Of no passes, it leaves the object as it is.
  assert.deepEqual(padding("glow", { quality: 0 }), [0, false]);
  // An inner one reads past the object as its passes and its distance reach.
  assert.deepEqual(padding("glow", { blurX: 4, blurY: 4, inner: true }), [2, false]);
  assert.deepEqual(padding("bevel", {}), [6, false]);
  assert.deepEqual(padding("colorMatrix", {}), [0, true]);
});

test("a colour matrix maps the object grown by the filters before it, as far in from the layer's sides", () => {
  const matrix = { ...filterDefaults("colorMatrix") };
  const blur = { ...filterDefaults("blur"), blurX: 8, blurY: 8, quality: 2 };
  const box = (filters: Filter[], units = 1) => {
    const plan = planFilters(filters, units);
    assert.ok(plan);
    const pass = plan.passes.find((p) => p.kind === COLOR_MATRIX);
    assert.ok(pass);
    return [plan.padding, ...pass.values.slice(20)];
  };

  // First, the object alone: the whole padding in; after a blur, the blur's bitmap, the layer.
  assert.deepEqual(box([matrix, blur]), [9, 9, 9, 9, 9]);
  assert.deepEqual(box([blur, matrix]), [9, 0, 0, 0, 0]);
  assert.deepEqual(box([blur, matrix], 2), [18, 0, 0, 0, 0]);
  assert.deepEqual(box([blur, matrix, blur]), [18, 9, 9, 9, 9]);
  // An inner glow grows nothing; a shadow to its side alone, right and down at 45°.
  const inner = { ...filterDefaults("glow"), blurX: 4, blurY: 4, inner: true };
  assert.deepEqual(box([inner, matrix]), [2, 2, 2, 2, 2]);
  assert.deepEqual(
    box([{ ...filterDefaults("dropShadow"), distance: 4 }, matrix]),
    [6, 6, 6, 2, 2],
  );
});

test("a padding past the room is cut alike from the furthest reaching", () => {
  assert.equal(paddingCap([10, 20], 30), Number.POSITIVE_INFINITY);
  assert.equal(paddingCap([10, 1000], 30), 20);
  assert.equal(paddingCap([1000, 1000, 2], 30), 14);
  assert.equal(paddingCap([5, 5], -4), 0);
  const far = { ...filterDefaults("dropShadow"), distance: 1e9 };
  const plan = planFilters([far], 1, 100);
  assert.ok(plan);
  assert.equal(plan.padding, 100);
});

test("a gradient filter planned again keeps its texture where its colours are the same", () => {
  const glow = filterDefaults("gradientGlow");
  const first = planFilters([glow], 1);
  assert.ok(first);
  const texture = { id: 3, generation: 1 };
  first.passes[0].texture = texture;
  const blurred = planFilters([{ ...glow, blurX: 20 }], 1, Number.POSITIVE_INFINITY, first);
  assert.equal(blurred?.passes[0].texture, texture);
  const recoloured = planFilters(
    [{ ...glow, colors: [0xff0000, 0x00ff00] }],
    1,
    Number.POSITIVE_INFINITY,
    first,
  );
  assert.equal(recoloured?.passes[0].texture, null);
});

test("a displacement map with no map leaves the object be", () => {
  assert.equal(planFilters([filterDefaults("displacementMap")], 1), null);
});
