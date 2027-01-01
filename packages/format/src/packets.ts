// What a reader of a video file gives, whichever file it reads: FLV
// (flv.ts) has H.264 and AAC in the same form as MP4 (mp4.ts), their setup
// too, so what comes after the readers, a stream's buffer, clock, seeks and
// decoders, is written once, for packets.
import type { SoundFormat } from "./sound.js";

/** A codec of pictures: "sorenson", "vp6" and "vp6Alpha" are VIDEO_CODECS' names (@swf2es/native/video). */
export type VideoCodec =
  | "sorenson"
  | "screen"
  | "screen2"
  | "vp6"
  | "vp6Alpha"
  | "h264"
  | "unknown";

/**
 * A codec of sound. "pcm" is SWF's: 16-bit samples with the low byte
 * first, 8-bit ones unsigned.
 */
export type SoundCodec =
  | "pcm"
  | "adpcm"
  | "mp3"
  | "nellymoser"
  | "alaw"
  | "mulaw"
  | "speex"
  | "aac"
  | "unknown";

/** What every packet says. */
export interface Timed {
  /**
   * When it is due, in ms, as the player's clock counts. FLV's are whole,
   * and may go back or be below 0, as the file has them. An MP4's track
   * counts in units of its own, a second in 90,000 say, so that its times
   * have fractions: each from its own count, `count * 1000 / scale`, never
   * added up from the one before, which would drift.
   */
  time: number;
  /**
   * Where it starts, in bytes from the first one fed: in FLV its tag, in an
   * MP4 its data. A script that feeds a stream itself is told it for each
   * key frame, to seek by.
   */
  at: number;
}

/** A frame of video, in the order they are decoded. */
export interface VideoPacket extends Timed {
  type: "video";
  codec: VideoCodec;
  /** Whether decoding can start at it, as the file says. */
  key: boolean;
  /** How many ms after `time` it is shown: H.264 may decode a frame before others shown earlier. */
  delay: number;
  /**
   * How many columns at the decoded picture's right, and rows at its
   * bottom, are not shown: VP6 codes whole blocks of 16 pixels.
   */
  cutWidth: number;
  cutHeight: number;
  /**
   * The frame as its decoder takes it: @swf2es/native/video its codecs',
   * WebCodecs an H.264 one, whose parts have their lengths before them. For
   * an unknown codec, all the file has of it.
   */
  data: Uint8Array;
}

/** A piece of sound: whole frames of MP3 or AAC, blocks of the others. */
export interface SoundPacket extends Timed {
  type: "sound";
  codec: SoundCodec;
  /** Its samples once decoded; null for AAC, whose setup says it, and for an unknown codec. */
  format: SoundFormat | null;
  /** As VideoPacket's. */
  data: Uint8Array;
}

/** What a decoder has to know before the packets of its codec that follow: H.264's and AAC's. */
export interface SetupPacket extends Timed {
  type: "setup";
  codec: "h264" | "aac";
  /**
   * WebCodecs' `description`: H.264's AVCDecoderConfigurationRecord, which
   * is MP4's `avcC`, or AAC's AudioSpecificConfig.
   */
  description: Uint8Array;
}

/**
 * Data for the stream's client: AMF0 values, a handler's name, as
 * "onMetaData", and its arguments. Not read here, as each of the player's
 * two virtual machines makes objects of its own of them.
 */
export interface ScriptPacket extends Timed {
  type: "script";
  data: Uint8Array;
}

/** Names and their values: an object's, or an Array's that has them in place of indexes. */
export interface Named {
  kind: "object" | "array";
  fields: Readonly<Record<string, ClientValue>>;
}

/** A matrix: a, b, c, d, tx and ty. */
export interface NamedMatrix {
  kind: "matrix";
  numbers: readonly number[];
}

/** A value for the stream's client, of which each virtual machine makes its own: a list is an Array, bytes a ByteArray. */
export type ClientValue =
  | number
  | string
  | Uint8Array
  | readonly ClientValue[]
  | Named
  | NamedMatrix;

/**
 * What a reader tells the stream's client of its own, as an MP4 has no
 * script data: what an FLV's onMetaData would say is all over its index.
 */
export interface InfoPacket extends Timed {
  type: "info";
  handler: string;
  /** Its argument, made once it is told: that of a long file has thousands of objects. */
  value: () => ClientValue;
  /** The pictures' size that it tells; null for none. */
  size: { width: number; height: number } | null;
}

/** The end of a file without sound: the last picture is shown until then. */
export interface EndPacket extends Timed {
  type: "end";
}

export type MediaPacket =
  | VideoPacket
  | SoundPacket
  | SetupPacket
  | ScriptPacket
  | InfoPacket
  | EndPacket;
