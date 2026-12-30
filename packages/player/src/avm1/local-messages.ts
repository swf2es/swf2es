// LocalConnection's messages in an AVM1 movie: its sends, counted until they
// are delivered, and the methods that what comes calls. The class is
// globals/LocalConnection.ts's, and the broker between the player's movies
// ../localconnection.ts's.
import { avm1 } from "@swf2es/runtime";
import type { Avm1 } from "./avm1.js";

type Value = avm1.Value;

/** A movie's side of what its LocalConnections send and take. */
export class LocalMessages {
  private waiting = 0;
  private muted = false;

  constructor(
    private readonly movie: Avm1,
    /** The host's queue for deliveries, an AS3 loader's; null for the network's own. */
    private readonly deferTo: ((deliver: () => void) => void) | null,
  ) {}

  /** Its sends not yet delivered: an unloaded movie is kept for them. */
  get pending(): number {
    return this.waiting;
  }

  /** Unloaded with an unload handler, its sends still to deliver: their onStatus no longer comes. */
  mute(): void {
    this.muted = true;
  }

  /**
   * A LocalConnection's delivery, on the host's queue or else the
   * network's, counted until it is made.
   */
  defer(deliver: () => void): void {
    if (this.movie.destroyed) {
      return;
    }

    this.waiting++;
    const counted = () => {
      this.waiting--;
      deliver();
    };

    if (this.deferTo) {
      this.deferTo(counted);
    } else {
      this.movie.net.defer(counted);
    }
  }

  /**
   * LocalConnection may enter this VM from AS3, outside its own frame's
   * script budget. What the call queued runs after it, as a frame's
   * script a gotoAndStop in a handler enters runs before the next frame in
   * adl and Flash Player 32; for an unloaded movie that is its removed
   * clips' unloads at most. `after` runs where the method ends without a
   * throw, as a part of its call.
   */
  invoke(
    o: avm1.Avm1Object,
    name: string,
    args: Value[],
    fallback: Value = undefined,
    after?: () => void,
  ): Value {
    const { movie } = this;
    const cx = this.muted ? null : movie.rootActivation();
    if (cx === null) {
      return undefined;
    }

    let result: Value;
    movie.timers.begin();
    try {
      movie.callbacks.unqueued(() =>
        movie.rt.call(cx, () => {
          const method = avm1.get(o, name, movie.version, o, false);
          result =
            method instanceof avm1.Avm1Function
              ? avm1.invoke(method, o, args, movie.version, avm1.methodDepth(movie.version))
              : fallback;
          after?.();
        }),
      );
      movie.rt.shared.called(o, name, args);
      movie.queue.run();
    } finally {
      movie.timers.end();
    }

    return result;
  }
}
