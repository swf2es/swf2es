// WebCodecs' classes as a test wants them: decoders that answer later, hold
// pictures back as those of H.264 do, and fail where they are told to. A
// packet's last byte is its number, and a setup's its picture's size.
import type { MediaCodecs } from "../../../../../packages/player/dist/media/codecs.js";
import { flv, flvTag } from "../../../../flv-writer.ts";
import {
  amf0,
  avc1,
  box,
  fullBox,
  mp4,
  mp4a,
  textSample,
  tx3g,
  u32,
  uuidBox,
  XMP,
} from "../../../../mp4-writer.ts";
import { scriptTag, videoTag } from "../../../../stream-media.ts";

/**
 * Setup data of pictures of `width` by `height`, shown `shown` wide, each of
 * these below 256 but the last; a unit's length is one byte.
 */
export const setupOf = (width = 16, height = 16, shown = width): number[] => [
  1,
  0x42,
  0xc0,
  0x1e,
  0xfc,
  width,
  height,
  shown & 255,
  shown >> 8,
];

/**
 * A video tag of H.264: `kind` 0 for setup data, 1 for a frame shown `delay`
 * ms after its time, whose unit `length` is the length of, right or wrong.
 */
export const h264Tag = (
  time: number,
  data: readonly number[],
  {
    key = true,
    delay = 0,
    kind = 1,
    length,
  }: { key?: boolean; delay?: number; kind?: number; length?: readonly number[] } = {},
) => {
  const before = length ?? (kind === 1 ? [data.length] : []);
  const bytes = Uint8Array.of(kind, 0, delay >> 8, delay & 255, ...before, ...data);
  return { time, tag: videoTag(time, bytes, { key, codec: 7 }) };
};

/** A sound tag of AAC: `kind` 0 for setup data. */
export const aacTag = (time: number, data: readonly number[], kind = 1) => ({
  time,
  tag: flvTag(8, [0xaf, kind, ...data], { time }),
});

/** Eight pictures of H.264, 32 wide, in 0.8 s, and as much AAC, for LateCodecs. */
export const CODED = flv(
  [
    h264Tag(0, setupOf(32, 16), { kind: 0 }),
    aacTag(0, [0x12, 0x08], 0),
    ...Array.from({ length: 8 }, (_, n) => h264Tag(n * 100, [n], { key: n === 0 })),
    ...Array.from({ length: 34 }, (_, n) => aacTag(Math.round((n * 1024) / 44.1), [100 + n])),
  ]
    .sort((a, b) => a.time - b.time)
    .map(({ tag }) => tag),
);

const text = (value: string): number[] => [...new TextEncoder().encode(value)];
const item = (name: string, kind: number, data: readonly number[]): Uint8Array =>
  box(name, box("data", u32(kind, 0), data));

/** The same as an MP4, with a title, a cover, XMP, a text and a script tag at 0.4 s. */
export const CODED_MP4 = mp4(
  [
    {
      scale: 1000,
      entries: [avc1(setupOf(32, 16), 32, 16)],
      samples: Array.from({ length: 8 }, (_, n) => ({
        ...{ data: Uint8Array.of(1, n), length: 100, key: n % 4 === 0 },
      })),
    },
    {
      scale: 44100,
      entries: [mp4a([0x12, 0x08])],
      samples: Array.from({ length: 34 }, (_, n) => ({
        ...{ data: Uint8Array.of(100 + n), length: 1024 },
      })),
    },
    { scale: 1000, entries: [tx3g()], samples: [{ data: textSample("A text"), length: 800 }] },
    {
      scale: 1000,
      entries: [amf0()],
      samples: [
        { data: new Uint8Array(0), length: 400 },
        { data: scriptTag(0, "onFoo", 1, "two").subarray(11), length: 400 },
      ],
    },
  ],
  {
    before: [uuidBox(XMP, text("<x/>"))],
    more: [
      box(
        "udta",
        fullBox(
          ...(["meta", 0, 0] as const),
          fullBox("hdlr", 0, 0, u32(0, 0, 0, 0, 0)),
          box("ilst", item("\xa9nam", 1, text("A title")), item("covr", 14, [1, 2, 3])),
        ),
      ),
    ],
  },
);

interface Options {
  /** How many frames a decoder keeps until it gives the first of them. */
  held?: number;
  /** How many turns of the event loop each answer takes. */
  turns?: number;
  /** The number of the frame, or the packet, at which a decoder fails, once for each time it is named. */
  fails?: number[];
  /** The numbers of those at which every decoder fails. */
  damaged?: number[];
  /**
   * Whether each configuration is refused, "at once" by a throw, or with a
   * width that of pictures so wide; with "hardware", but for one that is
   * asked to do without, and with "software" that one alone.
   */
  refuses?: Refuses;
  /** The numbers of the frames that decoders take and give nothing for. */
  skips?: number[];
  /** Whether the frames' pixels cannot be read. */
  unreadable?: boolean;
}

