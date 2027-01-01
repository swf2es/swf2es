// MP4 files (and F4V, M4V, M4A and MOV ones), read as they come: ISO/IEC
// 14496-12. The index, a `moov` box, says where each frame is and when it
// is due; it comes first or last, and nothing plays before it. From then on
// the packets (packets.ts) are made one at a time as they are asked for,
// each once its bytes are there, in the order they play in, whatever order
// the file has them in. What Flash Player 32 plays of such a file was
// measured; fragments, encrypted tracks and edit lists are not among it.
import { boxHeader, nameOf } from "./mp4-boxes.js";
import { metaDataOf, sizeOf, textOf } from "./mp4-info.js";
import { type Mp4Track, readMovie } from "./mp4-movie.js";
import { SampleWalk } from "./mp4-samples.js";
import type { ClientValue, InfoPacket, MediaPacket } from "./packets.js";

/**
 * What is known of a file: nothing yet, "foreign" for one that is no MP4,
 * "broken" where its index never came whole, "unplayable" for an index
 * without a track that plays here, and "ready".
 */
export type Mp4State = "waits" | "foreign" | "broken" | "unplayable" | "ready";

/** Where a seek goes. */
export interface Mp4Place {
  /** The time of what it goes on with, in ms. */
  time: number;
  /** Whether the time asked for is within that frame. */
  exact: boolean;
}

/** What a file's first box may be: Flash tells an MP4 by that alone. */
const FIRST: ReadonlySet<string> = new Set(["ftyp", "moov", "wide"]);

/** What a box starts with in a `uuid` one: XMP's number. */
const XMP = [
  0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac,
];

/** The most tracks of text and of script data that are played. */
const MOST_TEXTS = 16;

/**
 * How many bytes a sample counts for besides its own, and how many times
 * what came of the file all those given may be: tables can name the same
 * bytes over and over, to keep a player busy for hours with a small file.
 */
const SAMPLE_COST = 16;
const MOST_TIMES = 4;

/** A track that is played, and where its walk is. */
interface Playing {
  track: Mp4Track;
  walk: SampleWalk;
  /** The setup data that was given last; null where that is still to come. */
  setup: Uint8Array | null;
}

export class Mp4Reader {
  state: Mp4State = "waits";
  /** What its pictures and its sound are in; null for none, and before it is ready. */
  video: "h264" | null = null;
  sound: "aac" | "mp3" | null = null;

  private readonly bytes = new Bytes();
  private complete = false;
  /** Where the next box starts, and whether one with the frames was passed. */
  private at = 0;
  private passed = false;

  /** The tracks that are played: the pictures first, where there are any, then the sound, and text and script data, which a file may have alone. */
  private readonly playing: Playing[] = [];
  /** When all was played, in ms: the last of them starts, or ends in a file of pictures without sound; and where the last one ends. */
  private end = 0;
  private endAt = 0;
  /** What is told before the first sample: what the index says, and the file's XMP. */
  private info: InfoPacket | null = null;
  private xmp: InfoPacket | null = null;
  private infoLeft = true;
  private xmpLeft = true;
  /** Whether the end of a file without sound is still to be given. */
  private endLeft = false;
  /** What the samples given since the last seek cost. */
  private cost = 0;

  /** `piece` after what came: its bytes are the reader's from then on, as the packets may be views of them. */
  feed(piece: Uint8Array): void {
    this.bytes.add(piece);
    this.readBoxes();
  }

  /** No more bytes come. */
  finish(): void {
    this.complete = true;
    this.readBoxes();
    // Of fewer bytes than a box's header nothing is known to the end.
    if (this.state === "waits" && this.bytes.length >= 8) {
      this.state = "broken";
    }
  }

  /** Whether the last packet was given: no byte that comes matters any more. */
  get over(): boolean {
    return (
      this.state === "ready" &&
      !this.infoLeft &&
      !this.endLeft &&
      this.playing.every(({ walk }) => walk.over)
    );
  }

  /**
   * The next packet in the order they play in; null where its bytes have
   * not come, and where there is none. One that is not in the file ends it
   * there, as Flash has it, though others come after it.
   */
  next(): MediaPacket | null {
    if (this.state !== "ready") {
      return null;
    }

    if (this.infoLeft) {
      this.infoLeft = false;
      return this.info;
    }

    let next: Playing | null = null;
    let time = Number.POSITIVE_INFINITY;
    for (const playing of this.playing) {
      const due = dueOf(playing);
      if (!playing.walk.over && due < time) {
        next = playing;
        time = due;
      }
    }

    if (next) {
      return this.sampleOf(next, time);
    }

    const { endLeft } = this;
    this.endLeft = false;
    return endLeft ? { type: "end", time: this.end, at: this.endAt } : null;
  }

