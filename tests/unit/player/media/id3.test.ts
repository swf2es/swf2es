// ID3 tags as AVM1's Sound.id3 gives them: what is expected of each is what
// Flash Player 32's debug projector told of MP3s with such tags.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hasId3v1, readId3 } from "../../../../packages/player/dist/media/id3.js";

const latin1 = (text: string) => Buffer.from(text, "latin1");
const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const size = (n: number, bits: number) =>
  Buffer.from([3, 2, 1, 0].map((i) => (n >> (i * bits)) & ((1 << bits) - 1)));

/** An ID3v2 frame, its size as the tag's version writes it. */
const frame = (id: string, body: string | Uint8Array, { version = 3, flags = [0, 0] } = {}) => {
  const bytes = typeof body === "string" ? latin1(body) : body;
  return concat(latin1(id), size(bytes.length, version === 4 ? 7 : 8), Buffer.from(flags), bytes);
};
const tag = (frames: Uint8Array[], version = 3, flags = 0) => {
  const body = concat(...frames);
  return concat(latin1("ID3"), Buffer.from([version, 0, flags]), size(body.length, 7), body);
};
const v1 = (fields: [at: number, text: string][], track: number, genre: number) => {
  const bytes = Buffer.alloc(128);
  bytes.write("TAG");
  for (const [at, text] of fields) {
    bytes.write(text, at, "latin1");
  }

  if (track > 0) {
    bytes[125] = 0;
    bytes[126] = track;
  }

  bytes[127] = genre;
  return new Uint8Array(bytes);
};
const read = (bytes: Uint8Array) => {
  const id3 = readId3(bytes, true);
  return id3 && Object.fromEntries(id3);
};
const utf16 = (text: string) => Buffer.from(text, "utf16le");
const encoded = (encoding: number, ...parts: Uint8Array[]) =>
  concat(Buffer.from([encoding]), ...parts);

test("ID3v1 by Flash's names, its text cut at a zero and its trailing spaces", () => {
  const bytes = v1(
    [
      [3, "123456789012345678901234567890"],
      [33, "caf\u00c3\u00a9"],
      [63, "Al bum   "],
      [93, "1999"],
      [97, "123456789012345678901234567890"],
    ],
    0,
    255,
  );
  const id3 = readId3(bytes, true);
  assert.deepEqual(
    [...(id3 ?? [])],
    [
      ["songname", "123456789012345678901234567890"],
      ["artist", "café"],
      ["album", "Al bum"],
      ["year", "1999"],
      ["comment", "123456789012345678901234567890"],
      ["genre", "255"],
    ],
  );
  assert.equal(read(v1([], 9, 0))?.track, "9");
  assert.equal(hasId3v1(bytes), true);
  // Only the end of a whole file is one's.
  assert.equal(readId3(bytes, false), null);
  assert.equal(readId3(bytes.subarray(0, 127), true), null);
});

test("ID3v2's text frames by id and by name, every comment, and nothing else", () => {
  const id3 = readId3(
    tag([
      frame("TCON", "\0(12)"),
      frame("TXXX", "\0desc\0value"),
      frame("WXXX", "\0d\0http://x"),
      frame("USLT", "\0engd\0lyrics"),
      frame("TIT2", "\0one\0two"),
      frame("TIT2", "\0again"),
      frame("COMM", "\0engd\0one"),
      frame("COMM", "\0deud2\0two"),
      frame("PRIV", "p\0q"),
      frame("TYER", ""),
      frame("T123", "\0digits"),
      frame("tit2", "\0low"),
    ]),
    false,
  );
  assert.deepEqual(
    [...(id3 ?? [])],
    [
      ["genre", "(12)"],
      ["TCON", "(12)"],
      ["TXXX", "value"],
      ["WXXX", "http://x"],
      ["songname", "again"],
      ["TIT2", "again"],
      ["comment", "two"],
      ["COMM", ["one", "two"]],
      ["T123", "digits"],
    ],
  );
});

test("ID3v2's encodings: UTF-16 big endian without a little endian mark, UTF-8, none past them", () => {
  const text = (body: Uint8Array) => read(tag([frame("TALB", body)]))?.album;
  assert.equal(text(encoded(0, latin1("caf\u00e9"))), "café");
  assert.equal(text(encoded(1, latin1("\xff\xfe"), utf16("u\u4e00\0more"))), "u\u4e00");
  assert.equal(text(encoded(1, latin1("\xfe\xff"), utf16("be").swap16())), "\ufeffbe");
  assert.equal(text(encoded(1, utf16("be").swap16())), "be");
  assert.equal(text(encoded(2, utf16("b\u4e00").swap16())), "b\u4e00");
  assert.equal(text(encoded(3, Buffer.from("t\u4e00"))), "t\u4e00");
  assert.equal(text(encoded(5, latin1("enc5"))), undefined);
});

test("ID3v2.4 and an extended header are read, ID3v2.2 is not, nor past a compressed frame", () => {
  const long = "y".repeat(200);
  assert.deepEqual(
    read(tag([frame("TPE1", `\0${long}`, { version: 4 }), frame("TDRC", "\x032004")], 4)),
    { artist: long, TPE1: long, TDRC: "2004" },
  );
  const extended = concat(size(6, 8), Buffer.alloc(6));
  assert.deepEqual(read(tag([extended, frame("TIT2", "\0ext")], 3, 0x40)), {
    songname: "ext",
    TIT2: "ext",
  });
  assert.equal(read(tag([latin1("TT2\0\0\x04\0two")], 2)), null);
  assert.deepEqual(
    read(tag([frame("TIT2", "\0zlib", { flags: [0, 0x80] }), frame("TPE1", "\0after")])),
    {},
  );
  // Its padding ends it, and one with nothing in it is still a tag.
  assert.deepEqual(read(tag([Buffer.alloc(20), frame("TPE1", "\0after")])), {});
});

test("an ID3v2 is told once it is whole, over the same fields of an ID3v1", () => {
  const second = tag([frame("TIT2", "\0new")]);
  const bytes = concat(second, new Uint8Array(50), v1([[3, "old"]], 3, 5));
  assert.equal(readId3(bytes.subarray(0, second.length - 1), false), null);
  assert.deepEqual([...(readId3(bytes.subarray(0, second.length), false) ?? [])].length, 2);
  const id3 = read(bytes);
  assert.deepEqual([id3?.songname, id3?.TIT2, id3?.track, id3?.genre], ["new", "new", "3", "5"]);
});

test("a tag whose sizes lie reads no further than its end", () => {
  const whole = tag([frame("TIT2", "\0title"), frame("TPE1", "\0artist")]);
  for (let i = 0; i < whole.length; i++) {
    for (const value of [0, 0x7f, 0xff]) {
      const bytes = whole.slice();
      bytes[i] = value;
      readId3(bytes, true);
      readId3(bytes.subarray(0, i), true);
    }
  }
});
