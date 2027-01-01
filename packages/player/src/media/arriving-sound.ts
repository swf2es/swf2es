// A sound that plays while the network still brings it, as AVM1's streaming
// Sound.loadSound does. Where it is goes by the player's clock, as every
// other sound's place and end do; the device is fed the frames that came a
// little ahead of that. Where the sound has played all there is, it waits
// until enough has come, and goes on from there.
import { mp3Available, prepareMp3 } from "@swf2es/native/mp3";
import type { AudioHost, DecodedSound, PlayingSound, SoundMix, StreamingSound } from "./audio.js";
import { CaptureResampler } from "./capture-resampler.js";
import { EXTRACT_RATE, Mp3Stream } from "./extract.js";
import type { ArrivingMp3 } from "./mp3.js";
import type { Arriving, SoundHost } from "./sounds.js";

/** How far ahead of what is heard the device is fed, in ms: a page busy for less is not heard. */
export const LEAD = 2000;

/** The least the device is given at a time, in ms, but for the sound's end: not a buffer a frame. */
export const STEP = 250;

/** Makes the device's samples of a sound's at `rate`, a channel each, one run of them after another. */
export function toDevice(rate: number): (pcm: Float32Array[]) => Float32Array[] {
  if (rate === EXTRACT_RATE) {
    return (pcm) => pcm;
  }

  const resamplers = [0, 1].map(() => new CaptureResampler(rate, EXTRACT_RATE));
  return (pcm) => pcm.map((channel, i) => resamplers[i].push(channel));
}

/** Whether MP3 frames can be decoded here, undefined until that is known. */
let decoder: boolean | undefined;

/** The decoder made ready for a sound to come, whose first frames may play at once. */
export function prepareArriving(): void {
  void prepareMp3().then(() => {
    decoder = mp3Available();
  });
}

export class ArrivingSound implements Arriving {
  /** Where it was, in ms into the sound, when the clock read `since`; or where it waits, for null. */
  private from: number;
  private since: number | null = null;
  /** The ms of sound to have ahead before it goes on; 0 for any at all. */
  private wanted: number;
  private stopped = false;
  private over = false;
  private stream: StreamingSound | null = null;
  /** Let go of once it is over: Chrome has room for some hundred of their memories. */
  private frames: Mp3Stream | null = null;
  /** Null until the device is fed. */
  private converted: ((pcm: Float32Array[]) => Float32Array[]) | null = null;
  /** The sound's samples the device was given. */
  private fed = 0;
  /** Whether the device failed it: it goes on by the clock, unheard. */
  private silent = false;
  /** The whole sound as a host without streams plays it, null where it cannot. */
  private decoded: DecodedSound | null | undefined;
  private decoding = false;
  private playing: PlayingSound | null = null;
  private mix: SoundMix = {
    volume: 1,
    leftToLeft: 1,
    leftToRight: 0,
    rightToLeft: 0,
    rightToRight: 1,
  };

  /**
   * `source` from `start` ms, as soon as any of it has come, or, with
   * `buffered`, once `bufferMs()` of it are ahead or all has come, as it
   * always waits after it ran out.
   */
  constructor(
    private readonly h: SoundHost,
    private readonly source: ArrivingMp3,
    start: number,
    buffered: boolean,
    private readonly bufferMs: () => number,
  ) {
    this.from = source.whole.length === 0 ? start : Math.min(start, source.durationMs);
    this.wanted = buffered ? bufferMs() : 0;
  }

  /** Where it is in the sound, in ms. */
  get at(): number {
    return this.since === null
      ? this.from
      : Math.min(this.source.durationMs, this.from + Math.max(0, this.h.now - this.since));
  }

  /** Whether the device is done with it: a moment after the clock is, or never started. */
  get ended(): boolean | undefined {
    if (!this.over) {
      return false;
    }

    const device = this.stream ?? this.playing;
    return device === null ? true : device.ended;
  }