type Refuses = boolean | "hardware" | "software" | "at once" | { width: number };
type Chunk = { type: string; timestamp: number; data: Uint8Array };

const numberIn = ({ data }: Chunk): number => data[data.length - 1];

export class LateCodecs {
  /** Every configuration, by its codec's name, with what else it asked for. */
  readonly configured: string[] = [];
  /** The numbers of the frames decoded, in the order they were. */
  readonly decoded: number[] = [];
  /** How many decoders are open, and how many of their frames. */
  open = 0;
  frames = 0;
  /** The most frames that were open at once. */
  most = 0;
  /** Whether decoders stand still. */
  stuck = false;
  /** How many samples each answer of an audio decoder has, at what rate, and of how many channels: each half as loud, a third, and so on. */
  grain = 1024;
  rate = 44_100;
  channels = 1;
  /** The decoders that are open, each with what ends it. */
  private readonly enders = new Map<object, (error: Error) => void>();
  held: number;
  fails: number[];
  refuses: Refuses;
  readonly codecs: MediaCodecs;

  constructor({
    held = 0,
    turns = 1,
    fails = [],
    damaged = [],
    refuses = false,
    skips = [],
    unreadable = false,
  }: Options = {}) {
    this.held = held;
    this.fails = fails;
    this.refuses = refuses;
    const kit = this;

    /** What both decoders do: each control message in its turn, later. */
    abstract class Decoder<Output> {
      state: "unconfigured" | "configured" | "closed" = "unconfigured";
      decodeQueueSize = 0;
      ondequeue: (() => void) | null = null;
      protected description = new Uint8Array(0);
      private keyed = false;
      private tasks: (() => void)[] = [];
      private flushes: ((error: Error) => void)[] = [];
      private busy = false;
      private readonly init: { output(output: Output): void; error(error: Error): void };

      constructor(init: { output(output: Output): void; error(error: Error): void }) {
        this.init = init;
        kit.open++;
        kit.enders.set(this, (error) => this.fail(error));
      }

      configure(config: {
        codec: string;
        description: Uint8Array<ArrayBuffer>;
        hardwareAcceleration?: string;
        optimizeForLatency?: boolean;
      }) {
        if (this.state === "closed") {
          throw new Error("configured though closed");
        }

        const { codec, description, hardwareAcceleration: how, optimizeForLatency } = config;
        const { refuses } = kit;
        kit.configured.push([codec, how, optimizeForLatency && "exact"].filter(Boolean).join(" "));
        if (refuses === "at once") {
          throw new Error("refused at once");
        }

        this.state = "configured";
        this.keyed = false;
        const refused =
          typeof refuses === "object"
            ? refuses.width === description[5]
            : refuses === true || refuses === (how ? "software" : "hardware");
        this.later(() => {
          this.description = description;
          if (refused) {
            this.fail(new Error("refused"));
          }
        });
      }

      decode(chunk: Chunk) {
        if (this.state !== "configured") {
          throw new Error("not configured");
        }

        if (!this.keyed && (chunk.type !== "key" || numberIn(chunk) === 255)) {
          throw new Error("no key frame");
        }

        this.keyed = true;
        this.decodeQueueSize++;
        this.later(() => {
          this.decodeQueueSize--;
          this.dequeued();
        });
        this.later(() => {
          const number = numberIn(chunk);
          const at = kit.fails.indexOf(number);
          if (at >= 0 || damaged.includes(number)) {
            kit.fails.splice(at, at < 0 ? 0 : 1);
            this.fail(new Error(`failed at ${number}`));
            return;
          }

          kit.decoded.push(number);
          this.take(chunk);
        });
      }

      /** The event comes later, after the end of the decoder too, as in Chrome. */
      private dequeued() {
        setImmediate(() => this.ondequeue?.());
      }

      flush() {
        if (this.state !== "configured") {
          return Promise.reject(new DOMException("not configured", "InvalidStateError"));
        }

        this.keyed = false;
        return new Promise<void>((ok, no) => {
          this.flushes.push(no);
          this.later(() => {
            this.drain();
            ok();
          });
        });
      }

      reset() {
        this.end("reset");
        this.state = "unconfigured";
      }

      close() {
        if (this.state !== "closed") {
          this.end("closed");
          this.state = "closed";
          kit.open--;
          kit.enders.delete(this);
        }
      }

      protected give(output: Output) {
        this.init.output(output);
      }

      protected abstract take(chunk: Chunk): void;
      protected abstract drain(): void;

      private fail(error: Error) {
        this.close();
        this.init.error(error);
      }

      private end(why: string) {
        this.tasks = [];
        if (this.decodeQueueSize > 0) {
          this.decodeQueueSize = 0;
          this.dequeued();
        }

        for (const no of this.flushes.splice(0)) {
          no(new Error(why));
        }
      }

      private later(task: () => void) {
        this.tasks.push(task);
        if (!this.busy) {
          this.busy = true;
          this.wait(turns);
        }
      }

      private wait(more: number) {
        setImmediate(() => (more > 1 ? this.wait(more - 1) : this.run()));
      }

      private run() {
        const task = kit.stuck ? undefined : this.tasks.shift();
        task?.();
        this.busy = this.tasks.length > 0;
        if (this.busy) {
          this.wait(turns);
        }
      }
    }

    class Video extends Decoder<Frame> {
      private readonly kept: Frame[] = [];

      protected take(chunk: Chunk) {
        const [, , , , , width, height, low, high] = this.description;
        const number = numberIn(chunk);
        if (!skips.includes(number)) {
          this.kept.push(new Frame(chunk.timestamp, number, width, height, low + high * 256));
        }

        this.kept.sort((a, b) => a.timestamp - b.timestamp);
        while (this.kept.length > kit.held) {
          this.give((this.kept.shift() as Frame).opened());
        }
      }

      protected drain() {
        for (const frame of this.kept.splice(0)) {
          this.give(frame.opened());
        }
      }

      override reset() {
        super.reset();
        this.kept.length = 0;
      }
    }

    class Frame {
      readonly codedWidth: number;
      readonly codedHeight: number;
      readonly visibleRect: { x: number; y: number; width: number; height: number };
      readonly timestamp: number;
      readonly number: number;
      readonly displayWidth: number;
      readonly displayHeight: number;
      isClosed = true;

      constructor(timestamp: number, number: number, width: number, height: number, shown: number) {
        this.timestamp = timestamp;
        this.number = number;
        this.codedWidth = width;
        this.codedHeight = height;
        this.visibleRect = { x: 0, y: 0, width, height };
        this.displayWidth = shown;
        this.displayHeight = height;
      }

      opened() {
        this.isClosed = false;
        kit.frames++;
        kit.most = Math.max(kit.most, kit.frames);
        return this;
      }

      /** Its pixels: all of one grey, which tells its number (numberOf). */
      async copyTo(to: Uint8Array, { format }: { format: string }) {
        if (this.isClosed || format !== "RGBA") {
          throw new Error("no pixels");
        }

        await new Promise((done) => setImmediate(done));
        if (unreadable) {
          throw new Error("unreadable");
        }

        fill(to, this.number);
      }

      close() {
        if (!this.isClosed) {
          this.isClosed = true;
          kit.frames--;
        }
      }
    }

    class Audio extends Decoder<object> {
      private samples: number[] = [];
      private start = Number.NaN;

      protected take({ timestamp, data }: Chunk) {
        if (this.samples.length === 0) {
          this.start = timestamp;
        }

        this.samples.push(...new Array(1024).fill(data[0] / 100));
        while (this.samples.length >= kit.grain) {
          this.answer(kit.grain);
        }
      }

      protected drain() {
        if (this.samples.length > 0) {
          this.answer(this.samples.length);
        }
      }

      override reset() {
        super.reset();
        this.samples = [];
      }

      private answer(count: number) {
        const samples = this.samples.splice(0, count);
        const { start } = this;
        this.start += (count * 1e6) / kit.rate;
        kit.frames++;
        this.give({
          timestamp: Math.round(start),
          sampleRate: kit.rate,
          numberOfFrames: count,
          numberOfChannels: kit.channels,
          copyTo: (to: Float32Array, { planeIndex }: { planeIndex: number }) =>
            to.set(samples.map((sample) => sample / (planeIndex + 1))),
          close: () => kit.frames--,
        });
      }
    }

    class EncodedChunk {
      constructor(chunk: Chunk) {
        Object.assign(this, { ...chunk, data: chunk.data.slice() });
      }
    }

    this.codecs = {
      VideoDecoder: Video,
      EncodedVideoChunk: EncodedChunk,
      AudioDecoder: Audio,
      EncodedAudioChunk: EncodedChunk,
    } as unknown as MediaCodecs;
  }

  /** The browser takes back the decoders it gave, as it does with those that do nothing for long. */
  takeBack(): void {
    for (const end of [...this.enders.values()]) {
      end(new DOMException("taken back", "QuotaExceededError"));
    }
  }
}

/** `to` all of the grey that numberOf() reads `number` from. */
export function fill(to: Uint8Array | Uint8ClampedArray, number: number): void {
  for (let i = 0; i < to.length; i++) {
    to[i] = i % 4 === 3 ? 255 : Math.round((number * 2 * 255) / 219);
  }
}
