// What BitmapData's methods refuse, a displacement map's rect and the files
// encode writes: Flash Player 32's traces of Bitmaps.as.
import assert from "node:assert/strict";
import { test } from "node:test";
import { as3Traces, skip } from "../../../../as3-traces.ts";

test("BitmapData refuses, reckons rects and encodes as Flash", { skip }, async () => {
  assert.deepEqual(await as3Traces(import.meta.url, "Bitmaps"), [
    "copyPixels Error #2007: Parameter sourceBitmapData must be non-null.",
    "copyPixels Error #2007: Parameter sourceRect must be non-null.",
    "copyPixels Error #2007: Parameter destPoint must be non-null.",
    "copyPixels Error #2015: Invalid BitmapData.",
    "merge Error #2007: Parameter sourceRect must be non-null.",
    "threshold Error #2007: Parameter operationStr must be non-null.",
    "threshold Error #2005: Parameter 0 is of the incorrect type. Should be type Operation.",
    "applyFilter Error #2007: Parameter filterObject must be non-null.",
    "generateFilterRect Error #2007: Parameter sourceRect must be non-null.",
    "draw Error #2005: Parameter 0 is of the incorrect type. Should be type IBitmapDrawable.",
    "draw Error #2005: Parameter 0 is of the incorrect type. Should be type BitmapData.",
    "hitTest Error #2005: Parameter 0 is of the incorrect type. Should be type BitmapData.",
    "(x=0, y=5, w=100, h=70)",
    "(x=-9, y=5, w=118, h=70)",
    "(x=40, y=30, w=20, h=20)",
    "(x=36, y=-32737, w=28, h=65554)",
    "(x=40, y=30, w=20, h=20) [object BitmapData]",
    "a disposed map's width Error #2015: Invalid BitmapData.",
    "110000 220000 0",
    "440000 0 0",
    "2 6",
    "off the bitmap Error #2006: The supplied index is out of bounds.",
    "no options Error #2004: One of the parameters is invalid.",
    "65500 as JPEG done",
    "65501 as JPEG Error #3699: Requested Operation failed to complete",
  ]);
});