  /** Each frame, and as the device asks for more: whether it has played to its end. */
  pump(): boolean {
    if (this.stopped || this.over) {
      return this.over;
    }

    const source = this.source;
    const at = this.at;
    if (source.complete && at >= source.durationMs) {
      this.over = true;
      this.frames = null;
      this.hold(at);
      this.stream?.finish();
      return true;
    }

    if (this.since !== null && at >= source.durationMs) {
      this.hold(at, this.bufferMs());
    }

    if (this.since === null) {
      const ahead = source.durationMs - this.from;
      if (ahead <= 0 || (!source.complete && ahead < this.wanted)) {
        return false;
      }

      this.since = this.h.now;
    }

    const audio = this.h.audio;
    if (audio && !this.silent) {
      try {
        this.feed(audio, at);
      } catch {
        this.silent = true;
        this.stream?.stop();
      }
    }

    return false;
  }

  stop(): void {
    this.hold(this.at);
    this.stopped = true;
    this.frames = null;
    this.stream?.stop();
    this.playing?.stop();
  }

  setMix(mix: SoundMix): void {
    this.mix = mix;
    this.stream?.setMix(mix);
    this.playing?.setMix(mix);
  }

  /** Stands at `at` until a pump finds `wanted` ms of it ahead. */
  private hold(at: number, wanted = 0): void {
    this.from = at;
    this.since = null;
    this.wanted = wanted;
  }

  /**
   * The device given what it plays next. It is waited for as it opens; one
   * the browser holds until a click is not, and joins in where the sound is
   * by then.
   */
  private feed(audio: AudioHost, at: number): void {
    if (decoder === undefined) {
      this.hold(at);
      return;
    }

    if (!decoder || !audio.stream) {
      this.playWhole(audio, at);
      return;
    }

    this.stream ??= audio.stream(this.mix, () => this.pump());
    if (this.stream.waiting) {
      if (!audio.blocked) {
        this.hold(at);
      }

      return;
    }

    const { rate, samplesPerFrame, whole, complete } = this.source;
    const total = (whole.length / 2) * samplesPerFrame;
    const played = Math.floor((at * rate) / 1000);
    if (this.converted === null || this.fed < played) {
      // Its start, or the device fell behind the clock: on from where the sound is.
      this.converted = toDevice(rate);
      this.fed = played;
    }

    const target = Math.min(total, played + Math.ceil((LEAD * rate) / 1000));
    if (target > this.fed && (target === total || target - this.fed >= (STEP * rate) / 1000)) {
      this.stream.append(this.converted(this.decode(this.fed, target)));
      this.fed = target;
    }

    if (complete && this.fed >= total) {
      this.stream.finish();
    }
  }

  /** The samples `from` up to `to`, in stereo. */
  private decode(from: number, to: number): Float32Array[] {
    this.frames ??= new Mp3Stream(this.source);
    const { frames } = this;
    const left = new Float32Array(to - from);
    const right = new Float32Array(to - from);
    const { samplesPerFrame, channels } = this.source;
    const second = channels - 1;
    for (let at = from; at < to; ) {
      const frame = Math.floor(at / samplesPerFrame);
      const first = frame * samplesPerFrame;
      const end = Math.min(to, first + samplesPerFrame);
      const pcm = frames.frame(frame);
      for (; at < end; at++) {
        const i = (at - first) * channels;
        left[at - from] = pcm[i];
        right[at - from] = pcm[i + second];
      }
    }

    return [left, right];
  }

  /** On a host without streams, or an engine without the decoder: the host's decode, once all has come. */
  private playWhole(audio: AudioHost, at: number): void {
    if (this.source.complete && !this.decoding) {
      this.decoding = true;
      audio.decode(this.source.bytes).then(
        (decoded) => {
          this.decoded = decoded;
        },
        () => {
          this.decoded = null;
        },
      );
    }

    if (this.decoded === undefined) {
      this.hold(at);
    } else if (this.decoded !== null && this.playing === null) {
      this.playing = this.decoded.play(at, 1, this.mix);
    }
  }
}
