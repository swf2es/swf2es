// What a stream has of its file: packets, asked for by their place, in the
// order they play in. This is all that knows what kind of file it is: an
// FLV's are in the file so (flv-feed.ts), an MP4's are found by its index
// (mp4-feed.ts), and those of the bytes a script gives are an FLV's that
// has no end (appended-feed.ts). What comes after it is written once for all.
import type { MediaPacket, SetupPacket, SoundCodec, VideoCodec } from "@swf2es/format";

/**
 * What is made of a file: "waits" till it is known, "plays", or why it does
 * not: "foreign" for one that is of another kind, "broken" for an MP4 whose
 * index is not whole, "unplayable" for one without a track that can be.
 */
export type FeedState = "waits" | "plays" | "foreign" | "broken" | "unplayable";

/**
 * How a file ended: whole; "cut" short, after which Flash waits for the
 * rest for good; or "closed" by an encrypted tag, past which it reads
 * nothing.
 */
export type FeedEnd = "whole" | "cut" | "closed";

/** A place to play from after a seek. */
export interface Place {
  /** The packet to go on with, which may not have come yet, and the time it is then, in ms. */
  index: number;
  time: number;
  /** Whether Seek.Complete is told of it. */
  complete: boolean;
}

export interface Feed {
  readonly state: FeedState;
  /** What its pictures and its sound are in, once that is known. */
  readonly video: VideoCodec | null;
  readonly sound: SoundCodec | null;
  /** Null while more may come than it gives now. */
  readonly end: FeedEnd | null;
  /**
   * Whether it knows where all is before that came: a seek goes anywhere
   * then, and one past the end changes nothing of what plays.
   */
  readonly indexed: boolean;
  /** What Seek.InvalidTime tells for a time past the end, in ms. */
  readonly lastKey: number;

  /** `piece` after what came: its bytes are the feed's from then on. */
  add(piece: Uint8Array): void;
  /** Nothing more comes; `broken` where that is not the file's own end. */
  finish(broken: boolean): void;
  /**
   * The packet at `index`, counted on from the first; null where it has not
   * come, and where there is none. After a seek, none before its place is
   * asked for.
   */
  packet(index: number): MediaPacket | null;
  /** Where playing goes on from for a seek to `time`, in whole ms; null where there is nothing. */
  seek(time: number): Place | null;
  /** What the decoder of `codec` has to know for the packets from `index` on: null where none has come before them. */
  setupBefore(codec: SetupPacket["codec"], index: number): Uint8Array | null;
  /** Whether a picture's packet was given among those from `from` on, up to `to`. */
  hasFrames(from: number, to: number): boolean;
  /** How many bytes a second those before `index` have. */
  rate(index: number): number;
}

/** The setup data among a feed's packets, each at its place. */
export class Setups {
  private readonly places: { index: number; packet: SetupPacket }[] = [];

  add(index: number, packet: SetupPacket): void {
    this.places.push({ index, packet });
  }

  before(codec: SetupPacket["codec"], index: number): Uint8Array | null {
    const { places } = this;
    for (let i = places.length - 1; i >= 0; i--) {
      const { packet } = places[i];
      if (places[i].index < index && packet.codec === codec) {
        return packet.description;
      }
    }

    return null;
  }

  /** Nothing before `index` is asked for any more: of each codec the last one before it stays. */
  release(index: number): void {
    const { places } = this;
    const passed = places.findIndex((place) => place.index >= index);
    const last = new Map<SetupPacket["codec"], { index: number; packet: SetupPacket }>();
    for (const place of places.splice(0, passed < 0 ? places.length : passed)) {
      last.set(place.packet.codec, place);
    }

    places.unshift(...last.values());
  }
}
