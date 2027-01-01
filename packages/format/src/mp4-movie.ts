// An MP4's index, its `moov` box: the tracks, what each is in and where its
// samples are (ISO/IEC 14496-12, -14 and -15, and 3GPP TS 26.245 for text).
// Which of them Flash Player 32 plays was measured: what a track is, the
// description of its samples says, not its handler, and no edit list, flag
// or group of tracks is looked at.
import { readAacSetup } from "./aac.js";
import { boxesIn, boxIn, long, nameOf, viewOf } from "./mp4-boxes.js";
import { SampleTables } from "./mp4-samples.js";

/** The most tracks that are read, and the most descriptions of one's samples. */
const MOST = 256;

/** What a track's samples are for the player; null where it plays none of them. */
export type Mp4Codec = "h264" | "aac" | "mp3" | "text" | "amf0" | null;

/** How a track's samples are coded, an entry of its `stsd` box. */
export interface Description {
  /** Its four letters. */
  type: string;
  codec: Mp4Codec;
  /** What H.264's or AAC's decoder has to know. */
  setup: Uint8Array | null;
  /** The pictures' size as they are coded. */
  width: number;
  height: number;
  /** The sound's channels and samples a second. */
  channels: number;
  rate: number;
  data: Uint8Array;
}

export interface Mp4Track {
  /** Its place in the file, counted from 0. */
  place: number;
  /** How many of its units a second has, how long it is in them, and its language's three letters. */
  scale: number;
  length: number;
  language: string;
  codec: Mp4Codec;
  descriptions: Description[];
  /** Null where it has none that can be used. */
  tables: SampleTables | null;
  /** How its pictures lie: a, b, c, d, tx and ty. */
  matrix: readonly number[];
}

export interface Mp4Movie {
  tracks: Mp4Track[];
  matrix: readonly number[];
  /** Its `udta` box, what it says of itself. */
  about: Uint8Array | null;
}

/** An entry's fields start after its reference to where the data is, 8 bytes; the boxes in it after the fields. */
const VIDEO_FIELDS = 78;
const SOUND_FIELDS = [28, 44, 64];
const TEXT_FIELDS = 38;
const ENTRY_FIELDS = 8;

/** MP4's numbers for MP3, of MPEG-1 and of MPEG-2. */
const MP3_TYPES: ReadonlySet<number> = new Set([0x6b, 0x69]);

const NO_MATRIX: readonly number[] = [1, 0, 0, 1, 0, 0];

/** The tags of MPEG-4's descriptors (ISO/IEC 14496-1, 7.2.2.1). */
const STREAM = 3;
const DECODER = 4;
const DECODER_SETUP = 5;

export function readMovie(moov: Uint8Array): Mp4Movie {
  const tracks: Mp4Track[] = [];
  for (const { type, data } of boxesIn(moov)) {
    if (nameOf(type) === "trak" && tracks.length < MOST) {
      tracks.push(readTrack(data, tracks.length));
    }
  }

  return {
    tracks,
    matrix: matrixOf(boxIn(moov, "mvhd"), 36, 48),
    about: boxIn(moov, "udta"),
  };
}

function readTrack(trak: Uint8Array, place: number): Mp4Track {
  const media = boxIn(trak, "mdia");
  const samples = boxIn(boxIn(media, "minf"), "stbl");
  const descriptions: Description[] = [];
  for (const { type, data } of boxesIn(boxIn(samples, "stsd") ?? trak.subarray(0, 0), 8)) {
    if (descriptions.length < MOST) {
      descriptions.push(describe(nameOf(type), data));
    }
  }

  const head = headOf(boxIn(media, "mdhd"));
  const tables = samples && head.scale > 0 && head.length > 0 ? SampleTables.of(samples) : null;
  return {
    place,
    ...head,
    codec: descriptions[0]?.codec ?? null,
    descriptions,
    tables,
    matrix: matrixOf(boxIn(trak, "tkhd"), 40, 52),
  };
}