  /**
   * Go on from where a seek to `time`, in whole ms, leads: the last key
   * frame at or before it, or the last sound in a file of sound alone,
   * whether their bytes have come or not. Null for a time past the end.
   * From the first sample on all is told again.
   */
  seek(time: number): Mp4Place | null {
    const end = Math.round(this.end);
    if (this.state !== "ready" || time > end) {
      return null;
    }

    const [{ walk, track }, ...others] = this.playing;
    const { tables } = walk;
    // Flash's times are whole ms: a frame at 33.4 is at 33. The start is the first of all that are at 0.
    let index = time === 0 ? 0 : tables.before(((time + 0.5) * track.scale) / 1000);
    if (this.video) {
      const ended = time === end && time > 0 && !this.sound;
      index = ended ? tables.count : tables.keyBefore(index);
    }

    walk.moveTo(index);
    const from = dueOf(this.playing[0]);
    const exact = !walk.over && time < ((walk.time + walk.length) * 1000) / track.scale;
    for (const other of others) {
      // What plays at the very time, or next after it.
      const { walk: later } = other;
      later.moveTo(later.tables.before((from * other.track.scale) / 1000));
      while (!later.over && dueOf(other) < from) {
        later.next();
      }
    }

    for (const playing of this.playing) {
      playing.setup = null;
      passEmpty(playing.walk);
    }

    this.infoLeft = index === 0;
    this.xmpLeft = index === 0;
    this.endLeft = !this.sound;
    this.cost = 0;
    return { time: from, exact };
  }

  /** The boxes of the file itself that are whole, up to the index and the frames. */
  private readBoxes(): void {
    const { bytes } = this;
    while (this.state === "waits" || (this.state === "ready" && !this.passed)) {
      const start = bytes.read(this.at, Math.min(16, bytes.length - this.at));
      const box = start && boxHeader(start);
      if (!start || !box) {
        if (start && start.length === 16) {
          // No box: nothing that comes after it is found.
          this.at = Number.POSITIVE_INFINITY;
        }

        return;
      }

      const name = nameOf(box.type);
      if (this.at === 0 && !FIRST.has(name)) {
        this.state = "foreign";
        return;
      }

      const from = this.at + box.header;
      const end = box.size > 0 ? this.at + box.size : this.complete ? bytes.length : Infinity;
      if (name === "moov" || name === "uuid") {
        const data = bytes.read(from, end - from);
        if (!data) {
          return;
        }

        if (name === "moov") {
          // Of more than one the first counts.
          if (this.state === "waits") {
            this.open(data, from);
          }
        } else if (XMP.every((byte, i) => byte === data[i])) {
          const text = textOf(data.subarray(XMP.length));
          this.xmp = infoOf("onXMPData", 0, from, () => ({
            kind: "array",
            fields: { data: text },
          }));
        }
      }

      this.passed ||= name === "mdat";
      this.at = end;
    }
  }

  /** The index, whose content is `moov`, is there. */
  private open(moov: Uint8Array, at: number): void {
    const movie = readMovie(moov);
    const played = movie.tracks.filter((track) => track.tables !== null);
    const video = played.find(({ codec }) => codec === "h264") ?? null;
    const sound = played.find(({ codec }) => codec === "aac" || codec === "mp3") ?? null;
    // All of text, but of script data the first alone, as Flash has it.
    const script = played.find(({ codec }) => codec === "amf0");
    const texts = played.filter((track) => track.codec === "text" || track === script);
    if (!video && !sound && texts.length === 0) {
      this.state = "unplayable";
      return;
    }

    this.state = "ready";
    this.video = video && "h264";
    this.sound = sound?.codec === "mp3" ? "mp3" : sound && "aac";
    this.endLeft = !sound;
    const chosen = [video, sound, ...texts.slice(0, MOST_TEXTS)].filter((track) => track !== null);
    for (const track of chosen) {
      if (track.tables) {
        const walk = new SampleWalk(track.tables);
        if (track === video || track === sound || !(video || sound)) {
          const last = new SampleWalk(track.tables);
          last.moveTo(track.tables.count - 1);
          const end = last.time + (track === video && !sound ? last.length : 0);
          this.end = Math.max(this.end, (end * 1000) / track.scale);
          this.endAt = last.at + last.size;
        }

        passEmpty(walk);
        this.playing.push({ track, walk, setup: null });
      }
    }

    const size = video && pictureSize(video);
    this.info = infoOf("onMetaData", 0, at, () => metaDataOf(movie, { played: chosen, at }), size);
  }

