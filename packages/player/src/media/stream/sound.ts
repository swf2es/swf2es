// A stream's sound. The packets are played end to end, whatever their times
// say, as Flash plays them: where a file has a hole in its sound, or the
// sound starts late, the stream's time jumps to the sound's. So the stream's
// clock is this: how much of the sound was heard, and the time of the packet
// that is heard then. The device says how much that is where it plays; where
// there is none, or the browser holds it until a click, it is what the
// player's clock says, and the device joins in where the sound is by then.
import type { SoundPacket } from "@swf2es/format";
import { NellymoserDecoder } from "@swf2es/native/audio";
import { Mp3Decoder, mp3Available } from "@swf2es/native/mp3";
import { LEAD, STEP, toDevice } from "../arriving-sound.js";
import type { SoundMix, StreamingSound } from "../audio.js";
import type { MediaCodecs } from "../codecs.js";
import { EXTRACT_RATE } from "../extract.js";
import { ArrivingMp3 } from "../mp3.js";
import {
  type Arriving,
  type SoundHost,
  startArrivingSound,
  stopTimelineSound,
  type TimelineSound,
} from "../sounds.js";
import { AacDecoder, type AacFormat, type AacPiece, aacFormat, decodesAac } from "./aac.js";
import { decodeAdpcmPart, type Part, partsOf } from "./parts.js";

/** The codecs played: AAC, which the browser decodes, is silent as long where it does not. */
const CODECS: ReadonlySet<string> = new Set(["pcm", "adpcm", "mp3", "nellymoser", "aac"]);

/** How far ahead of what is heard AAC is decoded, in ms: a little more than the device is fed. */
const AAC_LEAD = LEAD + 500;

/** The longest a packet of AAC lasts, in ms: 1,024 samples at the lowest of its rates. */
const LONGEST_AAC = 140;

/** How long a wait for the next picture is that is jumped over, in ms, as in a stream without sound. */
const LONGEST_SILENCE = 10_000;

/** How near the end the device's position is it, in ms: its samples and the packets' are counted apart. */
const EDGE = 1;

/** The most pieces the device is given at a time: LEAD has a hundred or so, but for a file of packets of a sample each. */
const MOST = 1000;

export const playsSound = (codec: SoundPacket["codec"]): boolean => CODECS.has(codec);

/** A piece of the sound, decoded at once: a frame of MP3 or AAC, or part of another codec's packet. */
interface Piece extends Part, Partial<Pick<AacPiece, "format" | "pcm" | "decoded">> {
  codec: SoundPacket["codec"];
  /** The stream's time it is of, in ms. */
  time: number;
  /** Where it starts in the sound played end to end, and how long it lasts, in ms. */
  start: number;
  length: number;
  rate: number;
  channels: 1 | 2;
  /** 8 or 16 bits, of PCM. */
  size: 8 | 16;
  /**
   * Whether it is silence: where nothing here decodes AAC until the next
   * one's time, as what its setup data says of its rate may be what no
   * decoder takes, and where a part has no sound.
   */
  unheard?: boolean;
}

/** What is played where a part has no sound; how long it is, is told apart. */
const SILENCE = {
  codec: "pcm",
  rate: EXTRACT_RATE,
  channels: 1,
  samples: 0,
  size: 16,
  data: new Uint8Array(0),
  bit: 0,
  code: 0,
  unheard: true,
} as const;

const isSilence = ({ data }: Piece): boolean => data === SILENCE.data;

export class StreamSound implements Arriving {
  /** Whether the mixer stopped it for good, as SoundMixer.stopAll does: Flash's stream then reads no further either. */
  silenced = false;

  /** What is not yet played, the piece that plays first. */
  private readonly pieces: Piece[] = [];
  /** How much of the sound was played, and how much there is so far, in ms. */
  private position = 0;
  private end = 0;
  /** Whether no more of it comes, and whether that is for good: a script that gives a stream's bytes may go on after its end. */
  private complete = false;
  private closed = false;

  /** AAC's decoder, null for none, and what the setup data its packets came with last says. */
  private readonly aac: AacDecoder | null;
  private setup: { data: Uint8Array; format: AacFormat | null } | null = null;

  /** An MP3's bytes on their way to be frames, and the packets whose first frame is still to come. */
  private mp3: ArrivingMp3 | null = null;
  private arrived = 0;
  private readonly tags: { at: number; time: number }[] = [];
  /** Where the last piece ends, by its time. */
  private last = 0;
  /** The time at which a part began that has no sound yet; null in one that has. */
  private silentFrom: number | null = null;

