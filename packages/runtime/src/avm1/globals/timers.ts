// setInterval, setTimeout, clearInterval and clearTimeout (docs/avm1.md,
// "Time and the script timeout"), as Ruffle's
// (https://github.com/ruffle-rs/ruffle) core/src/timer.rs and
// avm1/globals.rs (create_timer) have them: MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
// The timers are the runtime's, the clock the player's: it tells the
// runtime the time and has it look at them, some 60 times a second as
// Flash Player 32 does, in its frames and between them.

import { heldBy, release } from "../holders.js";
import { Avm1Function, Avm1Object, type Native, type Property } from "../objects.js";
import { toInt32 } from "../operators.js";
import type { Realm } from "../realm.js";
import { stringOf, type Value } from "../values.js";

/** The shortest interval a timer has, in ms, as Ruffle has it: Flash fires none much faster. */
const MIN_INTERVAL = 10;

/** A timer: a function to call, or an object and the name of its method, every `interval` ms. */
export class Timer {
  constructor(
    readonly id: number,
    readonly callback: Avm1Object,
    /** The method's name, null where `callback` is the function. */
    readonly method: string | null,
    readonly args: Value[],
    readonly interval: number,
    /** When it falls due next, in the clock's ms. */
    public due: number,
    /** setTimeout's: it fires once. */
    readonly once: boolean,
  ) {
    this.held = heldBy(args);
  }

  /** Its arguments hold what they are until it is gone; its object is not held (Flash Player 32). */
  private readonly held: Property[];
  /** Cleared, or fired its once: a look that has it yet to fire passes it by. */
  gone = false;

  /** Cleared, or fired its once. */
  end(): void {
    this.gone = true;
    release(this.held);
  }
}

/** A look of the player's at the timers. */
export interface Look {
  /** Its time on their clock, in ms. */
  readonly time: number;
  /** The time of the frame it comes with, which the timers as long as one go by; null between frames. */
  readonly frame: number | null;
  /** How long a frame is, in ms. */
  readonly frameMs: number;
}

/** How far past a look's time a timer still counts as due, in ms: what sums of frames round off. */
const SLACK = 1e-6;

/** A runtime's timers, in the order they were set. */
export class Timers {
  /** The time now on the frame clock, in ms. */
  now = 0;
  /** The time now on the real clock for a timer of so many ms to count from; null by the frame clock. */
  from: ((interval: number) => number) | null = null;
  private counter = 0;
  private readonly list: Timer[] = [];

  get size(): number {
    return this.list.length;
  }

  /** A new timer, its id: from 1, as Flash never gives 0. */
  add(
    callback: Avm1Object,
    method: string | null,
    args: Value[],
    interval: number,
    once: boolean,
  ): number {
    this.counter = (this.counter + 1) | 0;
    const ms = Math.max(interval, MIN_INTERVAL);
    const due = (this.from?.(ms) ?? this.now) + ms;
    this.list.push(new Timer(this.counter, callback, method, args, ms, due, once));
    return this.counter;
  }

  /** Clear timer `id`: whether there was one. */
  remove(id: number): boolean {
    const i = this.list.findIndex((t) => t.id === id);
    if (i < 0) {
      return false;
    }

    this.list[i].end();
    this.list.splice(i, 1);
    return true;
  }

  /**
   * The timers due in `look`, in the order they were set: those shorter
   * than a frame by its time, the others by the frame's, and only with one
   * (Flash Player 32).
   */
  due(look: Look): Timer[] {
    const { time, frame, frameMs } = look;
    return this.list.filter((t) =>
      t.interval < frameMs ? t.due <= time + SLACK : frame !== null && t.due <= frame + SLACK,
    );
  }

  /**
   * `timer` fires in `look`: gone for a timeout, else due again. One as
   * long as a frame counts from the frame; a shorter one keeps its own
   * beat, 20 ms coming 50 times a second though the looks are 17 ms
   * apart. Either way the times it missed are lost, not caught up with
   * (Flash Player 32).
   */
  fired(timer: Timer, look: Look): void {
    const { interval } = timer;
    if (timer.once) {
      this.remove(timer.id);
    } else if (interval < look.frameMs) {
      const missed = Math.floor((look.time - timer.due) / interval);
      timer.due += (Math.max(missed, 0) + 1) * interval;
    } else {
      timer.due = (look.frame ?? look.time) + interval;
    }
  }

  clear(): void {
    for (const timer of this.list) {
      timer.end();
    }

    this.list.length = 0;
  }
}

/**
 * setInterval's and setTimeout's native: `(function, interval, ...args)`
 * or `(object, name, interval, ...args)`; undefined where there is no
 * callback or no interval.
 */
function create(realm: Realm, args: Value[], version: number, once: boolean): Value {
  const first = args.length > 0 ? args[0] : undefined;
  if (!(first instanceof Avm1Object)) {
    return undefined;
  }

  const isFunction = first instanceof Avm1Function;
  const interval = isFunction ? args[1] : args[2];
  if (interval === undefined) {
    return undefined;
  }

  const method = isFunction ? null : stringOf(args.length > 1 ? args[1] : undefined, version);
  const rest = args.slice(isFunction ? 2 : 3);
  return realm.shared.timers.add(first, method, rest, toInt32(interval, version), once);
}

/** The timer natives, in Flash's order on `_global`, and ASnative(250, i): setInterval, clearInterval, setTimeout. */
export function timerFunctions(realm: Realm): [string, Native][] {
  const setInterval: Native = (_, args, version) => create(realm, args, version, false);
  const setTimeout: Native = (_, args, version) => create(realm, args, version, true);
  const clear: Native = (_, args, version) => {
    realm.shared.timers.remove(toInt32(args.length > 0 ? args[0] : undefined, version));
    return undefined;
  };
  realm.natives.set(250, (i) => [setInterval, clear, setTimeout][i] ?? null);
  return [
    ["setInterval", setInterval],
    ["clearTimeout", clear],
    ["clearInterval", clear],
    ["setTimeout", setTimeout],
  ];
}
