// The pictures of a stream in H.264, which the browser decodes, or what a
// host gives in its place (media/codecs.ts). It answers later, and may hold
// back pictures until it has seen the frames after them, so it is fed ahead
// of the time played, from the feed's packets and not by the reader: what
// the reader has read, and so all that is told of the stream, is as for any
// other codec. A frame may be shown after others that are decoded later:
// which one is due goes by when each is shown, the stream's time and its
// end by when each is decoded, as in Flash Player 32.
import type { MediaPacket, VideoPacket } from "@swf2es/format";
import { type MediaCodecs, sameSetup } from "../codecs.js";
import type { Feed } from "./feed.js";
import { copied, type Decoded, drawsFrames, FramePictures } from "./frame-picture.js";

/**
 * While fewer pictures than this wait to be shown, the decoder gets the next
 * frame, as a browser's decoder may have few to give. It may be at one then:
 * so three wait at most besides the one shown, and more only where it works
 * on several at once.
 */
const WAITING = 2;

/** How many frames the decoder has in its queue: it asks for the next as it takes one. */
const QUEUED = 1;

/** How many frames decoded before it a frame may be shown before: as many as H.264 lets it. */
const MOST_OVERTAKEN = 16;

/** How many frames that end the decoder are left out after one key frame, before all until the next one is. */
const MOST_DAMAGED = 4;

/**
 * How many times a decoder may fail without a new picture before the stream
 * shows no more: all that is tried after three key frames.
 */
const MOST_FAILURES = 3 * (MOST_DAMAGED + 2);

/**
 * How many packets are kept for it since the last key frame, of a stream
 * whose others are let go of: a minute's or so. With more, a decoder that
 * fails is followed by one at the next key frame.
 */
const MOST_KEPT = 4096;

/** A frame that has not been shown nor passed over. */
interface Entry {
  /** Its place in the feed's packets, by which the reader has read it or not. */
  readonly index: number;
  readonly packet: VideoPacket;
  /** When it is shown, in ms, as WebCodecs' whole µs have it. */
  readonly at: number;
  /** Whether the pictures before it are in another codec: it is shown at its very time. */
  readonly parted: boolean;
  picture: Decoded | null;
  /** "coming" while its pixels are copied; "lost" where no picture comes of it. */
  state: "waits" | "coming" | "lost";
}

const shownAt = ({ time, delay }: VideoPacket): number => Math.round((time + delay) * 1000) / 1000;

/** Whether `later`, decoded after `earlier`, is shown before it; not where a file's times go back. */
const overtakes = (later: Entry, earlier: Entry): boolean =>
  earlier.at > later.at && earlier.packet.time <= later.packet.time;

const isFrame = (packet: MediaPacket): packet is VideoPacket =>
  packet.type === "video" && packet.codec === "h264";

/** Whether `data` is units to its very end, each after its length, as `setup` has it: a browser's decoder ends at a packet that is not. */
function isWhole(data: Uint8Array, setup: Uint8Array): boolean {
  const size = (setup[4] & 3) + 1;
  let at = 0;
  while (at + size <= data.length) {
    let length = 0;
    for (const start = at; at < start + size; at++) {
      length = length * 256 + data[at];
    }

    at += length;
  }

  return data.length > 0 && at === data.length;
}

/** Whether `a` is shown before `b`. */
const isBefore = (a: Entry, b: Entry): boolean =>
  a.index < b.index ? !overtakes(b, a) : overtakes(a, b);

/** Whether `codecs` has what decodes H.264. */
export const decodesH264 = (codecs: MediaCodecs | null): codecs is Required<MediaCodecs> =>
  !!codecs?.VideoDecoder && !!codecs.EncodedVideoChunk;

export class LatePictures {
  /** The frames taken from the feed and not yet passed, in the order they are shown, and by their place in it. */
  private readonly order: Entry[] = [];
  private readonly entries = new Map<number, Entry>();
  /** Those of them the decoder has, in the order it got them; whose pixels are being copied; whose picture is there. */
  private sent: Entry[] = [];
  private copying: Entry[] = [];
  private there: Entry[] = [];
  /** The packets before this are in `order`, or were; those before `read` the reader has read. */
  private taken = 0;
  private read = 0;
  /** Whether a frame in another codec came after the last one taken. */
  private parted = false;
  /** The next packet for the decoder. */
  private next = 0;
  /** The setup data the frames taken and those decoded are after, and whether a key frame has come since the start. */
  private readonly taking = { setup: null as Uint8Array | null, keyed: false };
  private readonly feeding = { setup: null as Uint8Array | null, keyed: false };