  /** Its place in the mixer while it plays. */
  private channel: TimelineSound | null = null;
  private device: StreamingSound | null = null;
  /** The position as the device was first fed, and up to which it was; null before that. */
  private base = 0;
  private fed: number | null = null;
  /** Whether the device ran for it once: it is not waited for again. */
  private ran = false;
  /**
   * What decodes each codec for it, and brings each rate to its own: kept
   * while it plays, as a file may change either with every packet.
   */
  private readonly decoders = new Map<Piece["codec"], Decode>();
  private readonly converters = new Map<number, ReturnType<typeof toDevice>>();
  private mix: SoundMix = {
    volume: 1,
    leftToLeft: 1,
    leftToRight: 0,
    rightToLeft: 0,
    rightToRight: 1,
  };

  /**
   * `live`: whether the device's clock leads. A player stepped by hand goes
   * by its own. AAC is decoded with `codecs`, and `warn` hears why it is not.
   */
  constructor(
    private readonly h: SoundHost,
    private readonly live: boolean,
    private readonly own: () => SoundMix,
    codecs: MediaCodecs | null,
    private readonly warn: (reason: string) => void,
  ) {
    const failed = (reason: string) => {
      this.silence();
      warn(reason);
    };
    this.aac = decodesAac(codecs) ? new AacDecoder(codecs, failed) : null;
  }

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

  /** `packet`, the next one read; `setup`: what AAC's decoder has to know for it, null where that has not come. */
  append(packet: SoundPacket, setup: Uint8Array | null): void {
    if (this.complete) {
      this.reopen();
    }

    if (packet.codec === "aac") {
      this.takeAac(packet, setup);
      return;
    }

    if (packet.codec === "mp3") {
      this.mp3 ??= new ArrivingMp3();
      this.tags.push({ at: this.arrived, time: packet.time });
      this.arrived += packet.data.length;
      this.mp3.append(packet.data);
      this.takeFrames();
      return;
    }

    const { format } = packet;
    if (!format || !playsSound(packet.codec)) {
      return;
    }

    const { sampleSize: size, sampleRate: rate, channels } = format;
    let { time } = packet;
    for (const part of partsOf(packet)) {
      this.add({ ...part, codec: packet.codec, time, rate, channels, size });
      time = this.last;
    }
  }

  /** Nothing of it is played any more. */
  close(): void {
    this.pause();
    this.rest();
  }

  /** Whether it has a decoder open. */
  get decoding(): boolean {
    return !!this.aac?.open;
  }

  /** Nothing is decoded any more: the decoder is let go of. What is left still counts as buffered. */
  rest(): void {
    this.aac?.close();
  }

  /** No more of it comes, `forGood` or as far as is known. */
  finish(forGood: boolean): void {
    if (this.complete) {
      return;
    }

    this.aac?.finish();
    this.endFrames();
    this.complete = true;
    this.closed = forGood;
  }

  /**
   * What comes next is another part of its own, from `time` on: an MP3's last
   * frame is whole with no other after it, and up to the part's first sound
   * it is silent. A hole within a part is jumped over, but that is not, be
   * the part without any sound.
   */
  part(time: number): void {
    this.endFrames();
    this.silentFrom = time;
  }

  private endFrames(): void {
    if (this.mp3) {
      this.mp3.finish();
      this.takeFrames();
      this.mp3 = null;
      this.arrived = 0;
      this.tags.length = 0;
    }
  }

  /** A picture of `time` was read: of a part without sound so far it is silent up to there. */
  cover(time: number): void {
    if (this.silentFrom === null) {
      return;
    }

    if (this.complete) {
      this.reopen();
    }

    const from = Math.max(this.last, this.silentFrom);
    const length = time - from;
    const before = this.pieces.at(-1);
    if (length >= LONGEST_SILENCE) {
      this.silentFrom = time;
    } else if (length > 0 && before && isSilence(before) && from === this.last) {
      // One piece, however many pictures it is for.
      before.length += length;
      this.end += length;
      this.last = time;
    } else if (length > 0) {
      this.push({ ...SILENCE, time: from }, length);
    }
  }

  /** Sound of `time` comes after all, as where the pictures are ahead in the file: what is not played of the silence goes. */
  private uncover(time: number): void {
    const { pieces } = this;
    for (let piece = pieces.at(-1); piece && isSilence(piece); piece = pieces.at(-1)) {
      const kept = Math.max(time - piece.time, (this.fed ?? this.position) - piece.start);
      if (kept >= piece.length) {
        return;
      }

      piece.length = Math.max(0, kept);
      this.end = piece.start + piece.length;
      this.last = piece.time + piece.length;
      if (kept > 0) {
        return;
      }

      pieces.pop();
    }
  }

