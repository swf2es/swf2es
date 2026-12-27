// Frame scripts registered as frame scripts run, as Flash Player 32 runs them.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as w from "../../../swf-writer.ts";
import { as3Traces, skip } from "../../as3-traces.ts";

test("a clip whose script a frame script takes away runs the next it is given twice, as one replaced", {
  skip,
}, async () => {
  const clips = [0, 1, 2, 3].map((n) => w.place({ depth: n + 1, character: 1, name: `s${n}` }));
  const placed = [w.sprite(1, 1, [w.showFrame(), w.end()]), ...clips];
  assert.deepEqual(await as3Traces(import.meta.url, "FrameScripts", 32, placed), [
    "start",
    // The walk goes on by the clips due as it began, then the registered run in order.
    "replaced",
    "taken and registered",
    "replaced",
    "taken and registered",
    "registered",
    "registered again",
    "registered again",
  ]);
});