  /** Whether nothing is decoded until the next start. */
  private closed = true;
  private decoder: VideoDecoder | null = null;
  /** The setup data the decoder has, and whether it was asked to fail at the very frame it cannot decode. */
  private configured: Uint8Array | null = null;
  private exact = false;
  /** Whether it took no frame since it got that: where it fails now, it refuses that. */
  private setting = false;
  /** The last packet it got, and the last one it took from its queue: where it fails. -1 for none. */
  private last = -1;
  private took = -1;
  /** The key frames it got, from the last one at or before the picture it gave last. */
  private readonly keys: { index: number; at: number }[] = [];
  private flush: "none" | "asked" | "done" = "none";
  /** Whether one is asked to decode without the browser's hardware, once another failed, and not where that is refused. */
  private software: "unasked" | "asked" | "refused" = "unasked";
  /** The setup data that was refused by every decoder there is. */
  private refused: Uint8Array | null = null;
  private failures = 0;
  /** Why the one before failed. */
  private reason: unknown = null;
  /**
   * The packets that ended a decoder, by where they are in the file, which
   * get to no other, and whether those after them do not either, up to a
   * key frame.
   */
  private readonly damaged = new Map<number, boolean>();
  /** Up to which packet a decoder has to be exact: one failed by then that was not. */
  private careful = -1;
  /** Whether a decoder gave any picture. */
  private gave = false;
  /** Whether it is given up. */
  private failed = false;

  /** When the picture shown last is shown; NaN before the first since a start. */
  private at = Number.NaN;
  /** The frame due at the last look, until its picture or a later one is shown. */
  private due: Entry | null = null;
  /** Up to when pictures are needed, however many that is. */
  private until = Number.NEGATIVE_INFINITY;
  /** Whether a player stepped by hand has waited for pictures since the start. */
  private asked = false;
  /** When those are shown that were found to have no picture ahead of the reader, and how many of them the time has passed. */
  private missing: number[] = [];
  private missed = 0;
  /** How many frames without one were let go of since the picture shown last, and when the last of them was to be shown. */
  private gone = 0;
  private goneAt = Number.NEGATIVE_INFINITY;
  /** The packet it started at last. */
  private from = 0;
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
    this.from = index;
    this.read = index;
    this.asked = false;
    if (this.failed) {
      return;
    }

    this.closed = false;
    if (this.decoder?.state === "configured") {
      this.decoder.reset();
    }

