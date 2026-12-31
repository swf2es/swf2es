import assert from "node:assert/strict";
import { test } from "node:test";
import { handlerOf, sizeOf } from "../../../../../packages/player/dist/media/stream/script-tag.js";
import { scriptTag } from "../../../../stream-media.ts";

/** A script tag's data: `values` in AMF0. */
const data = (...values: Parameters<typeof scriptTag>[1][]): Uint8Array =>
  scriptTag(0, ...values).subarray(11);

const bytes = (...parts: (number | string | Uint8Array)[]): Uint8Array =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string"
        ? [...new TextEncoder().encode(part)]
        : typeof part === "number"
          ? [part]
          : [...part],
    ),
  );

const NAME = data("onMetaData");
const SIZE = data({ width: 320, height: 200 }).subarray(1);

test("a script tag calls the handler it starts with, but for a stream's own methods", () => {
  assert.equal(handlerOf(NAME), "onMetaData");
  assert.equal(handlerOf(data("onCuePoint", { a: 1 })), "onCuePoint");
  assert.equal(handlerOf(data("")), "");
  // As Flash Player 32's projector called none of the first, and each of the others.
  for (const name of [
    ..."play play2 pause seek close attachAudio attachVideo appendBytes".split(" "),
    ..."appendBytesAction publish receiveAudio receiveVideo send onStatus".split(" "),
    ..."onPeerConnect setBufferTime call |RtmpSampleAccess OnStatus PLAY Close".split(" "),
  ]) {
    assert.equal(handlerOf(data(name, {})), null, name);
  }

  for (const name of "resume togglePause dispose step attach attachCamera time client".split(" ")) {
    assert.equal(handlerOf(data(name, {})), name);
  }

  assert.equal(handlerOf(data(1, "onCuePoint")), null);
  assert.equal(handlerOf(bytes()), null);
  assert.equal(handlerOf(NAME.subarray(0, 5)), null);
});

test("onMetaData's size is found among whatever else it tells", () => {
  assert.deepEqual(sizeOf(data("onMetaData", { width: 320, height: 200 })), {
    width: 320,
    height: 200,
  });
  assert.deepEqual(sizeOf(data("onMetaData", { height: 9.9, a: "width", b: null, width: 7 })), {
    width: 7,
    height: 9,
  });
  const nested = { width: 1, height: 2, more: { width: 3, height: [] as never } };
  delete (nested.more as Partial<typeof nested.more>).height;
  assert.deepEqual(sizeOf(data("onMetaData", { first: nested, width: 320, height: 200 })), {
    width: 320,
    height: 200,
  });

  // An ECMA array, as most writers have it, with one of each other kind of value first.
  const others = [
    bytes(0, 1, "b", 1, 1),
    bytes(0, 1, "u", 6),
    bytes(0, 1, "r", 7, 0, 0),
    bytes(0, 1, "d", 11, new Uint8Array(10)),
    bytes(0, 1, "l", 12, 0, 0, 0, 2, "ab"),
    bytes(0, 1, "s", 10, 0, 0, 0, 2, 5, 2, 0, 1, "x"),
    bytes(0, 1, "e", 8, 0, 0, 0, 0, 0, 0, 9),
  ];
  const array = bytes(NAME, 8, 0, 0, 0, 9, ...others, SIZE);
  assert.deepEqual(sizeOf(array), { width: 320, height: 200 });
  // Cut anywhere before the height's end it has none.
  for (let length = 0; length < array.length - 3; length++) {
    assert.equal(sizeOf(array.subarray(0, length)), null, `${length} bytes`);
  }
});

test("a size that is none, or is not to be found, is null", () => {
  for (const value of [
    { width: 0, height: 200 },
    { width: 320 },
    { width: "320", height: 200 },
    { width: Number.NaN, height: 200 },
    5,
    null,
  ]) {
    assert.equal(sizeOf(data("onMetaData", value as { width: number })), null);
  }

  assert.equal(sizeOf(data("onCuePoint", { width: 320, height: 200 })), null);
  // Behind a value of no kind AMF0 has, and one nested past all reason.
  assert.equal(sizeOf(bytes(NAME, 3, 0, 1, "x", 0x7f, SIZE)), null);
  const deep = Array.from({ length: 5000 }, () => bytes(0, 1, "x", 3));
  assert.equal(sizeOf(bytes(NAME, 3, ...deep)), null);
  // An array that says it is longer than the tag.
  assert.equal(sizeOf(bytes(NAME, 3, 0, 1, "x", 10, 255, 255, 255, 255, 5, SIZE)), null);
});
