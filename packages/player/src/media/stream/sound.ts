// A stream's sound. The packets are played end to end, whatever their times
// say, as Flash plays them: where a file has a hole in its sound, or the
// sound starts late, the stream's time jumps to the sound's. So the stream's
// clock is this: how much of the sound was heard, and the time of the packet
// that is heard then. The device says how much that is where it plays; where
// there is none, or the browser holds it until a click, it is what the
// player's clock says, and the device joins in where the sound is by then.
import type { SoundPacket } from "@swf2es/format";
import { decodeAdpcm, NELLYMOSER_SAMPLES, NellymoserDecoder } from "@swf2es/native/audio";
import { Mp3Decoder, mp3Available } from "@swf2es/native/mp3";
import { LEAD, STEP, toDevice } from "../arriving-sound.js";
import type { SoundMix, StreamingSound } from "../audio.js";
import { ArrivingMp3 } from "../mp3.js";
import {
  type Arriving,
  type SoundHost,
  startArrivingSound,
  stopTimelineSound,
  type TimelineSound,
} from "../sounds.js";

/** The codecs decoded here. */
const CODECS: ReadonlySet<string> = new Set(["pcm", "adpcm", "mp3", "nellymoser"]);

/** How near the end the device's position is it, in ms: its samples and the packets' are counted apart. */
const EDGE = 1;

/** Nellymoser's bytes a block. */
const NELLYMOSER_BLOCK = 64;

export const playsSound = (packet: SoundPacket): boolean => CODECS.has(packet.codec);

/** A piece of the sound, whole to its decoder: a frame of MP3, or another codec's packet. */
interface Piece {
  codec: SoundPacket["codec"];
  /** The stream's time it is of, in ms. */
  time: number;
  /** Where it starts in the sound played end to end, and how long it lasts, in ms. */
  start: number;
  length: number;
  rate: number;
  channels: 1 | 2;
  /** Its samples a channel. */
  samples: number;
  /** 8 or 16 bits, of PCM. */
  size: 8 | 16;
  data: Uint8Array;
}

export class StreamSound implements Arriving {
  /** Whether the mixer stopped it for good, as SoundMixer.stopAll does: Flash's stream then reads no further either. */
  silenced = false;

  /** What is not yet played, the piece that plays first. */
  private readonly pieces: Piece[] = [];
  /** How much of the sound was played, and how much there is so far, in ms. */
  private position = 0;
  private end = 0;
  /** Whether no more of it comes. */
  private complete = false;

  /** An MP3's bytes on their way to be frames, and the packets whose first frame is still to come. */
  private mp3: ArrivingMp3 | null = null;
  private arrived = 0;
  private readonly tags: { at: number; time: number }[] = [];
  /** Where the last piece ends, by its time. */
  private last = 0;

  /** Its place in the mixer while it plays. */
  private channel: TimelineSound | null = null;
  private device: StreamingSound | null = null;
  /** The position as the device was first fed, and up to which it was; null before that. */
  private base = 0;
  private fed: number | null = null;
  /** Whether the device ran for it once: it is not waited for again. */
  private ran = false;
  private line: Line | null = null;
  /** Decoded for the device, and not given to it yet. */
  private readonly held: Float32Array[][] = [];
  private mix: SoundMix = {
    volume: 1,
    leftToLeft: 1,
    leftToRight: 0,
    rightToLeft: 0,
    rightToRight: 1,
  };

  /** `live`: whether the device's clock leads. A player stepped by hand goes by its own. */
  constructor(
    private readonly h: SoundHost,
    private readonly live: boolean,
    private readonly own: () => SoundMix,
  ) {}

  /** How much of it was played, in ms. */
  get at(): number {
    return this.position;
  }

  /** How much of it is still to be played, in ms. */
  get left(): number {
    return this.end - this.position;
  }

  /** The times of what is still to be played and how much data that is, for NetStreamInfo. */
  get buffered(): { from: number; bytes: number } {
    let bytes = 0;
    for (const piece of this.pieces) {
      bytes += piece.data.length;
    }

    return { from: this.pieces[0]?.time ?? Number.NaN, bytes };
  }

