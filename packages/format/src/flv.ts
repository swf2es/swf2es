// FLV files, read as they come: Adobe's Flash Video File Format
// Specification 10.1, annex E. A header, then tags of sound, video and
// script data, each with its time, and after each its size again. The
// frames go out as packets (packets.ts), without what FLV puts before
// them. What is wrong with a file is told and read past where that can be
// done; whether to play on is the player's to say.
import type {
  MediaPacket,
  SetupPacket,
  SoundCodec,
  SoundPacket,
  Timed,
  VideoCodec,
  VideoPacket,
} from "./packets.js";
import { type SoundFormat, soundFlags } from "./sound.js";

const SOUND = 8;
const VIDEO = 9;
const SCRIPT = 18;

/** "FLV", which a file starts with. */
const SIGNATURE = [0x46, 0x4c, 0x56];

/** The bytes of the file's header, of a tag's, and of the size before each tag, of the tag before it. */
const FILE_HEADER = 9;
const TAG_HEADER = 11;
const SIZE_BEFORE = 4;

/** The room a tag's body is given at first: most fit it. A longer one's grows as its bytes come. */
const ROOM = 0x10000;

const NONE = new Uint8Array(0);

/** The codecs of video by FLV's numbers. */
const VIDEO_CODECS: readonly VideoCodec[] = [
  "unknown",
  "unknown",
  "sorenson",
  "screen",
  "vp6",
  "vp6Alpha",
  "screen2",
  "h264",
];

/** The codecs of sound by FLV's numbers: 3 is PCM too, 4 and 5 Nellymoser and 14 MP3, at rates of their own. */
const SOUND_CODECS: readonly SoundCodec[] = [
  "pcm",
  "adpcm",
  "mp3",
  "pcm",
  "nellymoser",
  "nellymoser",
  "nellymoser",
  "alaw",
  "mulaw",
  "unknown",
  "aac",
  "speex",
  "unknown",
  "unknown",
  "mp3",
  "unknown",
];

/** The file's header: its version, 1 by the specification, and whether it says it has sound and video. */
export interface FlvHeader {
  version: number;
  sound: boolean;
  video: boolean;
}

/**
 * What a video tag says instead of giving a frame: that those up to
 * "seekEnd" are there only to be decoded, for a server's seek to show the
 * one it went to, or that the H.264 stream ends here.
 */
export interface FlvMark extends Timed {
  type: "mark";
  mark: "seekStart" | "seekEnd" | "sequenceEnd";
}

/** A tag that gives none of the others: of a type FLV does not have, encrypted, or too short for what it is. */
export interface FlvUnknown extends Timed {
  type: "unknown";
  /** Its first byte: the type in the low five bits, and 0x20 where it is encrypted. */
  tag: number;
  data: Uint8Array;
}

/**
 * Something wrong around the tag at `at`, which comes after this all the
 * same: the size before it is not that of the tag before it, or it is of
 * another stream than 0, the only one a file has.
 */
export interface FlvFault extends Timed {
  type: "fault";
  fault: "sizeBefore" | "streamId";
}

export type FlvItem = MediaPacket | FlvMark | FlvUnknown | FlvFault;

/** A tag's header. */
interface Tag extends Timed {
  first: number;
  size: number;
}

/**
 * Reads an FLV fed in pieces of any size. It keeps nothing of the tags it
 * gave: what a seek goes back to is the player's to keep, with an index of
 * the key frames' `time`s and `at`s if it wants one.
 */
export class FlvReader {
  /** Null until it has come, and for a reader that starts at a tag. */
  header: FlvHeader | null = null;
  /** Whether the bytes are no FLV: nothing more is read of them. */
  refused = false;

  /** The file's header, or the size before a tag and the tag's header, as far as it has come. */
  private readonly head = new Uint8Array(SIZE_BEFORE + TAG_HEADER);
  private readonly view = new DataView(this.head.buffer);
  private filled = 0;
  /** What the size before the next tag should be; -1 where no tag before it is known. */
  private sizeBefore = 0;
  /** The bytes still to pass over of a file header longer than this knows. */
  private skip = 0;
  /** The bytes of the pieces before this one. */
  private passed = 0;

  /** The tag whose body is coming, the body so far and its length. */
  private tag: Tag | null = null;
  private body = NONE;
  private got = 0;