    this.renew();
    this.taken = index;
    this.parted = false;
    this.next = index;
    const setup = this.feed.setupBefore("h264", index);
    Object.assign(this.taking, { setup, keyed: false });
    Object.assign(this.feeding, { setup, keyed: false });
    this.waits = waits;
    this.pump();
  }

  /** Nothing is decoded any more until another start: what waits is let go of, and the decoder. */
  close(): void {
    this.closed = true;
    this.clear();
    this.release();
  }

  private clear(): void {
    this.run++;
    for (const entry of this.there) {
      entry.picture?.close();
    }

    this.order.length = 0;
    this.entries.clear();
    this.sent = [];
    this.copying = [];
    this.there = [];
    this.missing = [];
    this.missed = 0;
    this.gone = 0;
    this.goneAt = Number.NEGATIVE_INFINITY;
    this.at = Number.NaN;
    this.due = null;
    this.until = Number.NEGATIVE_INFINITY;
    for (const done of this.waiters.splice(0)) {
      done();
    }
  }

  /** The feed has more, or has ended. */
  more(): void {
    this.pump();
  }

  /**
   * The place of the first packet it may still ask its feed for: the last key
   * frame's, as another decoder starts there; of none until the next start
   * where nothing is decoded.
   */
  get needed(): number {
    if (this.closed || this.failed) {
      return Number.POSITIVE_INFINITY;
    }

    const { keys } = this;
    const first = Math.min(this.next, this.taken);
    while (keys.length > 0 && first - keys[0].index > MOST_KEPT) {
      keys.shift();
    }

    return Math.min(first, keys[0]?.index ?? first);
  }

  /** The reader has read all before `index`. */
  append(index: number): void {
    this.read = index;
    if (this.failed) {
      return;
    }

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
    if (!this.live && !this.asked) {
      // Whatever has become of them by now: a run is the same however quick the decoder is.
      return this.feed.hasFrames(this.from, this.read);
    }

    if (!Number.isNaN(this.at) || this.failed) {
      return false;
    }

    return this.there.length === 0 && this.order.some((entry) => this.comes(entry));
  }

  /** Whether the picture due at the last look is still to come. */
  get behind(): boolean {
    return this.opening || (this.due !== null && this.comes(this.due));
  }

  /** As Pictures.next. */
  nextAt(time: number): number {
    if (this.at > time) {
      return this.at;
    }

    const next = this.order[0]?.at ?? Number.NaN;
    const missing = this.missing[this.missed] ?? Number.NaN;
    return missing < next || Number.isNaN(next) ? missing : next;
  }

  /** The frames read and not yet passed, but those no picture comes of. */
  get buffered(): VideoPacket[] {
    return this.order
      .filter(({ index, state }) => index < this.read && state !== "lost")
      .map(({ packet }) => packet);
  }

  /** The picture due at `time`, or the last one before it that is there; what comes too late shows at the next look. */
  look(time: number): void {
    if (!this.live && !this.asked) {
      // What is there by now goes by how quick the decoder is.
      return;
    }

    const { order } = this;
    this.letGo(time);
    let due = -1;
    let before = Math.max(this.at, this.goneAt);
    for (let i = 0; i < order.length; i++) {
      const { at, index, state, parted } = order[i];
      if (state === "lost" && at <= time) {
        // The next is due no earlier than if this one had been shown.
        before = Number.isNaN(before) ? before : at;
      }

      if (index >= this.read || state === "lost") {
        continue;
      }

      const exact = parted || (Number.isNaN(before) && this.waits);
      const from = exact ? at : Number.isNaN(before) ? time : (before + at) / 2;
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

  /** The first ones up to `time` are let go of that no picture comes of: there may be none to pass them for. */
  private letGo(time: number): void {
    const { missing, order } = this;
    for (; missing[this.missed] <= time; this.missed++) {
      this.gone++;
      this.goneAt = missing[this.missed];
    }

    let count = 0;
    while (count < order.length && order[count].state === "lost" && order[count].at <= time) {
      this.entries.delete(order[count].index);
      this.goneAt = Math.max(this.goneAt, order[count].at);
      count++;
    }

    if (count > 0) {
      order.splice(0, count);
      this.gone += count;
    }
  }

  /**
   * Resolves once the pictures of all frames shown by `until` are there,
   * and one after them, or no more can come yet: what a player stepped by
   * hand waits for before its next frame.
   */
  ready(until: number): Promise<void> {
    this.until = until;
    this.asked = true;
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
    for (const entry of passed) {
      this.entries.delete(entry.index);
      if (entry !== shown) {
        entry.picture?.close();
      }
    }

    this.there = this.there.filter(({ index }) => this.entries.has(index));
    if (shown === this.due) {
      this.due = null;
    }

    this.at = shown.at;
    const passedOver = last + this.gone;
    this.gone = 0;
    this.show(shown.picture as Decoded, passedOver);
  }

  /** Where the decoder is so late that it is before a key frame due, it goes on from there. */
  private passOver(): void {
    const { due, order } = this;
    if (!due) {
      return;
    }

    for (let i = order.indexOf(due); i >= 0; i--) {
      const { packet, index, state } = order[i];
      if (packet.key && index < this.read && state !== "lost") {
        if (index > this.next) {
          this.goTo(index);
        }

        return;
      }
    }
  }

  /** The decoder goes on from the key frame at `index`, before or after where it is: no picture comes of the frames passed over. */
  private goTo(index: number): void {
    for (let i = this.next; i < index; i++) {
      this.lose(i);
    }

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
    if (this.failed || this.closed) {
      return true;
    }

    const { until } = this;
    const asked = this.feed.packet(this.next) === null;
    // Of a file that still comes the rest is waited for by no one.
    return (
      ((asked && (this.feed.end === null || this.flush === "done")) ||
        this.there.some(({ at }) => at >= until)) &&
      !this.copying.some(({ at }) => at <= until)
    );
  }

  /** Whether there are too few pictures to go on, however many wait: the one due is still to come, or none is there. */
  private get lacks(): boolean {
    return (this.due !== null && this.comes(this.due)) || !this.settled;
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
    const packet = this.feed.packet(this.taken);
    if (!packet) {
      return false;
    }

    const other = packet.type === "video" && packet.codec !== "h264";
    if (this.decodable(packet, this.taking)) {
      const entry: Entry = {
        index: this.taken,
        packet,
        at: shownAt(packet),
        parted: this.parted,
        picture: null,
        state: this.isOut(packet, this.taking.setup) ? "lost" : "waits",
      };
      const { order } = this;
      const first = Math.max(0, order.length - MOST_OVERTAKEN);
      let i = order.length;
      while (i > first && overtakes(entry, order[i - 1])) {
        i--;
      }

      order.splice(i, 0, entry);
      this.entries.set(entry.index, entry);
      this.parted = false;
    } else {
      this.parted ||= other;
    }

    this.taken++;
    return true;
  }

  /** Whether `packet`, after `setup`, is a frame left out: a decoder ended at it, or would. */
  private isOut(packet: MediaPacket, setup: Uint8Array | null): boolean {
    if (!isFrame(packet) || !setup?.length) {
      return false;
    }

    return (
      this.damaged.has(packet.at) ||
      !isWhole(packet.data, setup) ||
      (packet.key && sameSetup(setup, this.refused))
    );
  }

  /** Whether `packet` is a frame a decoder takes, after `state`, which it changes: with setup data, from a key frame on. */
  private decodable(
    packet: MediaPacket,
    state: { setup: Uint8Array | null; keyed: boolean },
  ): packet is VideoPacket {
    if (packet.type === "setup" && packet.codec === "h264") {
      state.setup = packet.description;
    }

    if (!isFrame(packet) || !state.setup?.length) {
      return false;
    }

    state.keyed ||= packet.key;
    return state.keyed;
  }

  /** The decoder gets as much as it is to have now. */
  private pump(): void {
    const { feed } = this;
    while (!this.failed && !this.closed && this.wants) {
      const packet = feed.packet(this.next);
      if (!packet) {
        // What it holds back comes only if it is told that there is no more, and then all of it.
        if (feed.end !== null && this.flush === "none" && this.lacks) {
          this.finish();
        }

        break;
      }

      if (this.next === this.taken) {
        this.take();
      }

      const index = this.next++;
      const { feeding } = this;
      if (this.isOut(packet, feeding.setup)) {
        // What follows a key frame with setup data of its own cannot do without it.
        const own = isFrame(packet) && packet.key && !sameSetup(feeding.setup, this.configured);
        feeding.keyed = feeding.keyed && !own && !this.damaged.get(packet.at);
        this.lose(index);
      } else if (this.decodable(packet, feeding)) {
        if (packet.key && this.changes(index)) {
          this.next = index;
          this.change();
          break;
        }

        this.send(packet, index);
      } else {
        this.lose(index);
      }
    }

    this.tell();
  }

  private get wants(): boolean {
    const { copying, there } = this;
    if (this.flush === "asked") {
      return false;
    }

    if ((this.decoder?.decodeQueueSize ?? 0) >= QUEUED || copying.length >= WAITING) {
      return false;
    }

    return copying.length + there.length < WAITING || this.lacks;
  }

  /** Whether a decoder has to be exact at the packet at `index`. */
  private isExact(index: number): boolean {
    return index <= this.careful;
  }

  /** Whether the key frame at `index` needs a decoder that is set up in another way; setup data before another frame is the next key's. */
  private changes(index: number): boolean {
    const { configured, feeding } = this;
    return (
      configured !== null &&
      (this.isExact(index) !== this.exact || !sameSetup(feeding.setup, configured))
    );
  }

  /**
   * The decoder gives all it has, and is then set up anew. Not before: an
   * error could be of a frame it is still at, or that it refuses the setup.
   */
  private change(): void {
    this.drain(() => {
      this.flush = "none";
      if (!sameSetup(this.feeding.setup, this.configured)) {
        // None of the frames before is needed any more.
        this.keys.length = 0;
      }

      this.configured = null;
      this.pump();
    });
  }

  private send(packet: VideoPacket, index: number): void {
    const at = shownAt(packet);
    // The decoder's queue is empty.
    this.took = this.last;
    this.setting = false;
    this.last = index;
    // More came after what was the end.
    this.flush = "none";
    if (packet.key) {
      this.keys.push({ index, at });
    }

    try {
      if (!this.configured) {
        this.configure(this.feeding.setup as Uint8Array, this.isExact(index));
      }
    } catch (error) {
      this.fail(error, index);
      return;
    }

    const entry = this.entries.get(index);
    const wanted = entry?.state === "waits" && !entry.picture;
    if (wanted) {
      this.sent.push(entry);
    }

    try {
      const { EncodedVideoChunk } = this.codecs;
      (this.decoder as VideoDecoder).decode(
        new EncodedVideoChunk({
          type: packet.key ? "key" : "delta",
          timestamp: Math.round(at * 1000),
          data: packet.data as Uint8Array<ArrayBuffer>,
        }),
      );
    } catch (error) {
      if (this.decoder?.state !== "configured") {
        this.fail(error, index);
        return;
      }

      // It says it is a key frame, and is none.
      if (packet.key) {
        this.keys.pop();
      }

      this.feeding.keyed = false;
      this.sent = this.sent.filter((other) => other !== entry);
      this.lose(index);
    }
  }

  private configure(setup: Uint8Array, exact: boolean): void {
    this.configured = setup;
    this.exact = exact;
    this.setting = true;
    if (!this.decoder) {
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
            this.fail(error, this.took < 0 ? this.last : this.took);
          }
        },
      });
      // It tells this once more after it is closed, where it had frames in its queue.
      made.ondequeue = () => {
        if (this.decoder === made) {
          if (made.decodeQueueSize === 0) {
            this.took = this.last;
            this.setting = false;
          }

          this.pump();
        }
      };
      this.decoder = made;
    }

    const profile = Array.from(setup.subarray(1, 4), (byte) => byte.toString(16).padStart(2, "0"));
    this.decoder.configure({
      codec: `avc1.${profile.join("")}`,
      description: setup as Uint8Array<ArrayBuffer>,
      ...(this.software === "asked" ? { hardwareAcceleration: "prefer-software" } : {}),
      // Without it, a browser may decode several at once, and fail some frames after the one at fault.
      ...(exact ? { optimizeForLatency: true } : {}),
    });
  }

  /** The decoder has all there is. */
  private finish(): void {
    if (this.decoder?.state === "configured") {
      this.drain(() => {
        this.flush = "done";
        this.pump();
      });
      return;
    }

    // Nothing was sent since the start, or since the last one failed.
    this.flush = "done";
    if (this.gave && this.failures === 0) {
      return;
    }

    const { feed, from, next } = this;
    const before = feed.hasFrames(0, from);
    if (!feed.hasFrames(from, next)) {
      // With some before it, a seek went to where there are none.
      this.reason ??= before ? null : "its file has none of its frames";
    } else if (!feed.setupBefore("h264", next)?.length) {
      this.reason ??= "its setup data is missing";
    } else if (!before) {
      this.reason ??= "none of its frames can be decoded";
    }

    if (this.reason !== null) {
      this.complain();
    }
  }

  /** The decoder, whose queue is empty, gives all it has, then `done`. */
  private drain(done: () => void): void {
    const { run } = this;
    const decoder = this.decoder as VideoDecoder;
    this.flush = "asked";
    this.took = this.last;
    this.setting = false;
    void decoder.flush().then(
      () => {
        if (this.decoder === decoder && this.run === run) {
          for (const entry of this.sent.splice(0)) {
            entry.state = "lost";
          }

          done();
        }
      },
      () => {},
    );
  }

  /** No picture comes of the frame at `index`, if it is one and has none. */
  private lose(index: number): void {
    const { entries, order } = this;
    const entry = entries.get(index);
    if (!entry || entry.picture || entry.state === "coming") {
      return;
    }

    entry.state = "lost";
    if (index >= this.read) {
      // Up to the next key frame there may be many, all found in one go.
      order.splice(order.lastIndexOf(entry), 1);
      entries.delete(index);
      this.missing.push(entry.at);
    }
  }

  /** The decoder gave `frame`, the next to be shown of those it has. */
  private output(frame: VideoFrame): void {
    const at = frame.timestamp / 1000;
    const { frames, keys } = this;
    const entry = this.sent.find((other) => other.at === at);
    this.gave = true;
    this.setting = false;
    while (keys.length > 1 && keys[1].at <= at) {
      keys.shift();
    }

    if (entry) {
      this.failures = 0;
      // No picture comes any more of those shown before it.
      const rest: Entry[] = [];
      for (const other of this.sent) {
        if (isBefore(other, entry)) {
          other.state = "lost";
        } else if (other !== entry) {
          rest.push(other);
        }
      }

      this.sent = rest;
    }

    if (!entry || !this.entries.has(entry.index)) {
      // Shown already, by the decoder before this one, or passed over.
      frame.close();
      this.pump();
      return;
    }

    if (frames) {
      this.came(entry, frames.of(frame));
      return;
    }

    entry.state = "coming";
    this.copying.push(entry);
    const { run } = this;
    this.copies = this.copies
      .then(() => copied(frame))
      .then(
        (picture) => {
          if (this.run === run) {
            this.copying = this.copying.filter((other) => other !== entry);
            entry.state = "waits";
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
    if (this.entries.has(entry.index)) {
      entry.picture = picture;
      if (this.due && !isBefore(this.due, entry)) {
        this.outdate(entry);
      }

      this.there.push(entry);
    } else {
      picture.close();
    }

    this.pump();
  }

  /** The picture of `entry` is due, so none before it is shown any more: the decoder has them back, however long nobody looks. */
  private outdate(entry: Entry): void {
    const { there } = this;
    this.there = there.filter((other) => !isBefore(other, entry));
    for (const other of there) {
      if (isBefore(other, entry)) {
        other.picture?.close();
        other.picture = null;
        other.state = "lost";
      }
    }
  }

  /**
   * The decoder is lost, or refuses its setup data, or the packet at `bad`.
   * Another goes on from the last key frame, without the browser's hardware,
   * which may be the reason. Where that one fails too it is the packet, and
   * the next goes on without it, as Flash does. After a few of them all is
   * left out up to the next key frame.
   */
  private fail(error: unknown, bad: number): void {
    const base = this.keys[0]?.index ?? bad;
    const { configured, exact, last, setting } = this;
    for (const entry of this.sent) {
      if (entry.index < base) {
        entry.state = "lost";
      }
    }

    this.release();
    this.reason = error;
    if (++this.failures >= MOST_FAILURES) {
      this.giveUp();
      return;
    }

    // The browser takes a decoder back that did nothing for long: that is no one's fault.
    if (!(error instanceof Error && error.name === "QuotaExceededError")) {
      this.careful = Math.max(this.careful, last);
      if (setting) {
        this.refuse(configured);
      } else {
        this.software = this.software === "unasked" ? "asked" : this.software;
        if (exact) {
          this.damage(bad);
        }
      }
    }

    this.goTo(base);
    this.pump();
  }

  /**
   * A decoder refused `setup`, its setup data. One in software is asked for
   * next, and where that refuses too any other, as a browser may have none in
   * software for what its hardware takes. After that what comes with it is
   * left out.
   */
  private refuse(setup: Uint8Array | null): void {
    switch (this.software) {
      case "unasked":
        this.software = "asked";
        break;
      case "asked":
        this.software = "refused";
        break;
      case "refused":
        this.software = "asked";
        this.refused = setup;
        this.complain();
        break;
    }
  }

  /** The frame at `index` is left out from now on, and with too many such since its key frame those after it as well. */
  private damage(index: number): void {
    const { feed, damaged } = this;
    const bad = feed.packet(index);
    let count = 0;
    let packet = bad;
    for (let i = index - 1; packet && !(isFrame(packet) && packet.key); i--) {
      packet = feed.packet(i);
      count += packet && damaged.has(packet.at) ? 1 : 0;
    }

    if (bad) {
      damaged.set(bad.at, count >= MOST_DAMAGED);
    }
  }

  /** There are no pictures from here on: nothing is kept for them. */
  private giveUp(): void {
    this.failed = true;
    this.release();
    this.clear();
    this.complain();
  }

  private complain(): void {
    const { reason } = this;
    this.warn(reason instanceof Error ? reason.message : String(reason));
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
    this.exact = false;
    this.setting = false;
    this.last = -1;
    this.took = -1;
    this.sent = [];
    this.keys.length = 0;
    this.flush = "none";
  }
}