  /** `packet`, the next one read. */
  append(packet: SoundPacket): void {
    if (packet.codec === "mp3") {
      this.mp3 ??= new ArrivingMp3();
      this.tags.push({ at: this.arrived, time: packet.time });
      this.arrived += packet.data.length;
      this.mp3.append(packet.data);
      this.takeFrames();
      return;
    }

    const { format } = packet;
    if (!format || !playsSound(packet)) {
      return;
    }

    let { data } = packet;
    const { sampleSize: size, sampleRate: rate, channels } = format;

    let samples = 0;
    switch (packet.codec) {
      case "pcm":
        samples = Math.floor((data.length * 8) / (size * channels));
        break;
      case "nellymoser":
        samples = Math.floor(data.length / NELLYMOSER_BLOCK) * NELLYMOSER_SAMPLES;
        break;
      case "adpcm": {
        // Decoded here, as its length is not told before.
        const pcm = decodeAdpcm(data, channels);
        data = new Uint8Array(pcm.buffer);
        samples = pcm.length / channels;
        break;
      }
    }

    this.add({ codec: packet.codec, time: packet.time, rate, channels, samples, size, data });
  }

  /** No more of it comes. */
  finish(): void {
    if (this.complete) {
      return;
    }

    if (this.mp3) {
      this.mp3.finish();
      this.takeFrames();
    }

    this.complete = true;
  }

  /** The stream is at its end: the device plays out what it was given. */
  leaveOff(): void {
    this.complete = true;
    this.position = this.end;
    this.pieces.length = 0;
    this.device?.finish();
  }

  /** It plays, or goes on after pause() or the mixer's stop, from where it is. */
  play(): void {
    this.silenced = false;
    if (this.channel === null) {
      this.channel = startArrivingSound(this.h, this, this.own, () => {});
      // Without a channel it is not heard, but the stream's time is its all the same.
      if (this.channel) {
        this.open();
      }
    }
  }

  /** It stands where it is, out of the mixer. */
  pause(): void {
    const { channel } = this;
    this.channel = null;
    if (channel) {
      stopTimelineSound(this.h, channel);
    }
  }

  /** The mixer's stop, or pause()'s through it. */
  stop(): void {
    this.drop();
    if (this.channel !== null) {
      this.channel = null;
      this.silenced = !this.over;
    }
  }

  setMix(mix: SoundMix): void {
    this.mix = mix;
    this.device?.setMix(mix);
  }

  /** Whether the mixer is done with it. */
  pump(): boolean {
    return this.over;
  }

  get ended(): boolean {
    return this.over && this.device?.ended !== false;
  }

  /**
   * The stream's time, `passed` ms by the player's clock after it was last
   * asked; NaN with no sound left to be played, where the time is not the
   * sound's to say.
   */
  advance(passed: number): number {
    const { pieces } = this;
    if (pieces.length === 0) {
      return Number.NaN;
    }

    const led = this.led();
    if (led === "opening") {
      return pieces[0].time + this.position - pieces[0].start;
    }

    if (led === "clock") {
      // Before it moves on: a device that starts now has what comes next, all of it.
      this.feed();
      this.position += passed;
    }

    this.feed();
    if (led === "device") {
      this.position = this.heard();
    }

    let last = pieces[0];
    while (pieces.length > 0 && this.position >= pieces[0].start + pieces[0].length) {
      last = pieces.shift() as Piece;
    }

    const time = (pieces[0] ?? last).time + this.position - (pieces[0] ?? last).start;
    if (this.end - this.position <= (led === "device" ? EDGE : 0)) {
      pieces.length = 0;
      this.position = this.end;
    }

    return time;
  }

  private get over(): boolean {
    return this.complete && this.pieces.length === 0;
  }

  /** The frames whole so far, each at its packet's time where it is the first to start in one, else after the one before it. */
  private takeFrames(): void {
    const mp3 = this.mp3 as ArrivingMp3;
    const { tags } = this;
    for (const { at, data } of mp3.take()) {
      let time = this.last;
      while (tags.length > 0 && tags[0].at <= at) {
        time = (tags.shift() as { time: number }).time;
      }

      const { rate, channels, samplesPerFrame: samples } = mp3;
      this.add({ codec: "mp3", time, rate, channels, samples, size: 16, data });
    }
  }

  private add(piece: Omit<Piece, "start" | "length">): void {
    const length = (piece.samples * 1000) / piece.rate;
    if (length > 0) {
      this.pieces.push({ ...piece, start: this.end, length });
      this.end += length;
      this.last = piece.time + length;
    }
  }

  private open(): void {
    const { audio } = this.h;
    this.fed = null;
    this.line = null;
    this.held.length = 0;
    try {
      this.device = audio?.stream?.(this.mix, () => this.refill()) ?? null;
    } catch {
      this.device = null;
    }
  }

  /** The device let go of, the position kept. */
  private drop(): void {
    if (this.device && !this.device.waiting && this.fed !== null && this.live) {
      this.position = this.heard();
    }

    this.device?.stop();
    this.device = null;
  }

