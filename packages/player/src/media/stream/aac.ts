// A stream's sound in AAC, which the browser decodes, or what a host gives
// in its place (media/codecs.ts). It answers later, so its packets are
// decoded ahead of the time their samples are to be played.
import { type MediaCodecs, sameSetup } from "../codecs.js";

/** How many packets wait for the decoder: enough that it never waits to be asked again. */
const QUEUED = 16;

/** How many decoders fail one after another until there is no other: with setup data that never gave a sample, and with other. */
const MOST_REFUSALS = 3;
const MOST_FAILURES = 50;

/** AudioSpecificConfig's rates by their index: AAC has none above the first nor below the last. */
const RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

/** Its channels by their layout's number, 0 for one it does not have. Layout 0 is told further on: two, mostly. */
const CHANNELS = [2, 1, 2, 3, 4, 5, 6, 8, 0, 0, 0, 7, 8, 24, 8, 0];

/** Its object types that say the sound is coded at half its rate (SBR), and one channel as two (PS). */
const SBR = 5;
const PS = 29;

/** What AAC's setup data says of its packets. */
export interface AacFormat {
  /** The setup data, which the decoder is given. */
  readonly description: Uint8Array;
  readonly codec: string;
  readonly rate: number;
  readonly channels: number;
  /** The samples a packet has of each channel. */
  readonly samples: number;
}

/** Part of a stream's sound: a packet, which its decoder answers with samples. */
export interface AacPiece {
  readonly data: Uint8Array;
  readonly format: AacFormat;
  /** Where it is in the sound, and how long it lasts, in ms. */
  readonly start: number;
  readonly length: number;
  /** Its samples, two channels at `rate`, null for silence, once they are `decoded`. */
  pcm: { channels: Float32Array[]; rate: number } | null;
  decoded: boolean;
}

/** Whether `codecs` has what decodes AAC. */
export const decodesAac = (codecs: MediaCodecs | null): codecs is Required<MediaCodecs> =>
  !!codecs?.AudioDecoder && !!codecs.EncodedAudioChunk;

/** What `description`, an AudioSpecificConfig, says; null where it says nothing of use, or what no AAC is. */
export function aacFormat(description: Uint8Array): AacFormat | null {
  let at = 0;
  const bits = (count: number): number => {
    let value = 0;
    for (const end = at + count; at < end; at++) {
      value = value * 2 + ((description[at >> 3] >> (7 - (at & 7))) & 1);
    }

    return value;
  };
  const objectType = () => {
    const type = bits(5);
    return type === 31 ? 32 + bits(6) : type;
  };
  const sampleRate = () => {
    const index = bits(4);
    return index === 15 ? bits(24) : (RATES[index] ?? 0);
  };

  const said = objectType();
  let rate = sampleRate();
  const channels = CHANNELS[bits(4)];
  let type = said;
  if (said === SBR || said === PS) {
    rate = sampleRate();
    type = objectType();
  }

  const short = bits(1) === 1;
  const real = rate <= RATES[0] && rate >= RATES[RATES.length - 1] && channels > 0;
  if (at > description.length * 8 || type === 0 || !real) {
    return null;
  }

  return {
    description,
    // AAC Main and LTP are asked for as LC: the decoders take them, but know no name for them.
    codec: `mp4a.40.${said === SBR || said === PS ? said : 2}`,
    rate,
    channels: said === PS ? 2 : channels,
    samples: (short ? 960 : 1024) * (said === type ? 1 : 2),
  };
}

export class AacDecoder {
  private decoder: AudioDecoder | null = null;
  /** The pieces to come that have not been decoded, the first `sent` of which the decoder has. */
  private readonly pieces: AacPiece[] = [];
  private sent = 0;
  private configured: AacFormat | null = null;
  /** Whether it was told that the pieces it has are the last. */
  private flushed = false;
  private complete = false;
  private failures = 0;
  /** What the last piece that a decoder gave samples for was coded as. */
  private works: AacFormat | null = null;
  /** Whether it is given up: no piece is taken any more, and those it has are silence. */
  failed = false;
  private until = Number.NEGATIVE_INFINITY;

  /** `warn` hears why there is only silence. */
  constructor(
    private readonly codecs: Required<MediaCodecs>,
    private readonly warn: (reason: string) => void,
  ) {}

  /** `piece` is the next one; it is decoded once it is due (decodeUpTo). */
  append(piece: AacPiece): void {
    this.pieces.push(piece);
    this.flushed = false;
  }

  /** No more pieces come. */
  finish(): void {
    this.complete = true;
  }

  /** The pieces that start before `until` are needed now or soon. */
  decodeUpTo(until: number): void {
    this.until = until;
    this.pump();
  }

  /** The pieces that end by `from` are not needed any more. */
  skip(from: number): void {
    const { pieces } = this;
    let past = this.sent;
    while (past < pieces.length && pieces[past].start + pieces[past].length <= from) {
      past++;
    }

    if (past > this.sent) {
      pieces.splice(this.sent, past - this.sent);
    }
  }