  /** The sample `playing` is at, which is due at `time`, or what comes before it. */
  private sampleOf(playing: Playing, time: number): MediaPacket | null {
    const { track, walk } = playing;
    const { at, size } = walk;
    const cost = this.cost + size + SAMPLE_COST;
    const data = cost > MOST_TIMES * this.bytes.length ? null : this.bytes.read(at, size);
    if (!data) {
      return null;
    }

    const { xmp, xmpLeft } = this;
    this.xmpLeft = false;
    if (xmp && xmpLeft) {
      return xmp;
    }

    // One that cannot be used has the first's, as in Flash.
    const [first] = track.descriptions;
    const { setup } = track.descriptions[walk.description] ?? first;
    const { codec } = first;
    const known = setup ?? first.setup;
    if (known && known !== playing.setup && (codec === "h264" || codec === "aac")) {
      playing.setup = known;
      return { type: "setup", time, at, codec, description: known };
    }

    const key = walk.isKey;
    const delay = (walk.shift * 1000) / track.scale;
    this.cost = cost;
    walk.next();
    passEmpty(walk);
    switch (codec) {
      case "h264":
        return { type: "video", time, at, codec, key, delay, cutWidth: 0, cutHeight: 0, data };
      case "text":
        return infoOf("onTextData", time, at, () => textDataOf(data, track.place));
      case "amf0":
        return { type: "script", time, at, data };
      case "mp3": {
        const channels = first.channels === 1 ? 1 : 2;
        const format = { sampleRate: first.rate, sampleSize: 16, channels } as const;
        return { type: "sound", time, at, codec, format, data };
      }
      default:
        return { type: "sound", time, at, codec: "aac", format: null, data };
    }
  }
}

/** When the sample a track is at is due, in ms. */
const dueOf = ({ walk, track }: Playing): number => (walk.time * 1000) / track.scale;

const infoOf = (
  handler: string,
  time: number,
  at: number,
  value: () => ClientValue,
  size: InfoPacket["size"] = null,
): InfoPacket => ({ type: "info", handler, time, at, value, size });

/** A sample of text: its length in two bytes, the text, and how it looks, which is not told. */
function textDataOf(data: Uint8Array, trackid: number): ClientValue {
  const length = data.length < 2 ? 0 : data[0] * 256 + data[1];
  return { kind: "array", fields: { text: textOf(data.subarray(2, 2 + length)), trackid } };
}

/** The size that onMetaData tells, where there can be such pictures. */
function pictureSize(video: Mp4Track): InfoPacket["size"] {
  const size = sizeOf(video);
  const real = size.width > 0 && size.height > 0 && (size.width | size.height) > 0;
  return real ? size : null;
}

/** On to the next sample with any bytes: those without are told to nobody. */
function passEmpty(walk: SampleWalk): void {
  while (!walk.over && walk.size === 0) {
    walk.next();
  }
}

/** Pieces shorter than this are brought together in blocks of BLOCK bytes, as a file may come a byte at a time. */
const SHORT = 0x4000;
const BLOCK = 0x10000;

/**
 * The bytes of a file as they came. They take up twice its length at most: what a block is left
 * without is less than the piece that did not fit in.
 */
class Bytes {
  /** How many came. */
  length = 0;
  private readonly blocks: Uint8Array[] = [];
  /** Where in the file each block starts. */
  private readonly starts: number[] = [];
  /** How many bytes more the last block takes. */
  private room = 0;

  add(piece: Uint8Array): void {
    const { blocks } = this;
    if (piece.length > this.room) {
      this.room = piece.length < SHORT ? BLOCK : 0;
      blocks.push(this.room > 0 ? new Uint8Array(BLOCK) : piece);
      this.starts.push(this.length);
    }

    if (this.room > 0) {
      const block = blocks[blocks.length - 1];
      block.set(piece, block.length - this.room);
      this.room -= piece.length;
    }

    this.length += piece.length;
  }

  /** The `size` bytes at `at`, a copy only where they came in more than one block; null where not all have come. */
  read(at: number, size: number): Uint8Array | null {
    const { blocks, starts } = this;
    if (!(size >= 0 && at + size <= this.length)) {
      return null;
    }

    let low = 0;
    let high = blocks.length;
    while (low + 1 < high) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= at) {
        low = middle;
      } else {
        high = middle;
      }
    }

    const from = at - starts[low];
    if (low + 1 === blocks.length || at + size <= starts[low + 1]) {
      return blocks[low].subarray(from, from + size);
    }

    const data = new Uint8Array(size);
    for (let got = 0, block = low; got < size; block++) {
      const start = Math.max(0, at - starts[block]);
      const end = block + 1 === blocks.length ? this.length : starts[block + 1];
      const part = blocks[block].subarray(start, Math.min(end, at + size) - starts[block]);
      data.set(part, got);
      got += part.length;
    }

    return data;
  }
}
