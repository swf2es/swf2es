// The bytes of an FLV that a script gives a stream itself
// (NetStream.appendBytes), in any pieces: its packets, each part of it put
// after the one before. What the stream plays of them it asks for as of a
// file's, by their place, but it never goes back: what it is done with is
// let go of, so that a stream fed for hours takes no more room.
import {
  type FlvHeader,
  type FlvItem,
  FlvReader,
  type MediaPacket,
  type SetupPacket,
  type SoundCodec,
  type VideoCodec,
} from "@swf2es/format";
import { type Feed, type FeedEnd, Setups } from "./feed.js";

/** A place to give bytes from again: its tag's own time, in ms, and where that starts, in bytes since the last reset. */
export interface SeekPoint {
  time: number;
  at: number;
}

/** What the packets so far are let go of in: one part in this many of those there are, or more at once. */
const SHARE = 8;

export class AppendedFeed implements Feed {
  readonly state = "plays";
  readonly indexed = false;
  readonly lastKey = 0;
  video: VideoCodec | null = null;
  sound: SoundCodec | null = null;
  /** "whole" once the script said so, "closed" where the bytes were no FLV: nothing is read any more. */
  end: FeedEnd | null = null;

  /** Those not let go of, the first at the place `base`. */
  private packets: MediaPacket[] = [];
  private base = 0;
  /** Whether a picture was among those before. */
  private framed = false;
  private setups = new Setups();
  /** The first and the last packet since the last clear(), by which rate() goes. */
  private first: SeekPoint | null = null;
  private latest: SeekPoint | null = null;

  private reader = new FlvReader();
  /** Whether an FLV's header is still to come, before any tag. */
  private headless = true;
  /** The last header, and whether it said there are no pictures and none has come. */
  private header: FlvHeader | null = null;
  private plain = false;
  /** Whether all is passed over until the next reset, as after a seek. */
  private shut = false;
  /** How many bytes were given, and how many of them before the last reset. */
  private given = 0;
  private before = 0;
  /** The time of the last sound or picture, where the next part begins. */
  last = 0;
  /** What is added to the tags' own times: null where the next tag tells. */
  private shift: number | null = null;

  /** The place of the packet that comes next. */
  get next(): number {
    return this.base + this.packets.length;
  }

  /**
   * `piece`, which is the feed's from then on, after what was given before.
   * What a script is told of it: each key frame, and of an FLV whose header
   * says that it has no pictures each tag, up to the first of a picture.
   */
  add(piece: Uint8Array): SeekPoint[] {
    const points: SeekPoint[] = [];
    if (this.shut || this.end === "closed") {
      return points;
    }

    const { reader } = this;
    this.given += piece.length;
    const items = reader.feed(piece);
    if (reader.header !== null && reader.header !== this.header) {
      this.header = reader.header;
      this.headless = false;
      this.plain = !reader.header.video;
    }

    for (const item of items) {
      if (item.type === "fault") {
        continue;
      }

      const { time, at } = item;
      this.plain &&= !isPicture(item);
      if (this.plain || isKey(item)) {
        points.push({ time, at });
      }

      // The first after a reset, of any kind, is where the last one before was.
      this.shift ??= this.last - time;
      item.time = time + this.shift;
      item.at = at + this.before;
      this.keep(item);
    }

    if (reader.refused) {
      this.end = "closed";
    }

    return points;
  }

  /** What comes next is another part: a whole FLV where `whole`, else one from a tag on. */
  reset(whole: boolean): void {
    this.headless ||= whole;
    this.reader = new FlvReader(this.headless ? "header" : "tag");
    this.before = this.given;
    this.shift = null;
    this.shut = false;
  }

  /** Nothing more comes, for now. */
  finish(): void {
    if (!this.shut) {
      this.end ??= "whole";
    }
  }

  /** More came after all. */
  reopen(): void {
    if (this.end === "whole") {
      this.end = null;
    }
  }

  /** What was given is forgotten; where `shut`, so is all that comes until the next reset. */
  clear(shut: boolean): void {
    this.letGo(this.next);
    this.reopen();
    this.video = null;
    this.sound = null;
    this.first = null;
    this.latest = null;
    this.last = 0;
    this.shift = null;
    this.shut = shut;
  }

  /** The packets before the one at `index` are not asked for any more. */
  release(index: number): void {
    // Each is so moved but a few times, however many there are.
    if ((index - this.base) * SHARE >= this.packets.length) {
      this.letGo(index);
    }
  }

  packet(index: number): MediaPacket | null {
    return this.packets[index - this.base] ?? null;
  }

  /** The script seeks, by what it gives next. */
  seek(): null {
    return null;
  }

  setupBefore(codec: SetupPacket["codec"], index: number): Uint8Array | null {
    return this.setups.before(codec, index);
  }

  hasFrames(from: number, to: number): boolean {
    const { packets, base, framed } = this;
    return (
      (framed && from < base) ||
      packets.slice(Math.max(0, from - base), Math.max(0, to - base)).some(isFrame)
    );
  }

  rate(): number {
    const { first, latest } = this;
    const time = first && latest ? latest.time - first.time : 0;
    return first && latest && time > 0 ? ((latest.at - first.at) * 1000) / time : 0;
  }

  private keep(item: FlvItem): void {
    switch (item.type) {
      case "video":
        this.video ??= item.codec;
        this.last = item.time;
        break;
      case "sound":
        this.sound ??= item.codec;
        this.last = item.time;
        break;
      case "setup":
        // A copy, as it stays, and the piece it came in may be large.
        item.description = item.description.slice();
        this.setups.add(this.next, item);
        break;
      case "script":
        break;
      default:
        return;
    }

    this.latest = { time: item.time, at: item.at };
    this.first ??= this.latest;
    this.packets.push(item);
  }

  private letGo(index: number): void {
    const gone = this.packets.splice(0, index - this.base);
    this.framed ||= gone.some(isFrame);
    this.base = index;
    this.setups.release(index);
  }
}

const isFrame = ({ type }: MediaPacket): boolean => type === "video";

/** Whether `item` is of a tag of video. */
const isPicture = (item: FlvItem): boolean =>
  item.type === "video" || item.type === "mark" || (item.type === "setup" && item.codec === "h264");

/** Whether Flash tells `item` as a key frame: H.264's setup data says it is one too. */
const isKey = (item: FlvItem): boolean =>
  item.type === "video" ? item.key : item.type === "setup" && item.codec === "h264";
