// The streams of one player that have something to do: the player looks at
// them between its frames, and a SWF that goes takes its own along. So does
// the object scripts have of each: nothing here keeps that alive, and once
// it is collected its stream ends, as Flash's falls silent. A SWF that plays
// none has none of this but empty sets.
import type { Library } from "../../display/timeline.js";
import { VideoObject } from "../../display/videoobject.js";
import type { SoundMix } from "../audio.js";
import type { VideoSource } from "../video.js";
import { keepsPicture } from "./pictures.js";
import { NetStream, type StreamHost, type StreamListener } from "./stream.js";

/** What the streams of a player ask of it. */
export interface StreamsHost extends Omit<StreamHost, "wake"> {
  /** Hears of an error of one stream, which stops neither the others nor the player. */
  failed(error: unknown): void;
}

export class Streams {
  /** In the order they were woken. */
  private readonly awake = new Set<NetStream>();
  /** They and those that rest but hold a decoder, as while paused, each with the SWF that made it. */
  private readonly owners = new Map<NetStream, Library | null>();
  /**
   * Told of each object collected. Not a WeakRef read at every look: that
   * holds the object to the end of the job, and a collection that spans
   * frames would find it read again in each.
   */
  private readonly collected = new FinalizationRegistry<NetStream>((stream) => this.drop(stream));
  /** What the host was warned of: once, however many files are in a codec. */
  private readonly warned = new Set<string>();

  constructor(private readonly host: StreamsHost) {}

  /**
   * A stream of `object`, what scripts of `owner` have of it: it ends once
   * that is collected, so neither `listener` nor `mix` may lead to it.
   */
  make(
    object: object,
    owner: Library | null,
    listener: StreamListener,
    mix: () => SoundMix,
  ): NetStream {
    const { host } = this;
    const stream = new NetStream(
      {
        swfVersion: host.swfVersion,
        sounds: host.sounds,
        codecs: host.codecs,
        live: host.live,
        now: () => host.now(),
        fetch: (url, signal, progress) => host.fetch(url, signal, progress),
        track: (task) => host.track(task),
        wake: (woken) => this.wake(woken, owner),
        warn: (message) => {
          if (!this.warned.has(message)) {
            this.warned.add(message);
            host.warn(message);
          }
        },
      },
      listener,
      mix,
    );
    this.tie(stream, object);
    return stream;
  }

  /** `stream`, made by `owner`'s script, is looked at until it rests. */
  wake(stream: NetStream, owner: Library | null): void {
    this.awake.add(stream);
    this.owners.set(stream, owner);
  }

  /** `stream` ends once `object`, what scripts have of it, is collected; it may lead to it nowhere. */
  tie(stream: NetStream, object: object): void {
    this.collected.register(object, stream);
  }

  /** How many have something to do, or a decoder open. */
  get size(): number {
    return this.owners.size;
  }

  /** Those. */
  [Symbol.iterator](): Iterator<NetStream> {
    return this.owners.keys();
  }

  /** Each has its look. */
  look(): void {
    if (this.awake.size === 0) {
      return;
    }

    const now = this.host.now();
    for (const stream of [...this.awake]) {
      // One before it may have ended it, by unloading its SWF.
      if (this.awake.has(stream)) {
        try {
          stream.look(now);
        } catch (error) {
          this.host.failed(error);
        }

        if (stream.resting) {
          this.awake.delete(stream);
          if (!stream.holding) {
            this.owners.delete(stream);
          }
        }
      }
    }
  }

  /**
   * `video` shows `source`, the stream's of `object`, or nothing: a stream
   * has one Video at a time, and the one before shows it no more. With
   * `object` a Video keeps what scripts have of its stream alive, on the
   * stage or not, as AS3's does.
   */
  attach(video: VideoObject, source: VideoSource | null, object: object | null): void {
    const keeps = keepsPicture(this.host.swfVersion);
    for (const ref of source?.views ?? []) {
      const other = ref.deref();
      if (other instanceof VideoObject && other !== video) {
        other.play(null, keeps);
      }
    }

    video.play(source, keeps);
    video.playedBy = object;
  }

  /** Those of `owner` end with it; for null, all. */
  end(owner: Library | null): void {
    for (const [stream, own] of this.owners) {
      if (owner === null || own === owner) {
        this.drop(stream);
      }
    }
  }

  private drop(stream: NetStream): void {
    stream.end();
    this.awake.delete(stream);
    this.owners.delete(stream);
  }
}
