// The video a SWF holds in its timeline: DefineVideoStream's frames, which
// VideoFrame tags carry and a placed Video picks by its place's ratio. A
// frame builds on those before it back to a key frame, so each video on the
// stage has a decoder of its own, which goes on from frame to frame, and
// from the last key frame where the timeline jumps. A frame is decoded when
// something first asks for its picture, a draw or a script, so one that
// nothing shows costs nothing. The decoders are a Wasm module of their own
// (@swf2es/native/video), loaded with the first SWF that has such video.
import type { VideoDecoder } from "@swf2es/native/video";
import { untimed } from "../bitmap/draw-clock.js";
import type { DisplayObject } from "../display/displayobject.js";
import { frameAround } from "../display/picture.js";
import type { VideoCharacter } from "../display/timeline.js";
import type { VideoObject } from "../display/videoobject.js";
import { VideoSource } from "./video.js";

type Decoders = typeof import("@swf2es/native/video");

/** DefineVideoStream's codecs that are decoded. */
const SORENSON = 2;
const VP6 = 4;
const VP6_ALPHA = 5;
const CODECS: ReadonlySet<number> = new Set([SORENSON, VP6, VP6_ALPHA]);

/** The most pixels a frame may have either way, about the largest BitmapData Flash makes. */
const LARGEST = 4096;

/** How many of the player's frames a decoder is kept for a video off the stage. */
const KEPT_FRAMES = 60;

/** How many frames a video that is played and not drawn may be behind before it is decoded all the same. */
const LAG = 30;

/** How many frames may trap the decoder before the stream is given up. */
const MOST_TRAPS = 3;

/** What a frame is besides the module's kinds (FRAME_KINDS). */
const UNASKED = -128;
const MISSING = 100;
const REFUSED = 101;

let decoders: Decoders | null = null;
let loading: Promise<void> | null = null;
let loaded = false;

/** Whether `stream` has frames to decode, and the decoders are still to be loaded. */
export function needsDecoders(stream: VideoCharacter): boolean {
  return !loaded && stream.frames.length > 0 && CODECS.has(stream.codec);
}

/** Load the decoders, once; without them, as where a page's CSP allows no Wasm, videos stay empty. */
export function loadDecoders(): Promise<void> {
  loading ??= import("@swf2es/native/video")
    .then(async (module) => {
      decoders = (await module.prepareVideo()) ? module : null;
    })
    .catch(() => {})
    .then(() => {
      loaded = true;
      if (!decoders) {
        console.warn("swf2es: @swf2es/native/video did not load: video is not shown");
      }
    });

  return loading;
}

/** The decoders, once loaded; null before, and where they cannot be. */
export const videoDecoders = (): Decoders | null => decoders;

/** One decoder, and the picture of the video it plays for. */
interface Playback {
  /** The video it is for; null once closed. */
  owner: WeakRef<DisplayObject> | null;
  decoder: VideoDecoder;
  /** The frame its decoder is at. -1 for none. */
  position: number;
  /** Whether the next frame builds on it: a key frame is at or before it. */
  based: boolean;
  /** The frame `source` shows, -1 for none, and the deblocking it was made with. */
  shown: number;
  deblocking: number;
  /** Whether the decoder has a picture that `source` has not. */
  newer: boolean;
  source: VideoSource;
  /** `source`'s pixels, written over for each picture of the same size; null while it has an empty one. */
  pixels: Uint8Array | null;
  /** The player's frames since it was last asked for its picture. */
  idle: number;
}

/** The streams with decoders open. */
const open = new Set<EmbeddedVideo>();

/** A stream's playbacks: one for each of its videos that are shown. */
export class EmbeddedVideo {
  /** What each frame is, asked of the decoder once. */
  private readonly kinds: Int8Array;
  readonly playbacks: Playback[] = [];
  private traps = 0;
  /** Whether nothing of it is decoded any more: it trapped too often, or a decoder could not be made. */
  private dead = false;

