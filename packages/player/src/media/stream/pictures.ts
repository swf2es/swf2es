// A stream's pictures: which of its frames is due, and its decoding. The
// one nearest the stream's time is shown, so up to half a frame early, as
// Flash shows them. Those that came and went between two looks are decoded,
// as the ones after them build on them, but not shown.
import type { VideoPacket } from "@swf2es/format";
import type { VideoDecoder } from "@swf2es/native/video";
import { loadDecoders, videoDecoders } from "../embedded-video.js";
import { VideoSource } from "../video.js";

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
type Decoded = "sorenson" | "vp6" | "vp6Alpha";

const isDecoded = (codec: VideoPacket["codec"]): codec is Decoded =>
  codec === "sorenson" || codec === "vp6" || codec === "vp6Alpha";

export const playsVideo = (packet: VideoPacket): boolean => isDecoded(packet.codec);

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

/**
 * Makes pictures of frames, given in the order they are decoded. One that
 * answers later, as a browser's own does, shows its picture then.
 */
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
  /** Whether the last look ended before the picture due: there was more to decode than one may. */
  behind = false;
  /** What was read and is not yet decoded. */
  private readonly frames: VideoPacket[] = [];
  /** The time of the frame shown; NaN before the first since a seek. */
  private at = Number.NaN;
  private decoder: { codec: VideoPacket["codec"]; pictures: PictureDecoder } | null = null;
  /** Whether the next frame must be a key frame: the first, and the first after a seek. */
  private fresh = true;
  /** Whether the first picture is shown at its time: it is at once, but where the sound went on without one. */
  private waits = false;

  /** `onPicture` hears of each picture shown, once the source has it: `resized` where its size was not the one known. */
  constructor(private readonly onPicture: (resized: boolean) => void) {}

  /** Whether frames are passed over until a key frame comes. */
  get waitsForKey(): boolean {
    return this.fresh && this.frames.length === 0;
  }

  /** The time of the frame shown where that is still to come, else of the one after it; NaN for none. */
  next(time: number): number {
    return this.at > time ? this.at : (this.frames[0]?.time ?? Number.NaN);
  }

  /** The time of what is still to be shown and how much data that is, for NetStreamInfo. */
  get buffered(): { from: number; bytes: number } {
    return {
      from: this.frames[0]?.time ?? Number.NaN,
      bytes: this.frames.reduce((sum, frame) => sum + frame.data.length, 0),
    };
  }

  /** `packet`, the next one read. */
  append(packet: VideoPacket): void {
    this.frames.push(packet);
  }

  /** The picture due at `time`, or at once, the first since a seek. */
  show(time: number): void {
    const { frames } = this;
    let due = -1;
    let before = this.at;
    while (due + 1 < frames.length) {
      const next = frames[due + 1].time;
      const at = Number.isNaN(before) ? (this.waits ? next : time) : (before + next) / 2;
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

    this.behind = last < due;
    this.decode(frames[last], true);
    this.at = frames[last].time;
    this.dropped += last;
    this.fresh = false;
    frames.splice(0, last + 1);
  }

  /** What comes next is from another place in the file; `waits`: its first picture is not shown before its time. */
  restart(waits = false): void {
    this.waits = waits;
    this.behind = false;
    this.frames.length = 0;
    this.at = Number.NaN;
    this.fresh = true;
  }

  /** Another file plays: until its first picture nothing is shown, or the last one still if it is `kept`. */
  clear(kept: boolean): void {
    this.letGo();
    this.source.outdate();
    if (this.source.picture && !kept) {
      this.source.publish(null);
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
    return this.decoder !== null;
  }

  /** Nothing is decoded any more but from another key frame on: the decoder is let go of. */
  rest(): void {
    this.decoder?.pictures.close();
    this.decoder = null;
  }

  private letGo(): void {
    this.restart();
    this.rest();
  }

  private decode(packet: VideoPacket, wanted: boolean): number {
    const { codec } = packet;
    if (this.decoder?.codec !== codec) {
      this.decoder?.pictures.close();
      this.decoder = isDecoded(codec)
        ? { codec, pictures: new WasmPictures(codec, (picture) => this.publish(picture)) }
        : null;
    }

    return this.decoder?.pictures.decode(packet, wanted) ?? 0;
  }

  private publish(picture: Picture): void {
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
    private readonly codec: Decoded,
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
