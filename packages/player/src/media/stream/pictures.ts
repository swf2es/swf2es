// A stream's pictures: which of its frames is due, and its decoding. The
// one nearest the stream's time is shown, so up to half a frame early, as
// Flash shows them. Those that came and went between two looks are decoded,
// as the ones after them build on them, but not shown. H.264's come from a
// decoder that answers later (late-pictures.ts), and are shown here.
import type { VideoPacket } from "@swf2es/format";
import type { VideoDecoder } from "@swf2es/native/video";
import type { MediaCodecs } from "../codecs.js";
import { loadDecoders, videoDecoders } from "../embedded-video.js";
import { VideoSource } from "../video.js";
import type { Feed } from "./feed.js";
import type { Decoded } from "./frame-picture.js";
import { LatePictures } from "./late-pictures.js";

/** The most pixels a frame may have either way, as an embedded video's. */
const LARGEST = 4096;

/**
 * The pixels decoded in one look at most, some 40 ms' work: a player that
 * stood still goes on at once with the picture it got to, and catches up
 * over the next looks. A count, not a time, so that a look repeats exactly.
 */
const MOST_PIXELS = 4_000_000;

/** How many frames may trap the decoder before the stream shows no more. */
const MOST_TRAPS = 3;

/** VIDEO_CODECS' names that are packets' codecs. */
type OwnCodec = "sorenson" | "vp6" | "vp6Alpha";

const isOwn = (codec: VideoPacket["codec"]): codec is OwnCodec =>
  codec === "sorenson" || codec === "vp6" || codec === "vp6Alpha";

/** Whether a stream with pictures in `codec` plays: one in H.264 does without them too, where nothing decodes it. */
export const playsVideo = (codec: VideoPacket["codec"]): boolean =>
  isOwn(codec) || codec === "h264";

/**
 * Whether a Video keeps its last picture until another comes, as its stream
 * is taken off, another takes its place or that plays another file. From
 * SWF 15 on nothing is shown then, in AS3 and in AVM1 (Flash Player 32).
 */
export const keepsPicture = (swfVersion: number): boolean => swfVersion < 15;

/** A picture as a decoder gives it, whose pixels are the source's until the next one. */
interface Picture {
  width: number;
  height: number;
  pixels: Uint8Array;
}

/** Makes pictures of frames, given in the order they are decoded. */
interface PictureDecoder {
  /** `wanted`: its picture is to be shown; without it, it is there for those after it. The pixels it took to decode here. */
  decode(packet: VideoPacket, wanted: boolean): number;
  close(): void;
}

export class Pictures {
  readonly source = new VideoSource();
  /** The pictures shown since the last close(), and those passed over. */
  shown = 0;
  dropped = 0;
  /** Whether there was more to decode for the picture due than one look may. */
  private short = false;
  /** What was read and is not yet decoded. */
  private readonly frames: VideoPacket[] = [];
  /** Those of them with H.264 before them, which are shown at their very time. */
  private readonly parted = new WeakSet<VideoPacket>();
  private codec: VideoPacket["codec"] | null = null;
  /** The time of the frame shown; NaN before the first since a seek. */
  private at = Number.NaN;
  private decoder: { codec: VideoPacket["codec"]; pictures: PictureDecoder } | null = null;
  /** Whether frames are passed over until a key frame comes: the first, and the first after a seek. */
  waitsForKey = true;
  /** Whether the first picture is shown at its time: it is at once, but where the sound went on without one. */
  private waits = false;

  /** H.264's, and the picture shown of them while that is the decoder's. */
  private late: LatePictures | null = null;
  private lent: Decoded | null = null;

  /** `onPicture` hears of each picture shown, once the source has it: `resized` where its size was not the one known. */
  constructor(private readonly onPicture: (resized: boolean) => void) {}

  /**
   * The H.264 of `feed`, from its packet at `index` on, decoded with
   * `codecs`; `live` as StreamHost's. `warn` hears why it is not, where
   * they fail.
   */
  decodeH264(
    codecs: Required<MediaCodecs>,
    feed: Feed,
    index: number,
    live: boolean,
    warn: (reason: string) => void,
  ): void {
    this.late = new LatePictures(
      codecs,
      feed,
      live,
      (picture, passed) => {
        this.dropped += passed;
        const { lent } = this;
        this.lent = picture;
        this.publish(picture.picture);
        lent?.close();
      },
      warn,
    );
    // After pictures in another codec its first has a time to wait for.
    this.late.start(index, !this.waitsForKey);
  }

