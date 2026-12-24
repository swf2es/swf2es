// What one more piece costs a drawing of 2,000 that a script adds to on
// every frame: the contours tessellated, the lines stroked and the bytes
// sent to GL, and the draws of all there is, each held to a small number,
// so that no change has a drawing made anew whole for each thing drawn into
// it, nor drawn a thing at a time. And what 2,000 lines cleared and drawn
// anew cost, which cross thousands of times: no more than they are of, where
// a union of them would be many times that. Work, not time, so that a slow
// CI runner counts the same. What does go through all of itself is not held
// here: one outline of a fill, drawn on by lineTo.
//
//   node tests/player/growing-counts.ts [shape...]
import assert from "node:assert/strict";
import { type GrowingWork, growingWork } from "./growing.ts";

/** Each shape's most on the stage and as a mask, a little over what it was when written. */
const MOST: Record<string, Record<string, GrowingWork>> = {
  circles: {
    stage: { contours: 18, lineNumbers: 0, sentBytes: 42_000, draws: 10 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 42_000, draws: 22 },
  },
  lined: {
    stage: { contours: 2, lineNumbers: 160, sentBytes: 12_000, draws: 240 },
    mask: { contours: 2, lineNumbers: 0, sentBytes: 5_000, draws: 4_100 },
  },
  tiles: {
    stage: { contours: 18, lineNumbers: 0, sentBytes: 2_000, draws: 10 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 2_000, draws: 22 },
  },
  turns: {
    stage: { contours: 18, lineNumbers: 0, sentBytes: 2_000, draws: 10 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 2_000, draws: 22 },
  },
  strokes: { stage: { contours: 0, lineNumbers: 420, sentBytes: 11_000, draws: 4 } },
  trail: { stage: { contours: 0, lineNumbers: 280, sentBytes: 15_000, draws: 21 } },
  faint: { stage: { contours: 0, lineNumbers: 290, sentBytes: 15_500, draws: 44 } },
  again: { stage: { contours: 0, lineNumbers: 6_200, sentBytes: 400_000, draws: 4 } },
  chords: { stage: { contours: 0, lineNumbers: 6_200, sentBytes: 485_000, draws: 4 } },
  path: {
    stage: { contours: 0, lineNumbers: 205, sentBytes: 8_500, draws: 42 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 15_000, draws: 140 },
  },
  one: {
    stage: { contours: 18, lineNumbers: 0, sentBytes: 23_000, draws: 70 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 23_000, draws: 140 },
  },
  shaded: {
    stage: { contours: 18, lineNumbers: 0, sentBytes: 23_000, draws: 70 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 23_000, draws: 140 },
  },
  // On the stage each circle takes away from those it is over, so all are filled together.
  brush: { mask: { contours: 18, lineNumbers: 0, sentBytes: 42_000, draws: 140 } },
};

const wanted = process.argv.slice(2);
assert.ok(wanted.every((shape) => shape in MOST));
const over: string[] = [];
for (const [shape, places] of Object.entries(MOST)) {
  if (wanted.length > 0 && !wanted.includes(shape)) {
    continue;
  }

  for (const [place, most] of Object.entries(places)) {
    const work = await growingWork(shape, place, 2000);
    const { contours, lineNumbers, sentBytes, draws } = work;
    console.log(
      `growing-counts: a frame of ${shape}, ${place}: ${contours} contours, ${lineNumbers} numbers of lines, ${sentBytes} bytes sent, ${draws} draws`,
    );
    for (const key of ["contours", "lineNumbers", "sentBytes", "draws"] as const) {
      if (work[key] > most[key]) {
        over.push(`${shape}, ${place}: ${key} ${work[key]}, at most ${most[key]}`);
      }
    }
  }
}

assert.deepEqual(over, []);
