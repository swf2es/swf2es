// The pictures of a stream in H.264, which the browser decodes, or what a
// host gives in its place (media/codecs.ts). It answers later, and may hold
// back pictures until it has seen the frames after them, so it is fed ahead
// of the time played, from the feed's packets and not by the reader: what
// the reader has read, and so all that is told of the stream, is as for any
// other codec. A frame may be shown after others that are decoded later:
// which one is due goes by when each is shown, the stream's time and its
// end by when each is decoded, as in Flash Player 32.
import type { VideoPacket } from "@swf2es/format";
import type { MediaCodecs } from "../codecs.js";
import type { Feed } from "./feed.js";
import { copied, type Decoded, drawsFrames, FramePictures } from "./frame-picture.js";

/** How many pictures wait to be shown before the decoder gets no more: it may have few to give. */
const WAITING = 3;

/** How many frames wait for the decoder: enough that it never waits for a look. */
const QUEUED = 4;

/** How many times in a row a decoder may fail before the stream shows no more: of one that never gave a picture, and of another. */
const MOST_REFUSALS = 3;
const MOST_FAILURES = 6;

/** A frame that has not been shown nor passed over. */
interface Entry {
  /** Its place in the feed's packets, by which the reader has read it or not. */
  readonly index: number;
  readonly packet: VideoPacket;
  /** When it is shown, in ms, as WebCodecs' whole µs have it. */
  readonly at: number;
  picture: Decoded | null;
  /** "coming" while its pixels are copied; "lost" where no picture comes of it. */
  state: "waits" | "coming" | "lost";
}

const shownAt = ({ time, delay }: VideoPacket): number => Math.round((time + delay) * 1000) / 1000;

const same = (a: Uint8Array | null, b: Uint8Array | null): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((byte, i) => byte === b[i]));

/** Whether `codecs` has what decodes H.264. */
export const decodesH264 = (codecs: MediaCodecs | null): codecs is Required<MediaCodecs> =>
  !!codecs?.VideoDecoder && !!codecs.EncodedVideoChunk;

export class LatePictures {
  /** The frames taken from the feed and not yet passed, in the order they are shown. */
  private readonly order: Entry[] = [];
  /** The packets before this are in `order`, or were; those before `read` the reader has read. */
  private taken = 0;
  private read = 0;
  /** The next packet for the decoder. */
  private next = 0;
  /** The setup data the frames taken and those decoded are after, and whether a key frame has come since the start. */
  private readonly taking = { setup: null as Uint8Array | null, keyed: false };
  private readonly feeding = { setup: null as Uint8Array | null, keyed: false };

  private decoder: VideoDecoder | null = null;
  /** The setup data the decoder has. */
  private configured: Uint8Array | null = null;
  /** The key frames it got, from the last one at or before the picture it gave last. */
  private readonly keys: { index: number; at: number }[] = [];
  private flush: "none" | "asked" | "done" = "none";
  /** Whether it was asked to decode without the browser's hardware, once a decoder failed. */
  private soft = false;
  private failures = 0;
  /** The key frame the decoder that failed last had gone on from, and why it failed. */
  private failedFrom = -1;
  private reason: unknown = null;
  /** Whether a decoder gave any picture. */
  private gave = false;
  /** Whether it is given up. */
  private failed = false;

  /** When the picture shown last is shown; NaN before the first since a start. */
  private at = Number.NaN;
  /** The frame due at the last look, until its picture or a later one is shown. */
  private due: Entry | null = null;
  /** How many pictures wait, and up to when they are needed whatever that is. */
  private waiting = 0;
  private until = Number.NEGATIVE_INFINITY;
  /** Whether the first picture is shown at its time (Pictures.restart). */
  private waits = false;
  /** One more with each start: pixels copied for an older one are not taken. */
  private run = 0;
  private copies: Promise<void> = Promise.resolve();
  private readonly frames = drawsFrames() ? new FramePictures() : null;
  private waiters: (() => void)[] = [];

  /**
   * `live`: whether what is there at a look is shown, whatever came till
   * then; else only what ready() waited for, so that each run shows the
   * same. `show` shows a picture, told how many were passed over for it;
   * `warn` hears why there are none.
   */
  constructor(
    private readonly codecs: Required<MediaCodecs>,
    private readonly feed: Feed,
    private readonly live: boolean,
    private readonly show: (picture: Decoded, passed: number) => void,
    private readonly warn: (reason: string) => void,
  ) {}

