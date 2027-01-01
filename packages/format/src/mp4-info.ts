// What an MP4's index says to the stream's client: its onMetaData, by the
// names Flash gives it, and the tags a tool for music or films writes in
// its `udta` box, as Flash Player 32 tells them (measured).
import { readAacSetup } from "./aac.js";
import { boxesIn, boxIn, nameOf, viewOf } from "./mp4-boxes.js";
import { type Description, languageOf, type Mp4Movie, type Mp4Track } from "./mp4-movie.js";
import { SampleWalk } from "./mp4-samples.js";
import type { ClientValue, Named, NamedMatrix } from "./packets.js";

/** Every engine has it; this package takes no DOM types for it. */
declare class TextDecoder {
  constructor(encoding?: string);
  decode(bytes: Uint8Array): string;
}

type Fields = Record<string, ClientValue>;

const object = (fields: Fields): Named => ({ kind: "object", fields });
const named = (fields: Fields): Named => ({ kind: "array", fields });
const matrix = (numbers: readonly number[]): NamedMatrix => ({ kind: "matrix", numbers });

/** What an item's `data` box says its value is, and that of text in UTF-8, or in UTF-16. */
const WHOLE = 21;
const UTF8 = 1;
const UTF16 = 2;

/** 3GPP's titles in `udta`, whose names get their language. */
const TITLES: ReadonlySet<string> = new Set(["titl", "auth", "dscp", "cprt"]);

/** The tracks that are played, and where the index is in the file. */
export interface Played {
  /** The tracks that are played, one of pictures and one of sound at most. */
  played: readonly Mp4Track[];
  /** What `moov` has in it starts here. */
  at: number;
}

/** onMetaData's argument. */
export function metaDataOf(movie: Mp4Movie, { played, at }: Played): ClientValue {
  const video = played.find(({ codec }) => codec === "h264");
  const sound = played.find(({ codec }) => codec === "aac" || codec === "mp3");
  const lengths = played.map(({ length, scale }) => length / scale);
  const fields: Fields = { duration: Math.max(...lengths), moovposition: at };
  if (video) {
    const { width, height } = sizeOf(video);
    const { type, setup } = video.descriptions[0];
    const frame = new SampleWalk(tablesOf(video)).length;
    Object.assign(fields, {
      width,
      height,
      videocodecid: type,
      avcprofile: setup?.[1] ?? 0,
      avclevel: setup?.[3] ?? 0,
      videoframerate: frame > 0 ? video.scale / frame : 0,
    });
    if (tablesOf(video).keyed) {
      fields.seekpoints = seekPointsOf(video);
    }
  }

  if (sound) {
    const { type, setup, channels, rate } = sound.descriptions[0];
    const said = setup && readAacSetup(setup);
    Object.assign(fields, { audiocodecid: type, audiosamplerate: rate, audiochannels: channels });
    if (said) {
      fields.aacaot = said.type;
    }
  }

  // One whose setup data can't be read too, which has no more told of it.
  const videos = movie.tracks.filter(
    ({ descriptions, tables }) => tables && descriptions[0]?.type === "avc1",
  );
  fields.trackinfo = movie.tracks.map(trackInfoOf);
  fields.movieHeaderBoxMatrix = matrix(movie.matrix);
  if (videos.length > 0) {
    fields.trackHeaderBoxMatrix = videos.map((track) => matrix(track.matrix));
  }

  const tags = movie.about ? tagsIn(movie.about) : {};
  if (Object.keys(tags).length > 0) {
    fields.tags = named(tags);
  }

  return named(fields);
}

/** Only tracks with tables are played. */
const tablesOf = (track: Mp4Track) => track.tables as NonNullable<Mp4Track["tables"]>;

/**
 * The pictures' size as the track's matrix lays it, in whole numbers
 * without a sign: one turned round has absurd ones, which Flash tells too,
 * the height from the width already turned.
 */
export function sizeOf({ descriptions, matrix: [a, b, c, d] }: Mp4Track): {
  width: number;
  height: number;
} {
  const whole = (size: number) => Math.trunc(size < 0 ? size + 1 : size);
  const width = whole(a * descriptions[0].width + c * descriptions[0].height);
  return { width: width >>> 0, height: whole(b * width + d * descriptions[0].height) >>> 0 };
}

