// What a stream's file has given so far: its packets, all kept, as a seek
// goes back to them, and where its key frames are. The one part of a stream
// that knows what kind of file it is; an MP4's would give the same.
import {
  FlvReader,
  type MediaPacket,
  type SetupPacket,
  type SoundPacket,
  type VideoPacket,
} from "@swf2es/format";

/**
 * How a file ended: whole; "cut" inside a tag's body, after which Flash
 * waits for the rest for good; or "closed" by an encrypted tag, past which
 * it reads nothing.
 */
export type FeedEnd = "whole" | "cut" | "closed";

/** The bit of a tag's type that says its body is encrypted. */
const ENCRYPTED = 0x20;

/** A place to play from: the packet to go on with, and the time it is then. */
export interface Place {
  index: number;
  time: number;
}

export class Feed {
  /** In the file's order, which is the order they play in. */
  readonly packets: MediaPacket[] = [];
  /** Null while more may come. */
  end: FeedEnd | null = null;
  /** The first frame and the first sound that came: whether it has any, and of what codec. */
  video: VideoPacket | null = null;
  sound: SoundPacket | null = null;
  /** The places of the key frames in `packets`, and of what decoders have to know before the packets after it. */
  private readonly keys: number[] = [];
  private readonly setups: number[] = [];
  private readonly reader = new FlvReader();

  /** Whether its header has come. */
  get started(): boolean {
    return this.reader.header !== null;
  }

  /** Whether it is no file that can be played. */
  get refused(): boolean {
    return this.reader.refused;
  }

  /** `piece` after what came: its bytes are the feed's from then on. */
  add(piece: Uint8Array): void {
    if (this.end !== null) {
      return;
    }

    for (const item of this.reader.feed(piece)) {
      switch (item.type) {
        case "video":
          this.video ??= item;
          if (item.key) {
            this.keys.push(this.packets.length);
          }

          this.packets.push(item);
          break;
        case "sound":
          this.sound ??= item;
          this.packets.push(item);
          break;
        case "setup":
          this.setups.push(this.packets.length);
          this.packets.push(item);
          break;
        case "script":
          this.packets.push(item);
          break;
        case "unknown":
          if (item.tag & ENCRYPTED) {
            this.end = "closed";
            return;
          }

          break;
      }
    }
  }

  /** Nothing more comes; `broken` where that is not the file's own end. */
  finish(broken: boolean): void {
    this.end ??= broken || this.reader.inBody ? "cut" : "whole";
  }

  /**
   * Where playing goes on from for a seek to `time`, in ms: at the first
   * key frame at or after it, or, in a file of sound alone, at the last
   * sound at or before it; null where none has come. The first of either
   * is the file's start, script data and all.
   */
  seek(time: number): Place | null {
    const { packets, keys } = this;
    if (this.video) {
      const key = keys.findIndex((index) => packets[index].time >= time);
      return key < 0 ? null : { index: key === 0 ? 0 : keys[key], time: packets[keys[key]].time };
    }

    let found: Place | null = null;
    for (let i = 0; i < packets.length; i++) {
      const packet = packets[i];
      if (packet.type !== "sound") {
        continue;
      }

      if (found && packet.time > time) {
        return found;
      }

      found = { index: found ? i : 0, time: packet.time };
    }

    // The last that came is the one at or before it only where no more comes.
    return this.end === null ? null : found;
  }

  /** What the decoder of `codec` has to know for the packets from `index` on: null where none has come before them. */
  setupBefore(codec: SetupPacket["codec"], index: number): Uint8Array | null {
    const { packets, setups } = this;
    for (let i = setups.length - 1; i >= 0; i--) {
      const setup = packets[setups[i]] as SetupPacket;
      if (setups[i] < index && setup.codec === codec) {
        return setup.description;
      }
    }

    return null;
  }

  /** The time of the last key frame that came, 0 for none. */
  get lastKey(): number {
    const { keys, packets } = this;
    return keys.length === 0 ? 0 : packets[keys[keys.length - 1]].time;
  }
}
