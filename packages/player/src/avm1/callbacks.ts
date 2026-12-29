// The code of an AVM1 movie that the player calls itself, not through the
// queue (queue.ts): the callbacks of timers, loads, sounds, connections and
// menus, and the broadcasts of what is told to listeners at once.
import { avm1 } from "@swf2es/runtime";
import type { DisplayObject } from "../display/display.js";
import type { Avm1 } from "./avm1.js";

type Value = avm1.Value;

/** What runs a movie's callbacks. */
export class Callbacks {
  private running = false;

  constructor(private readonly movie: Avm1) {}

  /** Whether one runs which the queue did not call (unqueued). */
  get direct(): boolean {
    return this.running;
  }

  /**
   * `call`, a callback the player makes itself, not through the queue: a
   * timer's, LoadVars' and XML's, a Sound's, a connection's, onResize, a
   * menu's, or the focus's. The clips it removes go as it returns, before
   * the next one, and have no unload (Flash Player 32 and adl); one within
   * what the queue runs, or within another, is a part of that. What it
   * queues runs once those that come with it have run.
   */
  unqueued(call: () => void): void {
    const { movie } = this;
    if (this.running || movie.queue.running) {
      call();
      return;
    }

    const kept = movie.removals.kept;
    this.running = true;
    try {
      call();
    } finally {
      movie.removals.drop(kept);
      this.running = false;
    }
  }

  /**
   * `o[name](...args)` in the root's activation, as a network callback
   * between frames runs it: whether it ran, and ended without a throw.
   */
  callback(
    o: avm1.Avm1Object,
    name: string,
    args: Value[],
    accept?: (method: Value) => boolean,
  ): boolean {
    const { movie } = this;
    const cx = movie.rootActivation();
    let ended = false;
    if (cx !== null) {
      this.unqueued(() => {
        ended = movie.rt.callMethod(cx, o, name, args, movie.version, accept);
      });
    }

    return ended;
  }

  /**
   * `body`'s value, run in the root's activation as a callback is: undefined
   * where it throws, which is told as a callback's.
   */
  guarded(body: () => Value): Value {
    const cx = this.movie.rootActivation();
    let value: Value;
    if (cx !== null) {
      this.unqueued(() =>
        this.movie.rt.call(cx, () => {
          value = body();
        }),
      );
    }

    return value;
  }

  /**
   * `o`'s broadcastMessage of `name` with `args`, as a callback: at the
   * player's broadcast version, so that its listeners in the SWF 6 movies
   * a SWF 5 movie loads hear it, or at `version`.
   */
  broadcast(
    o: avm1.Avm1Object,
    name: string,
    args: Value[],
    version = avm1.broadcastVersion(this.movie.version),
  ): void {
    const cx = this.movie.rootActivation();
    if (cx !== null) {
      this.movie.rt.callMethod(cx, o, "broadcastMessage", [name, ...args], version);
    }
  }

  /** `body` run in an activation of `d`, as `d`'s code would run. */
  inActivation(d: DisplayObject, body: (cx: avm1.Activation) => void): void {
    const { movie } = this;
    const cx = movie.halted ? null : movie.activationOf(d);
    if (cx === null) {
      return;
    }

    movie.timers.begin();
    try {
      movie.rt.call(cx, () => body(cx));
    } finally {
      movie.timers.end();
    }
  }
}