  /**
   * How many pieces the device may have: not the silence after the last
   * sound, in place of which more sound may come. The player's clock leads
   * through that.
   */
  private get sure(): number {
    const { pieces } = this;
    let count = pieces.length;
    while (count > 0 && isSilence(pieces[count - 1])) {
      count--;
    }

    return count;
  }

  /** More of it comes after finish(), as of what a script gives. */
  private reopen(): void {
    const { over } = this;
    this.complete = false;
    if (over && this.channel !== null) {
      // The mixer may be done with it.
      this.pause();
      this.play();
    }
  }

  /** The stream is at its end: the device plays out what it was given. */
  leaveOff(): void {
    this.complete = true;
    this.position = this.end;
    this.pieces.length = 0;
    this.aac?.close();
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

    const moved = this.position + passed;
    if (led === "clock") {
      // Before it moves on: a device that starts now has what comes next, all of it.
      this.feed();
      this.position = moved;
    }

    this.feed();
    if (led === "device") {
      this.position = this.heard();
    }

    if (this.quiet) {
      // The device goes on from wherever this is once there is sound again.
      this.position = Math.max(this.position, this.fed ?? 0, Math.min(moved, this.end));
      this.fed = null;
    }

    let heard = 0;
    while (heard < pieces.length && this.position >= pieces[heard].start + pieces[heard].length) {
      heard++;
    }

    const { time: of, start } = pieces[Math.min(heard, pieces.length - 1)];
    const time = of + this.position - start;
    pieces.splice(0, heard);
    if (this.end - this.position <= (led === "device" ? EDGE : 0)) {
      pieces.length = 0;
      this.position = this.end;
    }

    // Without a device nothing else takes them from the decoder.
    this.aac?.skip(this.position);
    return time;
  }

  /** Whether the device has played all it may have, and silence follows. */
  private get quiet(): boolean {
    const { pieces, fed, sure } = this;
    return (
      sure < pieces.length &&
      fed !== null &&
      fed >= pieces[sure].start &&
      this.position >= fed - EDGE
    );
  }

  private get over(): boolean {
    return this.complete && this.pieces.length === 0;
  }

  /** The frames whole so far, each at its packet's time where it is the first to start in one, else after the one before it. */
  private takeFrames(): void {
    const mp3 = this.mp3 as ArrivingMp3;
    const { tags } = this;
    let begun = 0;
    for (const { at, data } of mp3.take()) {
      let time = this.last;
      for (; begun < tags.length && tags[begun].at <= at; begun++) {
        time = tags[begun].time;
      }

      const { rate, channels, samplesPerFrame: samples } = mp3;
      this.add({ codec: "mp3", time, rate, channels, samples, size: 16, data, bit: 0, code: 0 });
    }

    tags.splice(0, begun);
  }

  /** One frame of AAC, whose setup data says how long it is; without that, or empty, it has no sound. */
  private takeAac({ time, data }: SoundPacket, setup: Uint8Array | null): void {
    if (setup && setup !== this.setup?.data) {
      const format = aacFormat(setup);
      this.setup = { data: setup, format };
      if (!format && setup.length > 0 && this.h.audio) {
        this.warn("the rate or the channels in its setup data are not supported");
      }
    }

    const { format } = this.setup ?? {};
    if (!format || data.length === 0) {
      return;
    }

    const { rate, samples } = format;
    const { aac } = this;
    const unheard = !aac || aac.failed;
    this.add({
      codec: "aac",
      time,
      rate,
      channels: 2,
      samples,
      size: 16,
      data,
      bit: 0,
      code: 0,
      format,
      pcm: null,
      decoded: unheard,
      unheard,
    });
    if (!unheard) {
      aac.append(this.pieces[this.pieces.length - 1] as AacPiece);
    }
  }

  /** Nothing decodes AAC any more: what of it the device was not given is unheard. */
  private silence(): void {
    const { pieces } = this;
    const from = this.fed ?? this.position;
    const first = pieces.findIndex(({ start }) => start >= from);
    if (first < 0) {
      return;
    }

    this.end = pieces[first].start;
    for (let i = first; i < pieces.length; i++) {
      const piece = pieces[i];
      piece.start = this.end;
      piece.unheard ||= piece.codec === "aac" && !piece.pcm;
      this.end += piece.length;
      this.lay(piece, pieces[i + 1]?.time);
    }
  }