  /** On from the packet at `index`; `waits`: the first picture is not shown before its time. */
  start(index: number, waits: boolean): void {
    this.clear();
    if (this.decoder?.state === "configured") {
      this.decoder.reset();
    }

    this.renew();
    this.taken = index;
    this.read = index;
    this.next = index;
    const setup = this.feed.setupBefore("h264", index);
    Object.assign(this.taking, { setup, keyed: false });
    Object.assign(this.feeding, { setup, keyed: false });
    this.waits = waits;
    this.pump();
  }

  /** Nothing is decoded any more until another start: what waits is let go of, and the decoder. */
  close(): void {
    this.clear();
    this.release();
  }

  private clear(): void {
    this.run++;
    for (const entry of this.order) {
      entry.picture?.close();
    }

    this.order.length = 0;
    this.waiting = 0;
    this.at = Number.NaN;
    this.due = null;
    this.until = Number.NEGATIVE_INFINITY;
    for (const done of this.waiters.splice(0)) {
      done();
    }
  }

  /** The reader has read all before `index`. */
  append(index: number): void {
    this.read = index;
    while (this.taken < index && this.take()) {
      // Each frame has its place among those due.
    }
  }

  /** Whether it has a decoder open. */
  get open(): boolean {
    return this.decoder !== null;
  }

  /** Whether there is a first picture to wait for since the start: nothing plays until it is there. */
  get opening(): boolean {
    if (!Number.isNaN(this.at) || this.failed) {
      return false;
    }

    const there = this.waiting > 0 && (this.live || this.until > Number.NEGATIVE_INFINITY);
    return !there && this.order.some((entry) => this.comes(entry));
  }

  /** Whether the picture due at the last look is still to come. */
  get behind(): boolean {
    return this.opening || (this.due !== null && this.comes(this.due));
  }

  /** As Pictures.next. */
  nextAt(time: number): number {
    return this.at > time ? this.at : (this.order[0]?.at ?? Number.NaN);
  }

  /** The frames read and not yet passed. */
  get buffered(): VideoPacket[] {
    return this.order.filter(({ index }) => index < this.read).map(({ packet }) => packet);
  }

  /** The picture due at `time`, or the last one before it that is there; what comes too late shows at the next look. */
  look(time: number): void {
    const { order } = this;
    let due = -1;
    let before = this.at;
    for (let i = 0; i < order.length; i++) {
      const { at, index, state } = order[i];
      if (index >= this.read || state === "lost") {
        continue;
      }

      const from = Number.isNaN(before) ? (this.waits ? at : time) : (before + at) / 2;
      if (from > time) {
        break;
      }

      due = i;
      before = at;
    }

    if (due >= 0) {
      this.due = order[due];
      this.showUpTo(due);
      this.passOver();
    }

    this.pump();
  }

  /**
   * Resolves once the pictures of all frames shown by `until` are there,
   * and one after them, or no more can come yet: what a player stepped by
   * hand waits for before its next frame.
   */
  ready(until: number): Promise<void> {
    this.until = until;
    this.pump();
    return this.settled ? Promise.resolve() : new Promise((done) => this.waiters.push(done));
  }

  /** The last picture there is of the frames up to the one at `due` is shown, and what is before it let go of. */
  private showUpTo(due: number): void {
    const { order, until } = this;
    let last = due;
    if (!this.live) {
      const sure = order.findIndex(({ at, picture }) => at >= until && picture !== null);
      last = sure < 0 ? due : Math.min(due, sure);
    }

    while (last >= 0 && !order[last].picture) {
      last--;
    }

    if (last < 0) {
      return;
    }

    const passed = order.splice(0, last + 1);
    const shown = passed[last];
    this.waiting -= passed.filter((entry) => entry.picture).length;
    for (const entry of passed.slice(0, last)) {
      entry.picture?.close();
    }

    if (shown === this.due) {
      this.due = null;
    }

    this.at = shown.at;
    this.show(shown.picture as Decoded, last);
  }

  /** Where the decoder is so late that it is before a key frame due, it goes on from there. */
  private passOver(): void {
    const { due, order } = this;
    if (!due) {
      return;
    }

    for (let i = order.indexOf(due); i >= 0; i--) {
      const { packet, index } = order[i];
      if (packet.key && index < this.read) {
        if (index > this.next) {
          this.goTo(index);
        }

        return;
      }
    }
  }