  constructor(private readonly stream: VideoCharacter) {
    this.kinds = new Int8Array(stream.frames.length).fill(UNASKED);
    for (let i = 0; i < stream.frames.length; i++) {
      if (!stream.frames[i]) {
        this.kinds[i] = MISSING;
      }
    }
  }

  /** The playback `video` has, or null. */
  private playbackOf(video: VideoObject): Playback | null {
    for (const playback of this.playbacks) {
      if (playback.owner === video.ref) {
        return playback;
      }
    }

    return null;
  }

  /** `video`'s picture at its frame, decoded if it is not yet; null where nothing can be. */
  sourceOf(video: VideoObject): VideoSource | null {
    if (!decoders || this.dead) {
      return this.playbackOf(video)?.source ?? null;
    }

    const { frame } = video;
    // Flash filters no other codec's pictures, whatever the stream says.
    const deblocking = this.stream.codec === SORENSON ? video.frameDeblocking : 0;
    let playback = this.playbackOf(video);
    if (playback?.shown !== frame) {
      playback = untimed(() => this.show(playback ?? this.take(video, frame), frame, deblocking));
    }

    if (playback) {
      playback.idle = 0;
    }

    return playback?.source ?? null;
  }

  /**
   * `video` goes to another frame, and may not be drawn there: hidden, or
   * in a page that is. Where no key frame is near, one frame is decoded for
   * each it is ahead of the decoder by more than LAG, so that showing it
   * later does not stop the player to decode all of them.
   */
  follow(video: VideoObject): void {
    const { frame } = video;
    if (!decoders || this.dead || frame <= LAG) {
      return;
    }

    let playback = this.playbackOf(video);
    if (playback && frame > playback.position && frame - playback.position <= LAG) {
      return;
    }

    if (!frameAround(video)) {
      return;
    }

    playback ??= this.take(video, frame);
    if (!playback || (playback.decoder.ended && !this.renew(playback))) {
      return;
    }

    const from = this.start(playback, frame);
    if (from >= 0 && frame - from >= LAG) {
      this.decode(playback, from, from);
    }
  }

  /** Its videos may be drawn otherwise now, as its smoothing changed. */
  redraw(): void {
    for (const { owner } of this.playbacks) {
      (owner?.deref() as VideoObject | undefined)?.pixelsChanged(false);
    }
  }

  /** Close what `closes` says to. */
  close(closes: (playback: Playback) => boolean): void {
    const { playbacks } = this;
    for (let i = playbacks.length - 1; i >= 0; i--) {
      const playback = playbacks[i];
      if (closes(playback)) {
        playback.decoder.close();
        playback.owner = null;
        playbacks.splice(i, 1);
      }
    }

    if (playbacks.length === 0) {
      open.delete(this);
    }
  }

  /**
   * A playback for `video`, at `frame`: one no video on the stage has, for
   * `video` on it, as where a timeline that loops makes its video anew, or
   * another one. Of those the one that has the least to decode.
   */
  private take(video: VideoObject, frame: number): Playback | null {
    const staged = frameAround(video) !== undefined;
    let best: Playback | null = null;
    let bestAt = -2;
    for (const playback of this.playbacks) {
      const owner = playback.owner?.deref();
      // Two off the stage that scripts draw by turns keep one each.
      if (owner && (frameAround(owner) || !(staged || playback.idle > 1))) {
        continue;
      }

      const at = playback.position <= frame ? playback.position : -1;
      if (at > bestAt) {
        best = playback;
        bestAt = at;
      }
    }

    best ??= this.add();
    if (!best) {
      return null;
    }

    if (best.owner !== video.ref) {
      best.owner = video.ref;
      best.idle = 0;
      best.shown = -1;
      // Its picture is this video's too where it goes on from there.
      const { position } = best;
      if (position !== frame && (position > frame || this.start(best, frame) !== position + 1)) {
        this.forget(best);
      }
    }

    return best;
  }