  /** `piece` ends at `next`, the time of the one after it, where it is unheard, but for one before a hole. */
  private lay(piece: Piece, next = Number.NaN): void {
    const length = next - piece.time;
    if (piece.unheard && !isSilence(piece) && length > 0 && length <= LONGEST_AAC) {
      piece.length = length;
      this.end = piece.start + length;
    }
  }

  private add(piece: Omit<Piece, "start" | "length">): void {
    const length = (piece.samples * 1000) / piece.rate;
    if (length > 0) {
      if (this.silentFrom !== null) {
        this.uncover(piece.time);
        this.cover(piece.time);
        this.silentFrom = null;
      }

      this.push(piece, length);
    }
  }

  private push(piece: Omit<Piece, "start" | "length">, length: number): void {
    const before = this.pieces[this.pieces.length - 1];
    if (before) {
      this.lay(before, piece.time);
    }

    this.pieces.push({ ...piece, start: this.end, length });
    this.end += length;
    this.last = piece.time + length;
  }

  private open(): void {
    const { audio } = this.h;
    this.fed = null;
    this.decoders.clear();
    this.converters.clear();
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
    this.aac?.skip(played);
    this.aac?.decodeUpTo(played + AAC_LEAD);
    const until = Math.min(this.end, played + LEAD);
    if (until - this.fed < STEP && until < this.end) {
      return;
    }

    try {
      const held: Float32Array[][] = [];
      const { sure } = this;
      for (let i = 0; i < sure && pieces[i].start < until && held.length < MOST; i++) {
        const { decoded, unheard, start, length } = pieces[i];
        // The last one's length is not known yet: that can wait until it is reached.
        const open = unheard && i === pieces.length - 1 && !this.complete;
        if (decoded === false || (open && start > played + EDGE)) {
          // It plays on once that is there.
          break;
        }

        // Silence may be of any length.
        const to = isSilence(pieces[i]) ? Math.min(start + length, until) : start + length;
        if (to > this.fed) {
          held.push(this.decoded(pieces[i], this.fed, to));
          this.fed = to;
        }
      }

      if (held.length > 0) {
        device.append(joined(held));
      }

      if (this.closed && this.fed >= this.end) {
        device.finish();
      }
    } catch {
      // The device failed it: it goes on by the clock, unheard.
      this.drop();
    }
  }

  /** `piece` as the device plays it, from `fed` on, and up to `to` where it is silence. */
  private decoded(piece: Piece, fed: number, to: number): Float32Array[] {
    const { codec, start, pcm } = piece;
    if (piece.unheard) {
      const at = (ms: number) => Math.round((ms * EXTRACT_RATE) / 1000);
      const silence = new Float32Array(at(to) - at(Math.max(fed, start)));
      return [silence, silence];
    }

    const rate = pcm?.rate ?? piece.rate;
    let decode = this.decoders.get(codec);
    if (!decode) {
      decode = decoderOf(codec);
      this.decoders.set(codec, decode);
    }

    let convert = this.converters.get(rate);
    if (!convert) {
      convert = toDevice(rate);
      this.converters.set(rate, convert);
    }

    const from = Math.round((Math.max(0, fed - start) * rate) / 1000);
    return convert(decode(piece).map((channel) => channel.subarray(from)));
  }
}

/** Decodes the pieces of a codec, one after another, to the samples of two channels. */
type Decode = (piece: Piece) => Float32Array[];

/** `runs` of two channels as one: the device is not given a buffer a piece. */
function joined(runs: Float32Array[][]): Float32Array[] {
  const samples = runs.reduce((sum, [left]) => sum + left.length, 0);
  const all = [new Float32Array(samples), new Float32Array(samples)];
  let at = 0;
  for (const run of runs) {
    all.forEach((channel, i) => {
      channel.set(run[i], at);
    });
    at += run[0].length;
  }

  return all;
}

function decoderOf(codec: Piece["codec"]): Decode {
  switch (codec) {
    case "mp3": {
      let decoder: Mp3Decoder | null = null;
      return ({ data, samples, channels, rate }) => {
        decoder ??= mp3Available() ? new Mp3Decoder() : null;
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
    case "aac":
      return ({ pcm, samples }) => pcm?.channels ?? stereo(samples, 1, () => 0);
    case "adpcm":
      return (piece) => {
        const pcm = decodeAdpcmPart(piece, piece.channels);
        return stereo(piece.samples, piece.channels, (i) => pcm[i] / 32768);
      };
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