  /** More of the feed came, or its end: a decoder that ran out of it goes on, whether anyone looks or not. */
  more(): void {
    this.late?.more();
  }

  /** The place of the first packet that may still be asked for, where all before `next` were read. */
  needed(next: number): number {
    return Math.min(next, this.late?.needed ?? next);
  }

  /** Whether the last look ended before the picture due. */
  get behind(): boolean {
    return this.short || !!this.late?.behind;
  }

  /** Whether nothing is to play before the first picture, which is still being decoded. */
  get opening(): boolean {
    return !!this.late?.opening;
  }

  /** Resolves once the pictures shown by `time` are there: null where they are at once. */
  ready(time: number): Promise<void> | null {
    return this.late?.ready(time) ?? null;
  }

  /** The time of the frame shown where that is still to come, else of the one after it; NaN for none. */
  next(time: number): number {
    const late = this.late?.nextAt(time) ?? Number.NaN;
    const own = this.at > time ? this.at : (this.frames[0]?.time ?? Number.NaN);
    return Number.isNaN(own) || late < own ? late : own;
  }

  /** The time of what is still to be shown and how much data that is, for NetStreamInfo. */
  get buffered(): { from: number; bytes: number } {
    const frames = [...(this.late?.buffered ?? []), ...this.frames];
    return {
      from: frames[0]?.time ?? Number.NaN,
      bytes: frames.reduce((sum, frame) => sum + frame.data.length, 0),
    };
  }

  /** `packet`, the next one read, which is the feed's at `index`. */
  append(packet: VideoPacket, index: number): void {
    this.waitsForKey = false;
    const { codec } = packet;
    if (codec === "h264") {
      this.late?.append(index + 1);
    } else {
      this.frames.push(packet);
      if (this.codec === "h264") {
        this.parted.add(packet);
      }
    }

    this.codec = codec;
  }

  /** The picture due at `time`, or at once, the first since a seek. */
  show(time: number): void {
    this.late?.look(time);
    const { frames } = this;
    let due = -1;
    let before = this.at;
    while (due + 1 < frames.length) {
      const next = frames[due + 1].time;
      const exact = this.parted.has(frames[due + 1]) || (Number.isNaN(before) && this.waits);
      const at = exact ? next : Number.isNaN(before) ? time : (before + next) / 2;
      if (at > time) {
        break;
      }

      due++;
      before = next;
    }

    if (due < 0) {
      return;
    }

    // Nothing before the last key frame up to it is needed.
    let from = 0;
    for (let i = due; i > 0; i--) {
      if (frames[i].key) {
        from = i;
        break;
      }
    }

    let pixels = 0;
    let last = from;
    for (; last < due && pixels < MOST_PIXELS; last++) {
      pixels += this.decode(frames[last], false);
    }

    const shown = frames[last];
    this.short = last < due;
    this.at = shown.time;
    this.dropped += last;
    frames.splice(0, last + 1);
    // Last, as who hears of a picture of another size may have the stream play something else.
    this.decode(shown, true);
  }

  /** What comes next is the feed's packets from `index` on; `waits`: the first picture is not shown before its time. */
  restart(index: number, waits = false): void {
    this.waits = waits;
    this.short = false;
    this.frames.length = 0;
    this.codec = null;
    this.at = Number.NaN;
    this.waitsForKey = true;
    this.late?.start(index, waits);
  }

  /**
   * As restart(), but from where it ended, without a wait for a key frame:
   * a codec of Flash's own builds on the last picture, which stays in H.264
   * until the next key frame, in Flash as well.
   */
  goOn(index: number): void {
    if (this.codec === null) {
      this.restart(index);
    } else {
      this.late?.start(index, true);
    }
  }

