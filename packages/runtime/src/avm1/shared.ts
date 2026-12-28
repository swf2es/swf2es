// What all AVM1 code of a player shares, whichever set of builtins it has
// (realm.ts, docs/avm1.md, "Two sets of builtins"): the activation running,
// how many function calls are, the movie's global registers, its timers and
// its random numbers, and what the script timeout counts.

import { FlashRandom } from "../random.js";
import type { Activation, Region, Units } from "./activation.js";
import { TimedOut } from "./errors.js";
import { Timers } from "./globals/timers.js";
import type { Avm1Object } from "./objects.js";
import type { Value } from "./values.js";

/** Jumps back and calls between two readings of the clock for the script timeout. */
export const BUDGET = 100_000;

export class Shared {
  /** Math.random's and RandomNumber's generator, one for both, as Flash's is. */
  readonly random = new FlashRandom();
  /** What `new Date()` and `Date()` read, in ms since 1970: the real date, unless a host sets another. */
  date: () => number = Date.now;
  /** The four registers outside DefineFunction2's own, which every activation shares. */
  readonly registers: Value[] = [undefined, undefined, undefined, undefined];
  /** By the regions of a block or a unit, the units of its SWF, which V.far runs. */
  readonly units = new WeakMap<Region[], Units>();
  /** The activation running, null between the player's calls into AVM1 code. */
  current: Activation | null = null;
  /** updateAfterEvent was called: the player takes it back once the event's handlers have run. */
  redrawAsked = false;
  /** How many function calls are running, one in another. */
  calls = 0;
  /** Which of them is the last `new`'s, 0 for none, as ASnative(2, i) tells the function that runs. */
  constructing = 0;
  /**
   * How deep function calls may go, the call that reaches it disabling the
   * movie's actions: a SWF's ScriptLimits sets it, adl's is 1000.
   */
  maxCalls = 1000;
  /**
   * How many clips the player has removed: code whose own clip may be one
   * of them checks it only after a call, where this moved on.
   */
  removals = 0;
  /** setInterval's and setTimeout's timers, which the player fires by its clock. */
  readonly timers = new Timers();
  /**
   * When the scripts running must have stopped by, on `clock`, the script
   * timeout's ms after the player started them; Infinity while none run.
   */
  deadline = Number.POSITIVE_INFINITY;
  /** The player's clock, in ms, which the script timeout reads. */
  clock: () => number = () => 0;
  /**
   * What code counts down as it jumps back or calls: the clock is read
   * only as it runs out, so a loop pays a decrement for the timeout.
   */
  budget = BUDGET;

  /** The budget ran out: read the clock, and past the deadline, disable the movie's actions. */
  timeout(): void {
    this.budget = BUDGET;
    if (this.clock() > this.deadline) {
      throw new TimedOut("a script ran past the script timeout");
    }
  }

  /**
   * Told once the handler `name` of `object` was called with `args`, or
   * would have been had it one, by broadcastMessage or by callHandler: a
   * no-op until the player's page listens, which puts its own in its place
   * (the player's listeners.ts), so that other movies are asked nothing.
   */
  called(_object: Avm1Object, _name: string, _args: Value[]): void {}
}