  /**
   * `start` is where the bytes begin: at the file's header, or at a tag, as
   * where a script goes on with a stream after a seek. The rest of a file
   * is read again from any tag's `at` so.
   */
  constructor(private start: "header" | "tag" = "header") {
    if (start === "tag") {
      this.filled = SIZE_BEFORE;
      this.sizeBefore = -1;
    }
  }

  /** Whether the bytes so far end inside the file's header or a tag: where no more come, that one was cut short. */
  get cut(): boolean {
    const whole = this.start === "tag" ? SIZE_BEFORE : 0;
    return this.tag !== null || this.skip > 0 || this.filled > whole;
  }

  /** Whether they end inside a tag's body: Flash ends a file cut in a tag's header as a whole one, and not one cut there. */
  get inBody(): boolean {
    return this.tag !== null;
  }

  /**
   * The tags whole with `piece`, in the file's order. Their bytes are the
   * caller's to keep: the reader never writes to them again. They may be
   * views of `piece`, though, so that one must stay as it is from here on: a
   * caller who will write over it, as a script does over its ByteArray,
   * feeds a copy.
   */
  feed(piece: Uint8Array): FlvItem[] {
    const items: FlvItem[] = [];
    let at = 0;
    while (at < piece.length && !this.refused) {
      if (this.skip > 0) {
        const passed = Math.min(this.skip, piece.length - at);
        this.skip -= passed;
        at += passed;
      } else if (this.tag) {
        at = this.readBody(piece, at, this.tag, items);
      } else {
        at = this.readHead(piece, at, items);
      }
    }

    this.passed += piece.length;
    return items;
  }

  /** `head` filled from `piece` at `at`, and read once whole: where the piece goes on. */
  private readHead(piece: Uint8Array, at: number, items: FlvItem[]): number {
    const size = this.start === "header" ? FILE_HEADER : this.head.length;
    const end = Math.min(piece.length, at + size - this.filled);
    this.head.set(piece.subarray(at, end), this.filled);
    this.filled += end - at;
    // Told by the first three bytes, as Flash does: of a file of a few there may be no more.
    if (this.start === "header" && this.filled >= SIGNATURE.length) {
      this.refused = SIGNATURE.some((byte, i) => byte !== this.head[i]);
      if (this.refused) {
        // Nothing is being read, so nothing is cut short, wherever the piece ends.
        this.filled = 0;
        return piece.length;
      }
    }

    if (this.filled === size) {
      this.filled = 0;
      if (this.start === "header") {
        this.startFile();
      } else {
        this.startTag(this.passed + end - TAG_HEADER, items);
      }
    }

    return end;
  }

  private startFile(): void {
    const { head, view } = this;
    this.header = { version: head[3], sound: (head[4] & 4) !== 0, video: (head[4] & 1) !== 0 };
    this.skip = Math.max(0, view.getUint32(5) - FILE_HEADER);
    this.start = "tag";
  }

  private startTag(at: number, items: FlvItem[]): void {
    const { head, view } = this;
    const size = view.getUint32(4) & 0xffffff;
    // The highest byte comes last, and makes it a signed number.
    const time = (head[11] << 24) | (view.getUint32(8) >>> 8);
    if (this.sizeBefore >= 0 && view.getUint32(0) !== this.sizeBefore) {
      items.push({ type: "fault", fault: "sizeBefore", time, at });
    }

    if ((view.getUint32(11) & 0xffffff) !== 0) {
      items.push({ type: "fault", fault: "streamId", time, at });
    }

    this.sizeBefore = TAG_HEADER + size;
    const tag = { first: head[4], size, time, at };
    if (size === 0) {
      items.push(itemOf(tag, NONE));
    } else {
      this.tag = tag;
    }
  }

  /** `tag`'s body filled from `piece` at `at`, and read once whole: where the piece goes on. */
  private readBody(piece: Uint8Array, at: number, tag: Tag, items: FlvItem[]): number {
    const end = Math.min(piece.length, at + tag.size - this.got);
    let body = piece.subarray(at, end);
    if (body.length < tag.size) {
      const got = this.got + body.length;
      if (this.body.length < got) {
        // Never the tag's size at once, which may be 16 MB in a file of a few bytes.
        const room = new Uint8Array(Math.min(tag.size, Math.max(ROOM, got, this.body.length * 2)));
        room.set(this.body);
        this.body = room;
      }

      this.body.set(body, this.got);
      this.got = got;
      if (got < tag.size) {
        return end;
      }

      body = this.body;
    }

    this.tag = null;
    this.body = NONE;
    this.got = 0;
    items.push(itemOf(tag, body));
    return end;
  }
}

