import assert from "node:assert/strict";
import { test } from "node:test";
import { type BlankMovie, backgroundColor, blankSwf, isAs3, readSwf, tags } from "@swf2es/format";
import * as w from "../../swf-writer.ts";

test("a blank movie is a SWF of one empty frame", () => {
  const bytes = blankSwf({ width: 760, height: 480 });
  const swf = readSwf(bytes);
  assert.deepEqual(swf.header, { compression: "none", version: 43, fileLength: bytes.length });
  assert.deepEqual(swf.frameSize, { xMin: 0, xMax: 760 * 20, yMin: 0, yMax: 480 * 20 });
  assert.deepEqual([swf.frameRate, swf.frameCount, swf.truncated], [24, 1, false]);
  assert.equal(backgroundColor(swf), 0xffffff);
  assert.equal(isAs3(swf), true);
  assert.deepEqual(
    swf.tags.map((tag) => tag.code),
    [tags.FileAttributes, tags.SetBackgroundColor, tags.ShowFrame, tags.End],
  );
});

test("a blank movie has the size, rate, colour, ActionScript and version asked for", () => {
  const swf = readSwf(
    blankSwf({
      width: 0.05,
      height: 8191.95,
      frameRate: 29.97,
      background: 0x336699,
      actionScript: 2,
      version: 6,
    }),
  );
  assert.equal(swf.header.version, 6);
  assert.deepEqual(swf.frameSize, { xMin: 0, xMax: 1, yMin: 0, yMax: 163839 });
  assert.equal(swf.frameRate, Math.round(29.97 * 256) / 256);
  assert.equal(backgroundColor(swf), 0x336699);
  assert.equal(isAs3(swf), false);
  assert.equal(readSwf(blankSwf({ width: 1, height: 1, actionScript: 2 })).header.version, 8);
});

test("a blank movie's frame is laid out as any SWF's, whatever its size", () => {
  for (const [width, height] of [
    [1, 1],
    [550, 400],
    [400, 550],
    [819.2, 1],
    [1638.4, 1638.35],
    [2880, 4096],
  ]) {
    const { frameSize } = readSwf(w.swf({ width, height, frameCount: 1, tags: [w.end()] }));
    assert.deepEqual(readSwf(blankSwf({ width, height })).frameSize, frameSize);
  }
});

test("what a SWF cannot say of a blank movie is a RangeError that names it", () => {
  const refused: [Partial<BlankMovie> | Record<string, unknown>, RegExp][] = [
    [{ width: 0 }, /cannot have the width 0$/],
    [{ width: -5 }, /the width -5$/],
    [{ height: undefined }, /the height undefined$/],
    [{ height: Number.POSITIVE_INFINITY }, /the height Infinity$/],
    [{ frameRate: 0 }, /the frameRate 0$/],
    [{ frameRate: 256 }, /the frameRate 256$/],
    [{ background: 0x1000000 }, /the background 16777216$/],
    [{ background: "red" }, /the background red$/],
    [{ actionScript: 1 }, /the actionScript 1$/],
    [{ version: 8 }, /the version 8$/],
    [{ version: 256 }, /the version 256$/],
  ];
  for (const [options, message] of refused) {
    const movie = { width: 10, height: 10, ...options } as BlankMovie;
    assert.throws(() => blankSwf(movie), { name: "RangeError", message });
  }
});
