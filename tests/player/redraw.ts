// A drawing cleared and drawn again on every turn of its timeline, as a
// software 3D engine draws its triangles anew each frame: the view keeps
// the geometries of what it shows, letting a drawing's old layers go as
// it draws the next, their fills' and their lines'. It once kept each
// frame's for the idle frames, some 400,000 geometries and 300 MB in such
// a game. So too for a half clear line that crosses itself so often that it
// is drawn through a mask, as lightning or a graph is drawn (line-pieces.ts).
//
//   node tests/player/redraw.ts
import assert from "node:assert/strict";
import { Avm1Assembler } from "../avm1-assembler.ts";
import * as w from "../swf-writer.ts";
import { playRedrawn } from "./chrome.ts";

/** _root's method of this name called with these numbers. */
type Call = [method: string, ...args: number[]];

/** Plays 400 frames, past the idle frames, of `calls` made anew on each: how many geometries are kept. */
function kept(calls: readonly Call[]): Promise<number> {
  const actions = new Avm1Assembler();
  for (const [method, ...args] of [["clear"] as Call, ...calls]) {
    actions
      .push(...args.reverse(), args.length, "_root")
      .op("GetVariable")
      .push(method)
      .op("CallMethod")
      .op("Pop");
  }

  const swf = w.swf({
    version: 8,
    width: 100,
    height: 50,
    frameRate: 30,
    frameCount: 2,
    tags: [w.doAction([...actions.end().bytes()]), w.showFrame(), w.showFrame(), w.end()],
  });
  return playRedrawn(swf, 400);
}

// Outlined, so that each layer has its lines too, which the line cache keeps.
const triangles: Call[] = [["lineStyle", 1, 0x0000ff]];
for (let i = 0; i < 20; i++) {
  triangles.push(
    ["beginFill", 0xff0000 + i * 8],
    ["moveTo", i * 5, 0],
    ["lineTo", i * 5 + 4, 50],
    ["lineTo", i * 5, 50],
    ["endFill"],
  );
}

// Down and up between two lines across, each over most of those before it.
const chords: Call[] = [["lineStyle", 2, 0x0000ff, 50]];
for (let i = 0; i < 40; i++) {
  chords.push(["lineTo", (i * 37) % 100, i % 2 ? 0 : 50]);
}

// One drawing's geometries, a fill and its lines each, or a mask and what is drawn through it, not
// those of each time it was drawn.
for (const [name, calls, most] of [
  ["triangles", triangles, 80],
  ["chords", chords, 4],
] as const) {
  const count = await kept(calls);
  assert.ok(count > 0 && count <= most, `${count} geometries kept of ${name}`);
  console.log(`redraw: ok, ${count} geometries kept of ${name}`);
}