  close(): void {
    this.pieces.length = 0;
    this.sent = 0;
    this.release();
  }

  private pump(): void {
    const { pieces } = this;
    while (!this.failed && (this.decoder?.decodeQueueSize ?? 0) < QUEUED) {
      const piece = pieces[this.sent];
      if (!piece) {
        if (this.complete && this.sent > 0 && !this.flushed) {
          this.flush();
        }

        return;
      }

      if (piece.start >= this.until) {
        return;
      }

      this.send(piece);
    }
  }

  private send(piece: AacPiece): void {
    this.sent++;
    try {
      // A file may send the same setup data again and again: set up anew, the decoder would lose part of a packet.
      if (!this.decoder || !sameFormat(piece.format, this.configured)) {
        this.configure(piece.format);
      }

      const { EncodedAudioChunk } = this.codecs;
      (this.decoder as AudioDecoder).decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: Math.round(piece.start * 1000),
          data: piece.data as Uint8Array<ArrayBuffer>,
        }),
      );
    } catch (error) {
      this.fail(error);
    }
  }

  private configure(format: AacFormat): void {
    const { codec, rate, channels, description } = format;
    if (this.decoder) {
      void this.decoder.flush().catch(() => {});
    } else {
      const made: AudioDecoder = new this.codecs.AudioDecoder({
        output: (data) => {
          const { decoder } = this;
          if (decoder === made) {
            this.output(data);
          }

          data.close();
          if (decoder === made) {
            this.pump();
          }
        },
        error: (error) => {
          if (this.decoder === made) {
            this.fail(error);
          }
        },
      });
      made.ondequeue = () => {
        if (this.decoder === made) {
          this.pump();
        }
      };
      this.decoder = made;
    }

    this.configured = format;
    (this.decoder as AudioDecoder).configure({
      codec,
      sampleRate: rate,
      numberOfChannels: channels,
      description: description as Uint8Array<ArrayBuffer>,
    });
  }

  private flush(): void {
    const { decoder } = this;
    this.flushed = true;
    void decoder?.flush().then(
      () => {
        if (this.decoder === decoder && this.flushed) {
          this.done(this.sent);
        }
      },
      () => {},
    );
  }

  /** `data` is of the pieces it lies over: most decoders give each its own, but none has to. */
  private output(data: AudioData): void {
    const { pieces } = this;
    const { sampleRate: rate, numberOfFrames: frames } = data;
    const from = data.timestamp / 1000;
    const channels = stereo(data);
    this.failures = 0;
    let whole = 0;
    for (let i = 0; i < this.sent; i++) {
      const piece = pieces[i];
      const at = Math.round(((piece.start - from) * rate) / 1000);
      const count = Math.round((piece.length * rate) / 1000);
      if (at >= frames) {
        break;
      }

      if (at + count > 0) {
        this.works = piece.format;
        if (piece.pcm?.rate !== rate) {
          piece.pcm = { channels: [new Float32Array(count), new Float32Array(count)], rate };
        }

        piece.pcm.channels.forEach((to, c) => {
          to.set(channels[c].subarray(Math.max(0, at), at + count), Math.max(0, -at));
        });
      }

      if (at + count <= frames) {
        whole = i + 1;
      }
    }

    this.done(whole);
  }

  /** The first `count` pieces are decoded, or as much of them as there is. */
  private done(count: number): void {
    for (const piece of this.pieces.splice(0, count)) {
      piece.decoded = true;
    }

    this.sent = Math.max(0, this.sent - count);
  }

  /** The decoder ended at a packet, the first it gave nothing for: another goes on after it. */
  private fail(error: unknown): void {
    this.release();
    const worked = sameFormat(this.pieces[0]?.format, this.works);
    if (++this.failures >= (worked ? MOST_FAILURES : MOST_REFUSALS)) {
      this.failed = true;
      this.done(this.pieces.length);
      this.warn(error instanceof Error ? error.message : String(error));
      return;
    }

    this.done(Math.min(this.sent, 1));
    this.sent = 0;
    this.pump();
  }

  private release(): void {
    const { decoder } = this;
    this.decoder = null;
    this.configured = null;
    this.flushed = false;
    if (decoder && decoder.state !== "closed") {
      decoder.close();
    }
  }
}

const sameFormat = (a: AacFormat | undefined, b: AacFormat | null): boolean =>
  sameSetup(a?.description ?? null, b?.description ?? null);

/** The samples of `data` as two channels: of more, the front ones, with the middle one shared between them. */
function stereo(data: AudioData): Float32Array[] {
  const channel = (planeIndex: number) => {
    const samples = new Float32Array(data.numberOfFrames);
    data.copyTo(samples, { planeIndex, format: "f32-planar" });
    return samples;
  };
  const left = channel(0);
  if (data.numberOfChannels === 1) {
    return [left, left];
  }

  const right = channel(1);
  if (data.numberOfChannels > 2) {
    const middle = channel(2);
    for (let i = 0; i < middle.length; i++) {
      const both = middle[i] * Math.SQRT1_2;
      left[i] += both;
      right[i] += both;
    }
  }

  return [left, right];
}