/** The key frames, their times in whole ms. */
function seekPointsOf(video: Mp4Track): ClientValue[] {
  const walk = new SampleWalk(tablesOf(video));
  return Array.from(tablesOf(video).keys, (key) => {
    walk.moveTo(key);
    const ms = Math.round((walk.time * 1000) / video.scale);
    return object({ time: ms / 1000, offset: walk.at });
  });
}

function trackInfoOf({ length, scale, language, tables, descriptions }: Mp4Track): Named {
  const described = tables ? descriptions.slice(0, 1).map(descriptionOf) : [];
  return object({ length, timescale: scale, language, sampledescription: described });
}

/** An entry's letters, and for text how it looks. */
function descriptionOf({ type, codec, data }: Description): Named {
  if (codec !== "text") {
    return object({ sampletype: type });
  }

  const view = viewOf(data);
  return object({
    sampletype: type,
    displayflags: view.getUint32(8),
    horizontaljustification: view.getUint8(12),
    verticaljustification: view.getUint8(13),
    backgroundcolor: view.getUint32(14),
    defaulttextbox: object({
      top: view.getInt16(18),
      left: view.getInt16(20),
      bottom: view.getInt16(22),
      right: view.getInt16(24),
    }),
    defaultstyle: object({
      startchar: view.getUint16(26),
      endchar: view.getUint16(28),
      fontid: view.getUint16(30),
      facestyleflags: view.getUint8(32),
      fontsize: view.getUint8(33),
      textcolor: view.getUint32(34),
    }),
  });
}

/** The tags in `udta`: iTunes' list, and 3GPP's titles by their name and language. */
function tagsIn(about: Uint8Array): Fields {
  const tags: Fields = {};
  const meta = boxIn(about, "meta");
  // In MP4 it has a version before its boxes, in QuickTime none.
  const bare = meta && meta.length >= 8 && nameOf(viewOf(meta).getUint32(4)) === "hdlr";
  const list = meta && boxIn(meta, "ilst", bare ? 0 : 4);
  for (const { type, data } of list ? boxesIn(list) : []) {
    const name = nameOf(type);
    const value = tagOf(name, data);
    if (value !== null) {
      tags[name] = value;
    }
  }

  for (const { type, data } of boxesIn(about)) {
    const name = nameOf(type);
    if (TITLES.has(name) && data.length >= 6) {
      tags[`${name}-${languageOf(viewOf(data).getUint16(4))}`] = textOf(data.subarray(6));
    }
  }

  return tags;
}

/** The value of the item `name`; null for one that is of no kind known. */
function tagOf(name: string, item: Uint8Array): ClientValue | null {
  const box = boxIn(item, "data");
  if (!box || box.length < 8) {
    return null;
  }

  const kind = viewOf(box).getUint32(0) & 0xffffff;
  const data = box.subarray(8);
  const view = viewOf(data);
  switch (name) {
    case "covr":
      return [data];
    case "trkn":
    case "disk":
      // Which of how many.
      return data.length < 6 ? null : [view.getUint16(2), view.getUint16(4)];
  }

  switch (kind) {
    case UTF8:
    case UTF16:
      return textOf(data, kind === UTF16);
    case WHOLE:
    case 0:
      return wholeOf(data);
    default:
      return null;
  }
}

/** The whole number `data` is, of 4 bytes at most. */
const wholeOf = (data: Uint8Array): number | null =>
  data.length === 0 || data.length > 4 ? null : data.reduce((value, byte) => value * 256 + byte, 0);

const utf8 = new TextDecoder();
const utf16 = new TextDecoder("utf-16be");

/** `data` as text, up to a zero where it has one: in UTF-16 where it is `wide` or starts with its mark. */
export function textOf(data: Uint8Array, wide = false): string {
  const marked = data[0] === 0xfe && data[1] === 0xff;
  const text = (wide || marked ? utf16 : utf8).decode(data);
  const end = text.indexOf("\0");
  return end < 0 ? text : text.slice(0, end);
}