/** What an `mdhd` box says; nothing where there is none. */
function headOf(box: Uint8Array | null): { scale: number; length: number; language: string } {
  const wide = box?.[0] === 1;
  if (!box || box.length < (wide ? 34 : 22)) {
    return { scale: 0, length: 0, language: "und" };
  }

  const view = viewOf(box);
  return {
    scale: view.getUint32(wide ? 20 : 12),
    length: wide ? long(view, 24) : view.getUint32(16),
    language: languageOf(view.getUint16(wide ? 32 : 20)),
  };
}

/** Three letters of five bits each. */
export const languageOf = (packed: number): string =>
  String.fromCharCode(...[10, 5, 0].map((shift) => 0x60 + ((packed >> shift) & 31)));

/** The matrix in `box` at `at`, or at `wide` where its times have 64 bits: in 16.16 numbers, its last column left out. */
function matrixOf(box: Uint8Array | null, at: number, wide: number): readonly number[] {
  const from = box?.[0] === 1 ? wide : at;
  if (!box || box.length < from + 36) {
    return NO_MATRIX;
  }

  const view = viewOf(box);
  return [0, 4, 12, 16, 24, 28].map((place) => view.getInt32(from + place) / 0x10000);
}

const describe = (type: string, data: Uint8Array): Description => ({
  type,
  codec: null,
  setup: null,
  width: 0,
  height: 0,
  channels: 0,
  rate: 0,
  data,
  ...fieldsOf(type, data),
});

/** What is played of an entry of `type`. */
function fieldsOf(type: string, data: Uint8Array): Partial<Description> {
  const view = viewOf(data);
  switch (type) {
    case "avc1": {
      const setup = boxIn(data, "avcC", VIDEO_FIELDS);
      if (!setup?.length) {
        return {};
      }

      return { codec: "h264", setup, width: view.getUint16(24), height: view.getUint16(26) };
    }
    case "mp4a":
      return data.length < SOUND_FIELDS[0] ? {} : soundOf(data, view.getUint16(8));
    case ".mp3":
      return data.length < SOUND_FIELDS[0] ? {} : mp3Of(data);
    case "tx3g":
      return boxIn(data, "ftab", TEXT_FIELDS) ? { codec: "text" } : {};
    case "amf0":
      return data.length < ENTRY_FIELDS ? {} : { codec: "amf0" };
    default:
      return {};
  }
}

/** MP3 tells its decoder all in its own frames. */
function mp3Of(data: Uint8Array): Partial<Description> {
  const view = viewOf(data);
  return { codec: "mp3", channels: view.getUint16(16), rate: view.getUint16(24) };
}

/** What the `esds` box of an `mp4a` entry says of its sound; QuickTime may have it in a `wave` box, after more fields. */
function soundOf(data: Uint8Array, version: number): Partial<Description> {
  const from = SOUND_FIELDS[version] ?? SOUND_FIELDS[0];
  const box = boxIn(data, "esds", from) ?? boxIn(boxIn(data, "wave", from), "esds");
  const stream = box && descriptorIn(box, STREAM, 4);
  if (!stream || stream.length < 3) {
    return {};
  }

  // The stream's number and its flags; what those say comes next is not in a file.
  const decoder = descriptorIn(stream, DECODER, 3);
  if (decoder && MP3_TYPES.has(decoder[0])) {
    return mp3Of(data);
  }

  // What is coded, how much room it needs and its rates come first.
  const setup = decoder && descriptorIn(decoder, DECODER_SETUP, 13);
  const said = setup && readAacSetup(setup);
  return said ? { codec: "aac", setup, channels: said.channels, rate: said.rate } : {};
}

/** What is in the first descriptor with `tag` in `data` from `at` on: its length has 7 bits in each byte. */
function descriptorIn(data: Uint8Array, tag: number, at: number): Uint8Array | null {
  let from = at;
  while (from + 1 < data.length) {
    const found = data[from++] === tag;
    let length = 0;
    for (let more = true; more && from < data.length; from++) {
      length = (length * 128 + (data[from] & 127)) % 0x10000000;
      more = data[from] > 127;
    }

    if (found) {
      return data.subarray(from, from + length);
    }

    from += length;
  }

  return null;
}
