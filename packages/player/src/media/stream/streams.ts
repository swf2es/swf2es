// The streams of one player that have something to do: the player looks at
// them between its frames, and a SWF that goes takes its own along. A SWF
// that plays none has none of this but an empty set.
import type { Library } from "../../display/timeline.js";
import { VideoObject } from "../../display/videoobject.js";
import type { VideoSource } from "../video.js";
import type { NetStream } from "./stream.js";

export class Streams {
  /** In the order they were woken. */
  private readonly awake = new Set<NetStream>();
  /** They and those that rest but hold a decoder, as while paused, each with the SWF that made it. */
  private readonly owners = new Map<NetStream, Library | null>();

  /** `now`: the player's clock. `failed` hears of an error of one stream, which stops neither the others nor the player. */
  constructor(
    private readonly now: () => number,
    private readonly failed: (error: unknown) => void,
  ) {}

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
    for (const [stream, own] of [...this.owners]) {
      if (owner === null || own === owner) {
        stream.end();
        this.awake.delete(stream);
        this.owners.delete(stream);
      }
    }
  }
}

/** `video` shows `source`, a stream's, which has one Video at a time: the one before shows nothing. */
export function attachStream(video: VideoObject, source: VideoSource | null): void {
  for (const ref of source?.views ?? []) {
    const other = ref.deref();
    if (other instanceof VideoObject && other !== video) {
      other.source = null;
    }
  }

  video.source = source;
}
