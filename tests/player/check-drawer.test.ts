// The checking drawer (check-drawer.ts) over drawers that hand back pixels
// given them: what it compares, counts and keeps, and that the GPU's
// pixels and draws are what the player gets.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Drawer } from "@swf2es/player";
import { CheckingDrawer, type CountingDrawer } from "./check-drawer.ts";

const o = {} as Parameters<Drawer["snapshot"]>[0];
const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const store = {} as Parameters<Drawer["drawInto"]>[0];

/** A GPU's drawer: snapshots of `pixels`, drawInto answering `into`, its calls counted. */
function gpuDrawer(pixels: () => Uint32Array, into = true) {
  const calls = { snapshot: 0, drawInto: 0, frame: 0 };
  const drawer: Drawer = {
    snapshot: () => {
      calls.snapshot++;
      return pixels();
    },
    drawInto: () => {
      calls.drawInto++;
      return into;
    },
    frame: () => {
      calls.frame++;
    },
  };
  return { drawer, calls };
}

/** A CPU's drawer: snapshots of `pixels`, each call's `outcome` counted as CpuDrawer counts it. */
function cpuDrawer(
  pixels: () => Uint32Array,
  outcome: () => "drawn" | "unsupported" | "refused" = () => "drawn",
) {
  const calls = { snapshot: 0, frame: 0 };
  const counts = { unsupported: 0, refused: 0 };
  const drawer: CountingDrawer = {
    get unsupported() {
      return counts.unsupported;
    },
    get refused() {
      return counts.refused;
    },
    snapshot(...args) {
      calls.snapshot++;
      const how = outcome();
      if (how !== "drawn") {
        counts[how]++;
        return new Uint32Array(args[2] * args[3]);
      }

      return pixels();
    },
    drawInto: () => false,
    frame: () => {
      calls.frame++;
    },
    destroy() {},
  };
  return { drawer, calls };
}

const solid = (pixel: number) => () => new Uint32Array(4).fill(pixel);

test("a draw both drew alike is compared and the GPU's pixels given back", () => {
  const gpuPixels = new Uint32Array(4).fill(0xff336699);
  const gpu = gpuDrawer(() => gpuPixels);
  const cpu = cpuDrawer(solid(0xff336699));
  const checking = new CheckingDrawer(gpu.drawer, cpu.drawer);

  assert.equal(checking.snapshot(o, m, 2, 2, 4), gpuPixels);
  assert.deepEqual(checking.checks, {
    draws: 1,
    compared: 1,
    unsupported: 0,
    refused: 0,
    mismatches: [],
  });
});

test("a channel a level apart is a mismatch at no tolerance, its pixels kept", () => {
  const cpu = cpuDrawer(() => Uint32Array.of(0xff336699, 0xff336699, 0xff33669a, 0xff336699));
  const checking = new CheckingDrawer(gpuDrawer(solid(0xff336699)).drawer, cpu.drawer);

  checking.snapshot(o, m, 2, 2, 4);
  const [mismatch] = checking.checks.mismatches;
  assert.equal(checking.checks.compared, 1);
  assert.equal(mismatch.draw, 1);
  assert.equal(mismatch.outliers, 1);
  assert.equal(mismatch.maxDifference, 1);
  assert.deepEqual([mismatch.width, mismatch.height, mismatch.samples], [2, 2, 4]);
  assert.equal(mismatch.cpu?.[2], 0xff33669a);
  assert.equal(mismatch.gpu?.[2], 0xff336699);
});

test("draws the CPU leaves out or refuses are counted and not compared", () => {
  const outcomes = ["unsupported", "refused", "drawn"] as const;
  let k = 0;
  const cpu = cpuDrawer(solid(0), () => outcomes[k++]);
  const checking = new CheckingDrawer(gpuDrawer(solid(0xffffffff)).drawer, cpu.drawer);

  for (let i = 0; i < 3; i++) {
    checking.snapshot(o, m, 2, 2, 4);
  }

  const { draws, compared, unsupported, refused, mismatches } = checking.checks;
  assert.deepEqual(
    { draws, compared, unsupported, refused },
    {
      draws: 3,
      compared: 1,
      unsupported: 1,
      refused: 1,
    },
  );
  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].draw, 3);
});

test("a draw into a store is compared once, whether the GPU takes it or leaves it to a snapshot", () => {
  for (const into of [true, false]) {
    const gpu = gpuDrawer(solid(0xff000000), into);
    const cpu = cpuDrawer(solid(0xff000000));
    const checking = new CheckingDrawer(gpu.drawer, cpu.drawer);

    assert.equal(checking.drawInto(store, o, m, 3, 4, 2, 2, 4), into);
    if (!into) {
      checking.snapshot(o, m, 2, 2, 4);
    }

    assert.equal(gpu.calls.drawInto, 1);
    assert.equal(cpu.calls.snapshot, 1);
    assert.equal(checking.checks.compared, 1);
    // The next draw is compared again.
    checking.snapshot(o, m, 2, 2, 4);
    assert.equal(checking.checks.compared, 2);
  }
});

test("only the first few mismatches keep their pixels, and frames reach both drawers", () => {
  const gpu = gpuDrawer(solid(0));
  const cpu = cpuDrawer(solid(0xff000000));
  const checking = new CheckingDrawer(gpu.drawer, cpu.drawer);

  for (let i = 0; i < 5; i++) {
    checking.snapshot(o, m, 2, 2, 1);
  }

  checking.frame();
  const kept = checking.checks.mismatches.map((mismatch) => mismatch.cpu !== undefined);
  assert.deepEqual(kept, [true, true, true, false, false]);
  assert.deepEqual([gpu.calls.frame, cpu.calls.frame], [1, 1]);
});
