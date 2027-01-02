// A stage for one stream: its host with a clock and a network of the test's own, and what it told.
import type { ClientValue } from "../../../../../packages/format/dist/index.js";
import type { FetchProgress, FetchResult } from "../../../../../packages/player/dist/hosts.js";
import type { AudioHost } from "../../../../../packages/player/dist/media/audio.js";
import type { MediaCodecs } from "../../../../../packages/player/dist/media/codecs.js";
import { loadDecoders } from "../../../../../packages/player/dist/media/embedded-video.js";
import { mixOf, type SoundHost } from "../../../../../packages/player/dist/media/sounds.js";
import type { NetStream } from "../../../../../packages/player/dist/media/stream/stream.js";
import { Streams } from "../../../../../packages/player/dist/media/stream/streams.js";
import { numberOf } from "../../../../stream-media.ts";

// Loaded once for all: a stream then waits for it no longer than settled(). What decodes MP3 is
// not: a test with MP3 and a device loads it itself, or steps, which waits for it.
await loadDecoders();

/** Lets what a promise's end asks for be done. */
export const settled = async (times = 3): Promise<void> => {
  for (let i = 0; i < times; i++) {
    await new Promise((done) => setImmediate(done));
  }
};

/** An answer the test gives as it likes. */
export interface Answer {
  readonly url: string;
  readonly signal: AbortSignal;
  /** Whether the stream wants no more of the body than its pieces. */
  readonly piecesOnly: boolean;
  /** Its head, then its body in pieces. */
  open(total: number, status?: number): void;
  data(bytes: Uint8Array): void;
  /** Its end, or with `bytes` all of it at once. */
  end(result?: Partial<FetchResult>): Promise<void>;
  fail(): Promise<void>;
}

/** Short names for the events every file has, as they come in runs of them. */
const SHORT: Readonly<Record<string, string>> = {
  "Play.Start": "start",
  "Buffer.Full": "full",
  "Buffer.Flush": "flush",
  "Buffer.Empty": "empty",
  "Play.Stop": "stop",
};

export class Stage {
  now = 0;
  /** What the stream told, the events' names shortened. */
  readonly told: string[] = [];
  /** The infos of its events, by the event's name. */
  readonly infos: Record<string, unknown>[] = [];
  /** What the client got of a file's own index. */
  readonly values: ClientValue[] = [];
  readonly warnings: string[] = [];
  readonly answers: Answer[] = [];
  /** What a player stepped by hand waits for before its next frame. */
  private readonly tracked = new Set<Promise<void>>();
  /** Whether the streams asked for the time, as they do where one of them is awake. */
  private asked = false;
  readonly streams: Streams;
  /** What scripts have of the stream. */
  readonly object = {};
  readonly stream: NetStream;
  /** Called with each event, in its handler. */
  on: (event: string) => void = () => {};
  volume = 1;
  /** Called as each piece of time goes by, before the look: a device then plays as long. */
  onTime: (ms: number) => void = () => {};
  readonly sounds: SoundHost;

  constructor({
    audio = null,
    codecs = null,
    live = false,
    swfVersion = 32,
  }: {
    audio?: AudioHost | null;
    codecs?: MediaCodecs | null;
    live?: boolean;
    swfVersion?: number;
  } = {}) {
    const clock = () => this.now;
    this.sounds = {
      audio,
      get now() {
        return clock();
      },
      frames: 0,
      opening: false,
      playRate: 24,
      soundClip: () => null,
      ownMix: () => undefined,
      mixer: mixOf(null),
      scriptSounds: () => 0,
    };
    const tell = (event: string) => {
      this.told.push(event);
      this.on(event);
    };
    this.streams = new Streams({
      sounds: this.sounds,
      codecs,
      now: () => {
        this.asked = true;
        return this.now;
      },
      live,
      swfVersion,
      fetch: (url, signal, progress) => this.fetch(url, signal, progress),
      track: (task) => {
        this.tracked.add(task);
        void task.then(() => this.tracked.delete(task));
      },
      warn: (message) => this.warnings.push(message),
      failed: (error) => {
        throw error;
      },
    });
    this.stream = this.streams.make(
      this.object,
      null,
      {
        version: swfVersion,
        status: (code, level, more) => {
          this.infos.push({ code, level, ...more });
          tell(SHORT[code] ?? code);
        },
        script: (handler, _data, time) => tell(time === 0 ? handler : `${handler} ${time}`),
        info: (handler, value, time) => {
          this.values.push(value);
          tell(time === 0 ? handler : `${handler} ${time}`);
        },
        complete: () => tell("complete"),
      },
      () => ({ ...mixOf(null), volume: this.volume }),
    );
  }

  private fetch(url: string, signal: AbortSignal, progress: FetchProgress): Promise<FetchResult> {
    return new Promise((ok, no) => {
      let head = { status: 200, headers: [] };
      this.answers.push({
        url,
        signal,
        piecesOnly: !!progress.piecesOnly,
        open: (total, status = 200) => {
          head = { status, headers: [] };
          progress.open(head, total);
        },
        data: (bytes) => progress.data(bytes),
        end: (result) => {
          ok({ bytes: new Uint8Array(0), ...head, ...result });
          return settled();
        },
        fail: () => {
          no(new Error("broken"));
          return settled();
        },
      });
    });
  }

  /** Plays `file`, all of it there before the first look. */
  async play(file: Uint8Array): Promise<void> {
    this.stream.play("http://example.test/file.flv");
    await (this.answers.at(-1) as Answer).end({ bytes: file });
  }

  /** `ms` go by, the player looking at its streams every `every`. */
  pass(ms: number, every = 20): this {
    for (const end = this.now + ms; this.now < end; ) {
      const before = this.now;
      this.now = Math.min(end, before + every);
      this.onTime(this.now - before);
      this.streams.look();
    }

    return this;
  }

  /** As pass(), but as a player stepped by hand: each look waits for what the stream asked for. */
  async step(ms: number, every = 20): Promise<this> {
    for (const end = this.now + ms; this.now < end; ) {
      await Promise.all(this.tracked);
      this.pass(Math.min(every, end - this.now), every);
    }

    return this;
  }

  /** As pass(), decoders that answer later given the time to between looks: `turns` of the event loop. */
  async live(ms: number, every = 20, turns = 4): Promise<this> {
    for (const end = this.now + ms; this.now < end; ) {
      await settled(turns);
      this.pass(Math.min(every, end - this.now), every);
    }

    return this;
  }

  /** What was told since the last take, in one line. */
  take(): string {
    return this.told.splice(0).join(" ");
  }

  /** The number of the picture shown, -1 for none. */
  get picture(): number {
    const { picture } = this.stream.source;
    return picture && "pixels" in picture ? numberOf(picture.pixels) : -1;
  }

  /** Whether the stream is still looked at. */
  get awake(): boolean {
    this.asked = false;
    this.streams.look();
    return this.asked;
  }
}