  private add(): Playback | null {
    const decoder = this.decoder();
    if (!decoder) {
      return null;
    }

    const playback: Playback = {
      owner: null,
      decoder,
      position: -1,
      based: false,
      shown: -1,
      deblocking: 0,
      newer: false,
      source: new VideoSource(),
      pixels: null,
      idle: 0,
    };
    this.playbacks.push(playback);
    open.add(this);
    return playback;
  }

  private decoder(): VideoDecoder | null {
    try {
      return decoders && new decoders.VideoDecoder(this.stream.codec, LARGEST, LARGEST);
    } catch {
      // No memory for another instance, or the module does not know the codec.
      this.dead = true;
      return null;
    }
  }

  /** Have `playback` start anew, at a key frame, with no picture before it. */
  private forget(playback: Playback): void {
    playback.decoder.reset();
    playback.position = -1;
    playback.based = false;
    playback.newer = false;
    if (playback.source.picture) {
      playback.source.publish(null);
    }
  }

  /** `playback` at `frame`: its picture that frame's, or the last one before it that could be decoded. */
  private show(playback: Playback | null, frame: number, deblocking: number): Playback | null {
    if (!decoders || !playback) {
      return playback;
    }

    // Again where a frame trapped, which the next pass leaves out.
    for (;;) {
      if (this.dead) {
        return playback;
      }

      if (playback.decoder.ended && !this.renew(playback)) {
        return playback;
      }

      const from = this.start(playback, frame);
      if (playback.decoder.ended || (from >= 0 && !this.decode(playback, from, frame))) {
        continue;
      }

      if (playback.position !== frame) {
        playback.position = frame;
        playback.based = false;
      }

      if (this.kind(playback, frame) === decoders.FRAME_KINDS.broken) {
        // Flash shows nothing for a frame whose header it cannot read, and goes on after it.
        if (playback.source.picture) {
          playback.source.publish(null);
        }

        playback.newer = true;
      } else if (playback.based && (playback.newer || playback.shown < 0)) {
        if (!this.publish(playback, frame, deblocking)) {
          continue;
        }

        playback.newer = false;
      }

      playback.shown = frame;
      return playback;
    }
  }

  /** Give `playback`'s source the decoder's picture, unless it has it; false where the decoder trapped. */
  private publish(playback: Playback, frame: number, deblocking: number): boolean {
    if (!playback.newer && playback.deblocking === deblocking) {
      return true;
    }

    const { decoder } = playback;
    const { codec } = this.stream;
    let { width, height } = decoder;
    if (codec !== SORENSON) {
      // VP6 codes whole macroblocks: Flash cuts a picture to the stream's size, and shows
      // nothing of one that is smaller.
      const whole = { width, height };
      ({ width, height } = this.stream);
      if (width === 0 || height === 0) {
        return true;
      }

      if (width > whole.width || height > whole.height) {
        this.publishEmpty(playback, codec === VP6 ? 255 : 0);
        return true;
      }
    }

    const pixels = decoder.pixels(deblocking, playback.pixels, width, height);
    if (!pixels) {
      if (decoder.ended) {
        this.trapped(frame);
      }

      return !decoder.ended;
    }

    playback.pixels = pixels;
    playback.deblocking = deblocking;
    playback.source.publish({ width, height, pixels });
    return true;
  }

  /** A picture of the stream's size with nothing in it: black, of alpha `alpha`. */
  private publishEmpty(playback: Playback, alpha: number): void {
    const { width, height } = this.stream;
    const shown = playback.pixels === null && playback.source.picture !== null;
    if (shown || width > LARGEST || height > LARGEST) {
      return;
    }

    const pixels = new Uint8Array(width * height * 4);
    if (alpha > 0) {
      for (let i = 3; i < pixels.length; i += 4) {
        pixels[i] = alpha;
      }
    }

    playback.pixels = null;
    playback.source.publish({ width, height, pixels });
  }

