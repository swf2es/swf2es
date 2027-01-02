// An FLV's packets, all kept as they come, as a seek goes back to them, and
// where its key frames are.
import {
  FlvReader,
  type MediaPacket,
  type SetupPacket,
  type SoundCodec,
  type VideoCodec,
} from "@swf2es/format";
import { type Feed, type FeedEnd, type FeedState, type Place, Setups } from "./feed.js";

/** The bit of a tag's type that says its body is encrypted. */
const ENCRYPTED = 0x20;

export class FlvFeed implements Feed {
  end: FeedEnd | null = null;
  video: VideoCodec | null = null;
  sound: SoundCodec | null = null;
  readonly indexed = false;
  /** In the file's order, which is the order they play in. */
  private readonly packets: MediaPacket[] = [];
  /** The places of the key frames in `packets`. */
  private readonly keys: number[] = [];
  private readonly setups = new Setups();
  private readonly reader = new FlvReader();

  get state(): FeedState {
    const { refused, header } = this.reader;
    return refused ? "foreign" : header ? "plays" : "waits";
  }

  add(piece: Uint8Array): void {
    if (this.end !== null) {
      return;
    }

    for (const item of this.reader.feed(piece)) {
      switch (item.type) {
        case "video":
          this.video ??= item.codec;
          if (item.key) {
            this.keys.push(this.packets.length);
          }

          this.packets.push(item);
          break;
        case "sound":
          this.sound ??= item.codec;
          this.packets.push(item);
          break;
        case "setup":
          this.setups.add(this.packets.length, item);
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

  /** One that ends inside a tag's body is cut short as well. */
  finish(broken: boolean): void {
    this.end ??= broken || this.reader.inBody ? "cut" : "whole";
  }

  packet(index: number): MediaPacket | null {
    return this.packets[index] ?? null;
  }

  /**
   * At the first key frame at or after `time`, or, in a file of sound
   * alone, at the last sound at or before it; null where none has come. The
   * first of either is the file's start, script data and all.
   */
  seek(time: number): Place | null {
    const { packets, keys } = this;
    const placeOf = (index: number, { time }: MediaPacket) => ({ index, time, complete: true });
    if (this.video) {
      const key = keys.findIndex((index) => packets[index].time >= time);
      return key < 0 ? null : placeOf(key === 0 ? 0 : keys[key], packets[keys[key]]);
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

      found = placeOf(found ? i : 0, packet);
    }

    // The last that came is the one at or before it only where no more comes.
    return this.end === null ? null : found;
  }

  setupBefore(codec: SetupPacket["codec"], index: number): Uint8Array | null {
    return this.setups.before(codec, index);
  }

  hasFrames(from: number, to: number): boolean {
    return this.packets.slice(from, to).some(({ type }) => type === "video");
  }

  /** The time of the last key frame that came, 0 for none. */
  get lastKey(): number {
    const { keys, packets } = this;
    return keys.length === 0 ? 0 : packets[keys[keys.length - 1]].time;
  }

  rate(index: number): number {
    const [first] = this.packets;
    const last = this.packets[index - 1];
    const time = last ? last.time - first.time : 0;
    return time > 0 ? ((last.at - first.at) * 1000) / time : 0;
  }
}
