// An MP4's packets, made as they are asked for: its index says where each
// is, so a seek goes anywhere at once, and starts them anew from there.
import { type MediaPacket, Mp4Reader, type SetupPacket } from "@swf2es/format";
import { type Feed, type FeedEnd, type FeedState, type Place, Setups } from "./feed.js";

export class Mp4Feed implements Feed {
  readonly indexed = true;
  /** Flash tells this of every MP4. */
  readonly lastKey = 0;
  private readonly reader = new Mp4Reader();
  private finished: FeedEnd | null = null;
  /** Those given since the last seek, the first at the place `base`, so that no place is ever that of two. */
  private packets: MediaPacket[] = [];
  private base = 0;
  /** Whether a picture was among those before. */
  private framed = false;
  private setups = new Setups();
  /** How much data the packets up to each have. */
  private sums: number[] = [];

  get state(): FeedState {
    const { state } = this.reader;
    return state === "ready" ? "plays" : state;
  }

  get video(): "h264" | null {
    return this.reader.video;
  }

  get sound(): "aac" | "mp3" | null {
    return this.reader.sound;
  }

  /** With the last packet given it is whole, whatever bytes still come. */
  get end(): FeedEnd | null {
    return this.reader.over ? "whole" : this.finished;
  }

  add(piece: Uint8Array): void {
    this.reader.feed(piece);
  }

  /** One that lacks some of its frames ends before them as a whole one does (Flash Player 32). */
  finish(broken: boolean): void {
    this.reader.finish();
    this.finished = broken ? "cut" : "whole";
  }

  packet(index: number): MediaPacket | null {
    const { packets, base } = this;
    while (index >= base + packets.length) {
      const packet = this.reader.next();
      if (!packet) {
        return null;
      }

      if (packet.type === "setup") {
        this.setups.add(base + packets.length, packet);
      }

      const size = "data" in packet ? packet.data.length : 0;
      this.sums.push((this.sums[packets.length - 1] ?? 0) + size);
      packets.push(packet);
    }

    return packets[index - base] ?? null;
  }

  /** At the last key frame, or in a file of sound alone the last sound, at or before `time`. */
  seek(time: number): Place | null {
    const place = this.reader.seek(time);
    if (!place) {
      return null;
    }

    const next = this.base + this.packets.length;
    this.framed = this.hasFrames(0, next);
    this.base = next;
    this.packets = [];
    this.sums = [];
    this.setups = new Setups();
    // Told where the time asked for is that of the very frame, as by Flash.
    return { index: this.base, time: place.time, complete: place.exact };
  }

  setupBefore(codec: SetupPacket["codec"], index: number): Uint8Array | null {
    return this.setups.before(codec, index);
  }

  hasFrames(from: number, to: number): boolean {
    const { packets, base, framed } = this;
    const given = packets.slice(Math.max(0, from - base), Math.max(0, to - base));
    return (framed && from < base) || given.some(({ type }) => type === "video");
  }

  rate(index: number): number {
    const [first] = this.packets;
    const place = index - this.base - 1;
    const last = this.packets[place];
    const time = last ? last.time - first.time : 0;
    return time > 0 ? (this.sums[place] * 1000) / time : 0;
  }
}
