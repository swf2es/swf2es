// What of an image's file a browser's decoder is not given: its Exif data. That none turns it
// then, and that Flash does not, is the player case bitmap-turned's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutExif } from "../../../../packages/player/dist/bitmap/exif.js";

const text = (s: string) => [...Buffer.from(s, "latin1")];
/** A segment of a JPEG. */
const segment = (marker: number, body: number[]) => [0xff, marker, 0, body.length + 2, ...body];
/** A chunk of a PNG, whose CRC is none. */
const chunk = (type: string, body: number[]) => [
  ...[0, 0, 0, body.length],
  ...text(type),
  ...body,
  ...[1, 2, 3, 4],
];

const START = [0xff, 0xd8];
const JFIF = segment(0xe0, text("JFIF\0"));
const EXIF = segment(0xe1, text("Exif\0\0MM"));
const XMP = segment(0xe1, text("http://ns.adobe.com/xap/1.0/\0<Exif>"));
const SCAN = [...segment(0xda, [1]), 5, 0xff, 0, ...EXIF, 0xff, 0xd9];
const SIGNATURE = [0x89, ...text("PNG\r\n\x1a\n")];
const HEAD = chunk("IHDR", [1, 2]);
const TURN = chunk("eXIf", text("MM"));
const DATA = chunk("IDAT", text("eXIf"));
const END = chunk("IEND", []);

const without = (format: "jpeg" | "png" | "gif", ...parts: number[][]) => [
  ...withoutExif(Uint8Array.from(parts.flat()), format),
];

test("a JPEG loses its Exif segments, and nothing else, nor what its scan has", () => {
  assert.deepEqual(without("jpeg", START, JFIF, EXIF, XMP, SCAN), [START, JFIF, XMP, SCAN].flat());
  assert.deepEqual(
    without("jpeg", START, EXIF, [0xff], EXIF, JFIF, SCAN),
    [START, [0xff], JFIF, SCAN].flat(),
  );
});

test("a PNG loses its eXIf chunks, before its pixels and after", () => {
  assert.deepEqual(
    without("png", SIGNATURE, HEAD, TURN, DATA, TURN, END),
    [SIGNATURE, HEAD, DATA, END].flat(),
  );
});

test("a file without any, or that is no such file, is given as it is", () => {
  for (const [format, ...parts] of [
    ["jpeg", START, JFIF, XMP, SCAN],
    ["jpeg", START],
    ["jpeg", text("Exif")],
    ["png", SIGNATURE, HEAD, DATA, END],
    ["png", SIGNATURE, HEAD.slice(0, 9)],
    ["png", []],
    ["gif", text("GIF89a"), EXIF, TURN],
  ] as ["jpeg" | "png" | "gif", ...number[][]][]) {
    const file = Uint8Array.from(parts.flat());
    assert.equal(withoutExif(file, format), file);
  }
});

test("one cut short within its Exif data ends there", () => {
  assert.deepEqual(without("jpeg", START, JFIF, EXIF.slice(0, 10)), [START, JFIF].flat());
  assert.deepEqual(
    without("png", SIGNATURE, HEAD, [0, 0, 1, 0], text("eXIfMMMM")),
    [SIGNATURE, HEAD].flat(),
  );
  assert.deepEqual(
    without("png", SIGNATURE, HEAD, [0xff, 0xff, 0xff, 0xff], text("eXIfMMMM")),
    [SIGNATURE, HEAD].flat(),
  );
});

test("a file that is a view of others' bytes is read within it, and they stay as they were", () => {
  const all = Uint8Array.from([9, ...START, ...EXIF, ...SCAN, 9]);
  const before = [...all];
  assert.deepEqual([...withoutExif(all.subarray(1, -1), "jpeg")], [START, SCAN].flat());
  assert.deepEqual([...all], before);
});
