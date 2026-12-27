// globalToLocal and localToGlobal: Flash Player 32's traces of Points.as.
import assert from "node:assert/strict";
import { test } from "node:test";
import { as3Traces, skip } from "../../../../as3-traces.ts";

test("points go through matrices in twips, and stay where one has no inverse", {
  skip,
}, async () => {
  assert.deepEqual(await as3Traces(import.meta.url, "Points"), [
    "moved (x=-0.35, y=-0.5) (x=20.35, y=40.5)",
    "moved (x=-9.35, y=-21.55) (x=11.35, y=19.45)",
    "moved (x=-10.35, y=107374161.9) (x=10.35, y=-107374161.9)",
    "scaled (x=1.65, y=24.25) (x=35.05, y=17)",
    "scaled (x=-1.35, y=-5.8) (x=8.05, y=2.25)",
    "scaled (x=-1.7, y=107374178.1) (x=5.05, y=-75161923.4)",
    "turned (x=16.55, y=6.25) (x=-4.95, y=23)",
    "turned (x=-5.7, y=0.8) (x=6.5, y=3.15)",
    "turned (x=-85899352.65, y=-64424509.75) (x=85899352.25, y=-64424509)",
    "nested (x=14.5, y=7.15) (x=-4.3, y=22.4)",
    "nested (x=-8.35, y=0.2) (x=8.3, y=5.7)",
    "nested (x=-95443732.7, y=-71582788.7) (x=94489293.1, y=-49392119.4)",
    "flat (x=10, y=20) (x=5.05, y=23)",
    "flat (x=1, y=-1.05) (x=5.05, y=1.95)",
    "flat (x=0, y=-107374182.4) (x=5.05, y=-107374179.4)",
    "tiny (x=589824, y=1179648) (x=1, y=2)",
    "tiny (x=0, y=-199884.8) (x=1, y=2)",
    "tiny (x=-65536, y=107243110.4) (x=1, y=-1636.4)",
  ]);
});
