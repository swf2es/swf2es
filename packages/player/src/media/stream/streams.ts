// The streams of one player that have something to do: the player looks at
// them between its frames, and a SWF that goes takes its own along. A SWF
// that plays none has none of this but an empty set.
import type { Library } from "../../display/timeline.js";
import { VideoObject } from "../../display/videoobject.js";
import type { VideoSource } from "../video.js";
import type { NetStream } from "./stream.js";

export class Streams {
  /** Each with the SWF that made it, in the order they were woken. */
  private readonly awake = new Map<NetStream, Library | null>();

  /** `stream`, of `owner`'s scripts, is to be looked at until it rests. */
  wake(stream: NetStream, owner: Library | null): void {
    this.awake.set(stream, owner);
  }

  /** Each has its look, at `now` by the player's clock. */
  look(now: () => number): void {
    if (this.awake.size === 0) {
      return;
    }

    const time = now();
    for (const stream of [...this.awake.keys()]) {
      // One before it may have ended it, by unloading its SWF.
      if (this.awake.has(stream)) {
        stream.look(time);
        if (stream.resting) {
          this.awake.delete(stream);
        }
      }
    }
  }

  /** Those of `owner` end with it; for null, all. */
  end(owner: Library | null): void {
    for (const [stream, own] of [...this.awake]) {
      if (owner === null || own === owner) {
        stream.end();
        this.awake.delete(stream);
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
