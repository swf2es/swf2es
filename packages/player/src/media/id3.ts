// An MP3's ID3 tags as Flash gives them to AVM1's Sound.id3: ID3v1's fields
// by names of Flash's own, and the text frames of ID3v2.3 and 2.4 by their
// ids, those with such a name by it too. Everything here is measured in
// Flash Player 32: ID3v2.2 is not read, nor a tag past a compressed or
// encrypted frame, and unsynchronised text is left as it is.
import { avm1 } from "@swf2es/runtime";
import { id3Length } from "./mp3.js";

/** A tag's fields by name, in the order they were found; COMM has every comment's text. */
export type Id3 = Map<string, string | string[]>;

/** The names Flash gives frames beside their ids. */
const NAMES: Readonly<Record<string, string>> = {
  COMM: "comment",
  TALB: "album",
  TCON: "genre",
  TIT2: "songname",
  TPE1: "artist",
  TRCK: "track",
  TYER: "year",
};

const V1_LENGTH = 128;

const latin1 = new TextDecoder("windows-1252");
const little = new TextDecoder("utf-16le", { ignoreBOM: true });
const big = new TextDecoder("utf-16be", { ignoreBOM: true });
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * The tags of `bytes`, or null for none: an ID3v1 at the end, only where
 * they are `complete`, then an ID3v2 at the start, whose fields replace the
 * same ones of the first; that one only once it is whole.
 */
export function readId3(bytes: Uint8Array, complete: boolean): Id3 | null {
  const v1 = complete ? id3v1(bytes) : null;
  const length = id3Length(bytes, 0);
  const version = bytes[3];
  if (length === 0 || length > bytes.length || (version !== 3 && version !== 4)) {
    return v1;
  }

  const tag = v1 ?? new Map();
  readFrames(bytes.subarray(0, length), version, tag);
  return tag;
}

/** Whether `bytes` end in an ID3v1 tag. */
export function hasId3v1(bytes: Uint8Array): boolean {
  const at = bytes.length - V1_LENGTH;
  return at >= 0 && bytes[at] === 0x54 && bytes[at + 1] === 0x41 && bytes[at + 2] === 0x47;
}

function id3v1(bytes: Uint8Array): Id3 | null {
  if (!hasId3v1(bytes)) {
    return null;
  }

  const tag = bytes.subarray(bytes.length - V1_LENGTH);
  const text = (from: number, length: number) =>
    avm1.decodeLenient(untilZero(tag.subarray(from, from + length), 1)).trimEnd();
  const fields: Id3 = new Map([
    ["songname", text(3, 30)],
    ["artist", text(33, 30)],
    ["album", text(63, 30)],
    ["year", text(93, 4)],
    ["comment", text(97, 30)],
  ]);
  // ID3v1.1's: a comment of 28 characters at most leaves a zero and the track.
  if (tag[125] === 0) {
    fields.set("track", String(tag[126]));
  }

  return fields.set("genre", String(tag[127]));
}

/** An ID3v2 tag's frames set on `into`, each after the name Flash gives it. */
function readFrames(tag: Uint8Array, version: number, into: Id3): void {
  const view = new DataView(tag.buffer, tag.byteOffset, tag.length);
  const size = (at: number) =>
    version === 4
      ? (tag[at] << 21) | (tag[at + 1] << 14) | (tag[at + 2] << 7) | tag[at + 3]
      : view.getUint32(at);
  let at = 10;
  if (tag[5] & 0x40 && at + 4 <= tag.length) {
    // The extended header, whose size counts itself in ID3v2.4 alone.
    at += size(at) + (version === 4 ? 0 : 4);
  }

  while (at + 10 <= tag.length && tag[at] !== 0) {
    const id = String.fromCharCode(tag[at], tag[at + 1], tag[at + 2], tag[at + 3]);
    const end = at + 10 + size(at + 4);
    if (end > tag.length || tag[at + 9] & (version === 4 ? 0x0c : 0xc0)) {
      return;
    }

    const text = frameText(id, tag.subarray(at + 10, end));
    if (text !== null) {
      setFrame(into, id, text);
    }

    at = end;
  }
}

function setFrame(into: Id3, id: string, text: string): void {
  const name = NAMES[id];
  if (name) {
    into.set(name, text);
  }

  if (id !== "COMM") {
    into.set(id, text);
    return;
  }

  const comments = into.get(id);
  if (Array.isArray(comments)) {
    comments.push(text);
  } else {
    into.set(id, [text]);
  }
}

/** The text of a frame's `body`, or null for a frame Flash leaves out. */
function frameText(id: string, body: Uint8Array): string | null {
  const encoding = body[0];
  if (!(encoding <= 3)) {
    return null;
  }

  // What comes before the text: a language, and a description up to its zero.
  switch (id) {
    case "COMM":
      return decode(encoding, described(encoding, body.subarray(4)));
    case "TXXX":
      return decode(encoding, described(encoding, body.subarray(1)));
    case "WXXX":
      return decode(0, described(encoding, body.subarray(1)));
    default:
      return /^T[0-9A-Z]{3}$/.test(id) ? decode(encoding, body.subarray(1)) : null;
  }
}

const unitOf = (encoding: number): 1 | 2 => (encoding === 1 || encoding === 2 ? 2 : 1);

/** What follows a description's zero; nothing where it has none. */
function described(encoding: number, body: Uint8Array): Uint8Array {
  const unit = unitOf(encoding);
  return body.subarray(untilZero(body, unit).length + unit);
}

/** `bytes` up to the first zero of `unit` bytes. */
function untilZero(bytes: Uint8Array, unit: 1 | 2): Uint8Array {
  for (let i = 0; i + unit <= bytes.length; i += unit) {
    if (bytes[i] === 0 && bytes[i + unit - 1] === 0) {
      return bytes.subarray(0, i);
    }
  }

  return bytes;
}

/** Text up to its zero: UTF-16 is little endian after that mark alone, and big endian keeps its own mark. */
function decode(encoding: number, bytes: Uint8Array): string {
  const text = untilZero(bytes, unitOf(encoding));
  switch (encoding) {
    case 0:
      return latin1.decode(text);
    case 1:
      return text[0] === 0xff && text[1] === 0xfe
        ? little.decode(text.subarray(2))
        : big.decode(text);
    case 2:
      return big.decode(text);
    default:
      return utf8.decode(text);
  }
}