  /**
   * Where `playback` starts to decode for `frame`: the last key frame, or
   * the frame after its own where that is later; -1 where it is there
   * already, or no frame up to it is a key frame: then Flash decodes
   * nothing, and what it showed stays.
   */
  private start(playback: Playback, frame: number): number {
    const { position } = playback;
    if (position === frame) {
      return -1;
    }

    const next = position < frame ? position + 1 : 0;
    for (let i = frame; i >= next; i--) {
      if (this.kind(playback, i) === decoders?.FRAME_KINDS.key) {
        return i;
      }
    }

    return next > 0 && playback.based ? next : -1;
  }

  /**
   * Decode the frames from `from` to `to`, but those that nothing after
   * them builds on; false where one trapped.
   */
  private decode(playback: Playback, from: number, to: number): boolean {
    const { decoder } = playback;
    const { FRAME_KINDS, DECODE_RESULTS } = decoders as Decoders;
    const decode = (i: number): void => {
      const data = this.stream.frames[i];
      const result = data && !decoder.ended ? decoder.decode(data) : DECODE_RESULTS.repeated;
      if (result === DECODE_RESULTS.trapped) {
        this.trapped(i);
      } else if (result === DECODE_RESULTS.decoded) {
        playback.newer = true;
        droppable = -1;
      }
    };

    // The last one passed by, until another gives a picture.
    let droppable = -1;
    for (let i = from; i <= to; i++) {
      const kind = this.kind(playback, i);
      if (kind === FRAME_KINDS.droppable) {
        droppable = i;
      } else if (kind !== MISSING && kind !== REFUSED && kind !== FRAME_KINDS.broken) {
        decode(i);
      }

      if (decoder.ended) {
        return false;
      }
    }

    if (droppable >= 0) {
      decode(droppable);
      if (decoder.ended) {
        return false;
      }
    }

    playback.position = to;
    playback.based = true;
    return true;
  }

  /** What frame `i` is: one of FRAME_KINDS, MISSING or REFUSED. */
  private kind(playback: Playback, i: number): number {
    const kind = this.kinds[i];
    const data = this.stream.frames[i];
    if (kind !== UNASKED || !data || playback.decoder.ended) {
      return kind;
    }

    this.kinds[i] = playback.decoder.kind(data);
    if (playback.decoder.ended) {
      this.trapped(i);
    }

    return this.kinds[i];
  }

  /** Frame `i` trapped the module, which ended every decoder of it: it is not given to one again. */
  private trapped(i: number): void {
    this.kinds[i] = REFUSED;
    this.traps++;
    if (this.traps >= MOST_TRAPS) {
      this.dead = true;
      // What each shows stays; the instance that trapped goes.
      for (const { decoder } of this.playbacks) {
        decoder.close();
      }
    }
  }

  /** Another decoder for `playback`, whose own ended with its instance: maybe for another video's frame. */
  private renew(playback: Playback): boolean {
    playback.decoder.close();
    const decoder = this.decoder();
    if (!decoder) {
      return false;
    }

    playback.decoder = decoder;
    playback.position = -1;
    playback.based = false;
    playback.newer = false;
    return true;
  }
}

/** The stream's playbacks, made as its first video is asked for its picture. */
export function embeddedVideo(stream: VideoCharacter): EmbeddedVideo {
  stream.embedded ??= new EmbeddedVideo(stream);
  return stream.embedded;
}

let played = 0;

/** How many frames the page's players have played. */
export const framesPlayed = (): number => played;

/**
 * A player begins a frame: the decoders of videos off the stage since
 * KEPT_FRAMES, which a script may have kept, are closed. Asked again, such
 * a video is decoded again.
 */
export function embeddedVideosFrame(): void {
  played++;
  if (open.size > 0) {
    for (const video of open) {
      video.close((playback) => {
        if (++playback.idle <= KEPT_FRAMES) {
          return false;
        }

        const owner = playback.owner?.deref();
        return !owner || !frameAround(owner);
      });
    }
  }
}

/** A player ended: `stage`'s decoders are closed, and those of videos on no stage, maybe its own. */
export function embeddedVideosEnded(stage: DisplayObject): void {
  for (const video of open) {
    video.close((playback) => {
      const owner = playback.owner?.deref();
      return !owner || !frameAround(owner) || stage.encloses(owner);
    });
  }
}