  /**
   * What the position goes by. A device is waited for as it opens; one the
   * browser holds until a click is not, nor one that stops under the sound:
   * either is fed from where the sound is once it runs.
   */
  private led(): "device" | "clock" | "opening" {
    const { device } = this;
    if (!device) {
      return "clock";
    }

    if (device.waiting) {
      if (this.fed !== null) {
        device.stop();
        this.open();
      }

      return !this.live || this.ran || this.h.audio?.blocked ? "clock" : "opening";
    }

    this.ran = true;
    return this.live ? "device" : "clock";
  }

  /** The position by the device, never back: it is not asked before it was fed. */
  private heard(): number {
    const played = this.base + (this.device?.positionMs ?? 0);
    return Math.max(this.position, Math.min(played, this.end));
  }

  /** The device asks for more, also while no frame plays, as in a page that is hidden. */
  private refill(): void {
    if (this.device && !this.device.waiting) {
      this.feed();
    }
  }

  /** The device given what comes next, up to LEAD ahead of what is heard. */
  private feed(): void {
    const { device, pieces } = this;
    if (!device || device.waiting) {
      return;
    }

    if (this.fed === null) {
      this.base = this.position - (device.positionMs ?? 0);
      this.fed = this.position;
    }

    const played = this.live ? this.heard() : this.position;
    const until = Math.min(this.end, played + LEAD);
    if (until - this.fed < STEP && until < this.end) {
      return;
    }

    try {
      for (const piece of pieces) {
        if (piece.start + piece.length > this.fed && piece.start < until) {
          this.give(device, piece);
        }
      }

      this.flush(device);
      if (this.complete && this.fed >= this.end) {
        device.finish();
      }
    } catch {
      // The device failed it: it goes on by the clock, unheard.
      this.drop();
    }
  }

  /** `piece` decoded, from where the device is in it: held until flush(), with others like it. */
  private give(device: StreamingSound, piece: Piece): void {
    const kind = `${piece.codec} ${piece.rate} ${piece.channels}`;
    if (!this.line || this.line.kind !== kind) {
      this.flush(device);
      this.line = { kind, decode: decoderOf(piece), convert: toDevice(piece.rate) };
    }

    const into = Math.max(0, (this.fed as number) - piece.start);
    const from = Math.round((into * piece.rate) / 1000);
    this.held.push(this.line.decode(piece).map((channel) => channel.subarray(from)));
    this.fed = piece.start + piece.length;
  }

  /** The device given what is held, as one run: not a buffer a piece. */
  private flush(device: StreamingSound): void {
    const { held, line } = this;
    if (held.length > 0 && line) {
      const samples = held.reduce((sum, [left]) => sum + left.length, 0);
      const run = [new Float32Array(samples), new Float32Array(samples)];
      let at = 0;
      for (const pcm of held) {
        run.forEach((channel, i) => {
          channel.set(pcm[i], at);
        });
        at += pcm[0].length;
      }

      held.length = 0;
      device.append(line.convert(run));
    }
  }
}

/** How a run of pieces of one kind is decoded, one after another, and brought to the device's rate. */
interface Line {
  kind: string;
  decode(piece: Piece): Float32Array[];
  convert(pcm: Float32Array[]): Float32Array[];
}

/** Decodes pieces like `piece`, one after another, to the samples of two channels. */
function decoderOf({ codec }: Piece): (piece: Piece) => Float32Array[] {
  switch (codec) {
    case "mp3": {
      const decoder = mp3Available() ? new Mp3Decoder() : null;
      return ({ data, samples, channels, rate }) => {
        // One that does not decode, or to something else than its header says, is silence as long.
        const count = decoder?.read(data) ?? 0;
        const same = decoder?.channels === channels && decoder.rate === rate;
        return stereo(samples, channels, (i) =>
          decoder && same && i < count * channels ? decoder.pcm[i] : 0,
        );
      };
    }
    case "nellymoser": {
      const decoder = new NellymoserDecoder();
      return ({ data, samples }) => {
        const pcm = decoder.decode(data);
        return stereo(samples, 1, (i) => pcm[i] ?? 0);
      };
    }
    default:
      return ({ data, samples, channels, size }) => {
        const view = new DataView(data.buffer, data.byteOffset, data.length);
        return stereo(
          samples,
          channels,
          size === 8
            ? (i) => (view.getUint8(i) - 128) / 128
            : (i) => view.getInt16(i * 2, true) / 32768,
        );
      };
  }
}

/** `samples` of two channels, `at` giving the interleaved ones of `channels`. */
function stereo(samples: number, channels: number, at: (i: number) => number): Float32Array[] {
  const left = new Float32Array(samples);
  const right = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    left[i] = at(i * channels);
    right[i] = at((i + 1) * channels - 1);
  }

  return [left, right];
}