  /** Another file plays: until its first picture nothing is shown, or the last one still if it is `kept`. */
  clear(kept: boolean): void {
    this.source.outdate();
    if (this.source.picture && !kept) {
      this.source.publish(null);
      this.lent?.close();
      this.lent = null;
    }

    this.letGo();
  }

  /** The picture shown stays for long: a copy takes the place of the decoder's own, which it needs back. */
  keep(): void {
    const { lent } = this;
    if (lent) {
      this.lent = null;
      try {
        const still = lent.still();
        if (still) {
          this.source.replace(still);
        }
      } finally {
        lent.close();
      }
    }
  }

  /** Nothing plays any more; the picture stays, as in Flash. */
  close(): void {
    this.letGo();
    this.shown = 0;
    this.dropped = 0;
  }

  /** Whether it has a decoder open. */
  get decoding(): boolean {
    return this.decoder !== null || !!this.late?.open;
  }

  /**
   * Nothing is decoded any more but from another key frame on: the decoder
   * is let go of, but for one that goOn() needs where more `mayCome`.
   */
  rest(mayCome = false): void {
    if (!mayCome) {
      this.decoder?.pictures.close();
      this.decoder = null;
    }

    this.late?.close();
    this.keep();
  }

  private letGo(): void {
    this.rest();
    this.late = null;
    this.restart(0);
  }

  private decode(packet: VideoPacket, wanted: boolean): number {
    const { codec } = packet;
    if (this.decoder?.codec !== codec) {
      this.decoder?.pictures.close();
      this.decoder = isOwn(codec)
        ? { codec, pictures: new WasmPictures(codec, (picture) => this.publish(picture)) }
        : null;
    }

    return this.decoder?.pictures.decode(packet, wanted) ?? 0;
  }

  private publish(picture: Decoded["picture"]): void {
    const { source } = this;
    const resized = picture.width !== source.width || picture.height !== source.height;
    source.publish(picture);
    this.shown++;
    this.onPicture(resized);
  }
}

/** Loads what decodes `packet`'s codec, once. */
export const prepareVideo = (): Promise<void> => loadDecoders();

/** Flash's own codecs, by @swf2es/native/video, which answers at once. */
class WasmPictures implements PictureDecoder {
  private decoder: VideoDecoder | null = null;
  private pixels: Uint8Array | null = null;
  /** Whether the frames before the next one were decoded, back to a key frame. */
  private based = false;
  /** Whether it has a picture that was not shown. */
  private newer = false;
  private traps = 0;

  constructor(
    private readonly codec: OwnCodec,
    private readonly show: (picture: Picture) => void,
  ) {}

  decode(packet: VideoPacket, wanted: boolean): number {
    if (this.decoder?.ended) {
      // Another video's frame trapped the module they share: on from the next key frame.
      this.close();
    }

    const module = videoDecoders();
    if (!module || this.traps >= MOST_TRAPS || !(this.based || packet.key)) {
      return 0;
    }

    const { DECODE_RESULTS, FRAME_KINDS } = module;
    try {
      this.decoder ??= new module.VideoDecoder(module.VIDEO_CODECS[this.codec], LARGEST, LARGEST);
    } catch {
      // No memory for another.
      this.traps = MOST_TRAPS;
      return 0;
    }

    const { decoder } = this;
    // Nothing builds on a droppable frame.
    if (!wanted && decoder.kind(packet.data) === FRAME_KINDS.droppable) {
      return 0;
    }

    // A frame that does not decode leaves the picture before it, as an empty one does.
    this.newer = decoder.decode(packet.data) === DECODE_RESULTS.decoded || this.newer;
    this.based = true;
    const width = decoder.width - packet.cutWidth;
    const height = decoder.height - packet.cutHeight;
    if (wanted && this.newer && width > 0 && height > 0) {
      const pixels = decoder.pixels(0, this.pixels, width, height);
      if (pixels) {
        this.pixels = pixels;
        this.newer = false;
        this.show({ width, height, pixels });
      }
    }

    if (decoder.ended) {
      // It trapped: the next key frame starts another.
      this.close();
      this.traps++;
      return 0;
    }

    return width * height;
  }

  close(): void {
    this.decoder?.close();
    this.decoder = null;
    this.based = false;
    this.newer = false;
  }
}
