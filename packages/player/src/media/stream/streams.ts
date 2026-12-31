// The streams of one player that have something to do: the player looks at
// them between its frames, and a SWF that goes takes its own along. So does
// the object scripts have of each: nothing here keeps that alive, and once
// it is collected its stream ends, as Flash's falls silent. A SWF that plays
// none has none of this but empty sets.
import type { Library } from "../../display/timeline.js";
import { VideoObject } from "../../display/videoobject.js";
import type { VideoSource } from "../video.js";
import type { NetStream } from "./stream.js";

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

  /** `now`: the player's clock. `failed` hears of an error of one stream, which stops neither the others nor the player. */
  constructor(
    private readonly now: () => number,
    private readonly failed: (error: unknown) => void,
  ) {}

  /** `stream`, which must not lead to `object`, what scripts have of it, ends once that is collected. */
  tie(stream: NetStream, object: object): void {
    this.collected.register(object, stream);
  }

  /** `stream`, of `owner`'s scripts, is to be looked at until it rests. */
  wake(stream: NetStream, owner: Library | null): void {
    this.awake.add(stream);
    this.owners.set(stream, owner);
  }

  /** Each has its look. */
  look(): void {
    if (this.awake.size === 0) {
      return;
    }

    const now = this.now();
    for (const stream of [...this.awake]) {
      // One before it may have ended it, by unloading its SWF.
      if (this.awake.has(stream)) {
        try {
          stream.look(now);
        } catch (error) {
          this.failed(error);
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

/**
 * `video` shows `source`, the stream's of `object`, or nothing: a stream has
 * one Video at a time, and the one before shows nothing. A Video keeps what
 * scripts have of its stream alive, on the stage or not, as Flash's does.
 */
export function attachStream(
  video: VideoObject,
  source: VideoSource | null,
  object: object | null,
): void {
  for (const ref of source?.views ?? []) {
    const other = ref.deref();
    if (other instanceof VideoObject && other !== video) {
      other.source = null;
    }
  }

  video.source = source;
  video.playedBy = object;
}