  /** The decoder goes on from the key frame at `index`, before or after where it is: no picture comes of the frames passed over. */
  private goTo(index: number): void {
    this.lose(this.next, index);
    this.next = index;
    this.feeding.setup = this.feed.setupBefore("h264", index);
    this.feeding.keyed = false;
  }

  /** Whether the picture of a frame that was read is still to come. */
  private comes({ index, state, picture }: Entry): boolean {
    return !this.failed && index < this.read && state !== "lost" && picture === null;
  }

  /** Whether nothing that ready() waits for is still to come. */
  private get settled(): boolean {
    if (this.failed) {
      return true;
    }

    const { order, until } = this;
    const asked = this.next === this.feed.packets.length;
    // Of a file that still comes the rest is waited for by no one.
    return (
      ((asked && (this.feed.end === null || this.flush === "done")) ||
        order.some((entry) => entry.picture !== null && entry.at >= until)) &&
      !order.some(({ at, state }) => state === "coming" && at <= until)
    );
  }

  private tell(): void {
    if (this.waiters.length > 0 && this.settled) {
      for (const done of this.waiters.splice(0)) {
        done();
      }
    }
  }

  /** The next packet has its place in `order`, if it is a frame that is decoded: whether there was one. */
  private take(): boolean {
    const packet = this.feed.packets[this.taken];
    if (!packet) {
      return false;
    }

    if (this.decodable(packet, this.taking)) {
      const entry: Entry = {
        index: this.taken,
        packet,
        at: shownAt(packet),
        picture: null,
        state: "waits",
      };
      // Before those that are decoded first and shown later; a file whose times go back goes on after them.
      const { order } = this;
      let i = order.length;
      while (i > 0 && order[i - 1].at > entry.at && order[i - 1].packet.time <= packet.time) {
        i--;
      }

      order.splice(i, 0, entry);
    }

    this.taken++;
    return true;
  }

  /** Whether `packet` is a frame a decoder takes, after `state`, which it changes: with setup data, from a key frame on. */
  private decodable(
    packet: Feed["packets"][number],
    state: { setup: Uint8Array | null; keyed: boolean },
  ): packet is VideoPacket {
    if (packet.type === "setup" && packet.codec === "h264") {
      state.setup = packet.description;
    }

    if (packet.type !== "video" || packet.codec !== "h264" || !state.setup?.length) {
      return false;
    }

    state.keyed ||= packet.key;
    return state.keyed;
  }

  /** The decoder gets as much as it is to have now. */
  private pump(): void {
    const { packets, end } = this.feed;
    while (!this.failed && this.wants) {
      if (this.next === packets.length) {
        // What it holds back comes only if it is told that there is no more.
        if (end !== null && this.flush === "none") {
          this.finish();
        }

        break;
      }

      if (this.next === this.taken) {
        this.take();
      }

      const index = this.next++;
      const packet = packets[index];
      if (this.decodable(packet, this.feeding)) {
        this.send(packet, index);
      } else {
        this.lose(index);
      }
    }

    this.tell();
  }

  private get wants(): boolean {
    if ((this.decoder?.decodeQueueSize ?? 0) >= QUEUED) {
      return false;
    }

    return this.waiting < WAITING || (this.due !== null && this.comes(this.due)) || !this.settled;
  }

  private send(packet: VideoPacket, index: number): void {
    const { setup } = this.feeding;
    const at = shownAt(packet);
    if (packet.key) {
      this.keys.push({ index, at });
    }

    try {
      // Setup data that changes before a frame that is no key is that of the next one.
      if (!this.decoder || (packet.key && !same(setup, this.configured))) {
        this.configure(setup as Uint8Array);
      }

      const { EncodedVideoChunk } = this.codecs;
      (this.decoder as VideoDecoder).decode(
        new EncodedVideoChunk({
          type: packet.key ? "key" : "delta",
          timestamp: Math.round(at * 1000),
          data: packet.data as Uint8Array<ArrayBuffer>,
        }),
      );
    } catch (error) {
      if (this.decoder?.state === "configured") {
        // It says it is a key frame, and is none.
        this.keys.pop();
        this.feeding.keyed = false;
        this.lose(index);
      } else {
        this.fail(error);
      }
    }
  }