function itemOf(tag: Tag, body: Uint8Array): FlvItem {
  const { first, time, at } = tag;
  let item: FlvItem | null = null;
  // The two highest bits are for nothing, and the third says that the body is encrypted.
  switch (first & 0x3f) {
    case SOUND:
      item = soundItem(body, time, at);
      break;
    case VIDEO:
      item = videoItem(body, time, at);
      break;
    case SCRIPT:
      item = { type: "script", time, at, data: body };
      break;
  }

  return item ?? { type: "unknown", time, at, tag: first, data: body };
}

/** A sound tag's packet; null for one that is not whole. */
function soundItem(body: Uint8Array, time: number, at: number): SoundPacket | SetupPacket | null {
  if (body.length === 0) {
    return null;
  }

  const codec = SOUND_CODECS[body[0] >> 4];
  const format = samplesOf(codec, body[0]);
  if (codec !== "aac") {
    const data = codec === "unknown" ? body : body.subarray(1);
    return { type: "sound", time, at, codec, format, data };
  }

  switch (body[1]) {
    case 0:
      return { type: "setup", time, at, codec, description: body.subarray(2) };
    case 1:
      return { type: "sound", time, at, codec, format, data: body.subarray(2) };
    default:
      return null;
  }
}

/**
 * What `codec` decodes to, by its tag's flags, which are true of some
 * codecs alone: AAC's always say 44.1 kHz in stereo, Speex's 5.5 kHz.
 */
function samplesOf(codec: SoundCodec, flags: number): SoundFormat | null {
  const { format, sampleRate, sampleSize, channels } = soundFlags(flags);
  switch (codec) {
    case "pcm":
      return { sampleRate, sampleSize, channels };
    case "adpcm":
      return { sampleRate, sampleSize: 16, channels };
    case "mp3":
      return { sampleRate: format === 14 ? 8000 : sampleRate, sampleSize: 16, channels };
    case "nellymoser": {
      const rate = format === 4 ? 16000 : format === 5 ? 8000 : sampleRate;
      return { sampleRate: rate, sampleSize: 16, channels: 1 };
    }
    case "alaw":
    case "mulaw":
      return { sampleRate: 8000, sampleSize: 16, channels };
    case "speex":
      return { sampleRate: 16000, sampleSize: 16, channels: 1 };
    default:
      return null;
  }
}

/** A video tag's packet or mark; null for one that is not whole or says something unknown. */
function videoItem(
  body: Uint8Array,
  time: number,
  at: number,
): VideoPacket | SetupPacket | FlvMark | null {
  // 1 is a key frame, 2 one that is not, 3 one that nothing builds on, 4 a key frame a server
  // made, 5 none at all. "Enhanced" FLV has 8 and more, for codecs Flash never had.
  const kind = body.length === 0 ? 0 : body[0] >> 4;
  if (kind === 0 || kind > 5) {
    return null;
  }

  if (kind === 5) {
    // The last byte: by the specification H.264's packet type and delay come before it, but a
    // server may leave them out.
    switch (body.length > 1 ? body[body.length - 1] : -1) {
      case 0:
        return { type: "mark", time, at, mark: "seekStart" };
      case 1:
        return { type: "mark", time, at, mark: "seekEnd" };
      default:
        return null;
    }
  }

  const codec = VIDEO_CODECS[body[0] & 15] ?? "unknown";
  const frame = (data: Uint8Array, delay = 0, cut = 0): VideoPacket => ({
    type: "video",
    time,
    at,
    codec,
    key: kind === 1 || kind === 4,
    delay,
    cutWidth: cut >> 4,
    cutHeight: cut & 15,
    data,
  });
  switch (codec) {
    case "unknown":
      return frame(body);
    case "vp6":
    case "vp6Alpha":
      // With alpha its place in the data comes next, and stays: the decoder takes it, as from a SWF.
      return frame(body.subarray(2), 0, body.length > 1 ? body[1] : 0);
    case "h264":
      break;
    default:
      return frame(body.subarray(1));
  }

  if (body[1] === 2) {
    return { type: "mark", time, at, mark: "sequenceEnd" };
  }

  if (body.length < 5) {
    return null;
  }

  const data = body.subarray(5);
  switch (body[1]) {
    case 0:
      return { type: "setup", time, at, codec, description: data };
    case 1:
      // The delay is three bytes, signed.
      return frame(data, ((body[2] << 24) | (body[3] << 16) | (body[4] << 8)) >> 8);
    default:
      return null;
  }
}