  private configure(setup: Uint8Array): void {
    const { decoder } = this;
    if (decoder?.state === "configured") {
      // What it holds back is of the setup before.
      void decoder.flush().catch(() => {});
    } else if (!decoder) {
      const made: VideoDecoder = new this.codecs.VideoDecoder({
        output: (frame) => {
          if (this.decoder === made) {
            this.output(frame);
          } else {
            frame.close();
          }
        },
        error: (error) => {
          if (this.decoder === made) {
            this.fail(error);
          }
        },
      });
      made.ondequeue = () => this.pump();
      this.decoder = made;
    }

    this.configured = setup;
    const profile = Array.from(setup.subarray(1, 4), (byte) => byte.toString(16).padStart(2, "0"));
    (this.decoder as VideoDecoder).configure({
      codec: `avc1.${profile.join("")}`,
      description: setup as Uint8Array<ArrayBuffer>,
      ...(this.soft ? { hardwareAcceleration: "prefer-software" } : {}),
    });
  }

  /** The decoder has all there is. */
  private finish(): void {
    const { decoder, run } = this;
    if (!decoder) {
      this.flush = "done";
      if (this.failures > 0 && !this.gave) {
        this.giveUp();
      }

      return;
    }

    this.flush = "asked";
    void decoder.flush().then(
      () => {
        if (this.decoder === decoder && this.run === run) {
          this.flush = "done";
          this.lose(0, Number.POSITIVE_INFINITY);
          this.tell();
        }
      },
      () => {},
    );
  }

  /** No picture comes of the frames from `from` until before `to`, but of those that have one. */
  private lose(from: number, to = from + 1): void {
    for (const entry of this.order) {
      const { index, picture, state } = entry;
      if (index >= from && index < to && picture === null && state === "waits") {
        entry.state = "lost";
      }
    }
  }

  /** The decoder gave `frame`, the next to be shown of those it has. */
  private output(frame: VideoFrame): void {
    const at = frame.timestamp / 1000;
    const { order, keys, frames } = this;
    const place = order.findIndex((e) => e.at === at && e.picture === null && e.state === "waits");
    this.failures = 0;
    this.gave = true;
    while (keys.length > 1 && keys[1].at <= at) {
      keys.shift();
    }

    if (place < 0) {
      // Shown already, by the decoder before this one, or passed over.
      frame.close();
      this.pump();
      return;
    }

    const entry = order[place];
    for (const before of order.slice(0, place)) {
      if (before.index < this.next && before.picture === null && before.state === "waits") {
        before.state = "lost";
      }
    }

    if (frames) {
      this.came(entry, frames.of(frame));
      return;
    }

    entry.state = "coming";
    const { run } = this;
    this.copies = this.copies
      .then(() => copied(frame))
      .then(
        (picture) => {
          if (this.run === run) {
            this.came(entry, picture);
          }
        },
        (error) => {
          if (this.run === run) {
            this.reason = error;
            this.giveUp();
          }
        },
      );
  }

  private came(entry: Entry, picture: Decoded): void {
    if (!this.order.includes(entry)) {
      picture.close();
    } else {
      entry.picture = picture;
      entry.state = "waits";
      this.waiting++;
    }

    this.pump();
  }

  /**
   * The decoder is lost, or refuses the stream or a frame. The browser's
   * hardware may be the reason, so another that does without goes on from
   * the last key frame. Where that fails too, it is the frames: on from the
   * next key frame.
   */
  private fail(error: unknown): void {
    const base = this.keys[0]?.index ?? this.next - 1;
    this.release();
    this.reason = error;
    this.soft = true;
    if (++this.failures >= (this.gave ? MOST_FAILURES : MOST_REFUSALS)) {
      this.giveUp();
      return;
    }

    if (base === this.failedFrom) {
      this.goTo(base);
      this.lose(base);
      this.next++;
    } else {
      this.failedFrom = base;
      this.goTo(base);
    }

    this.pump();
  }

  private giveUp(): void {
    const { reason } = this;
    this.failed = true;
    this.release();
    this.warn(reason instanceof Error ? reason.message : String(reason));
    this.tell();
  }

  /** The decoder is closed, what it gave kept. */
  private release(): void {
    const { decoder } = this;
    this.decoder = null;
    this.renew();
    if (decoder && decoder.state !== "closed") {
      decoder.close();
    }
  }

  /** The decoder has nothing yet. */
  private renew(): void {
    this.configured = null;
    this.keys.length = 0;
    this.flush = "none";
  }
}
