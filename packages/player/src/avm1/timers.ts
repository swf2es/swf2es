// An AVM1 movie's clock: the time getTimer and setInterval's timers go by,
// the real clock's or the frames', and the script timeout's start and end
// around the scripts that run. On the real clock, a script that spins on
// getTimer to wait has the clock skip to the time it waits for, as AS3's
// does (clock.ts).
// GetTime's frame clock follows Ruffle's (https://github.com/ruffle-rs/
// ruffle): MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle
// contributors.
import { SpinClock } from "../clock.js";
import type { MovieClip } from "../display/display.js";
import type { Avm1 } from "./avm1.js";

/** The ms in a frame of the SWF's rate. */
const frameMs = (rate: number) => 1000 / (rate || 24);

/** How often Flash looks for timers due, in ms: those it finds at once run before what any queued. */
const POLL_MS = 1000 / 60;

export const defaultClock = (): (() => number) | null =>
  typeof performance !== "undefined" ? () => performance.now() : null;

/** The real clock the script timeout reads, whatever clock the timers go by. */
const timeoutClock =
  typeof performance !== "undefined" ? () => performance.now() : () => Date.now();

/** The movie's clock and its timers, which fire between frames. */
export class Timers {
  /** The frame clock, ms since the start, a frame's duration on each frame. */
  private frameClock = 0;
  /** GetTime's calls in the frame, and what they have added to a frame clock that stands still. */
  private timeCalls = 0;
  private timeOffset = 0;
  /** The real clock's reading at the start. */
  private readonly start: number;
  /** How deep begin() is: only the outermost begin and end start and stop the scripts' clock. */
  private beginDepth = 0;
  /** getTimer on the real clock, skipping a spin on it; none on the frame clock. */
  private readonly spin: SpinClock | null;

  constructor(
    private readonly movie: Avm1,
    readonly realTime: (() => number) | null,
  ) {
    this.start = this.realTime?.() ?? 0;
    const real = this.realTime;
    this.spin = real === null ? null : new SpinClock(() => real() - this.start);
  }

  /** A frame starts: GetTime's calls are counted afresh. */
  frameStarted(): void {
    this.timeCalls = 0;
    this.spin?.settle();
  }

  /** Timers fire between frames: a spin's calls are counted afresh. */
  idleStarted(): void {
    this.spin?.settle();
  }

  /**
   * How far getTimer and the timers run ahead of the real clock, in ms,
   * since a spin had the clock skip to the time it waited for: the frames
   * wait for the real clock (Player.advance). Ends the pass that ran.
   */
  ahead(): number {
    return this.spin?.ahead() ?? 0;
  }

  /** A frame's actions have run: until the next frame, its time passes and the short timers due fire. */
  afterFrame(rate: number): void {
    const end = this.frameClock + frameMs(rate);
    if (this.realTime === null) {
      while (this.frameClock + POLL_MS < end) {
        this.frameClock += POLL_MS;
        this.between();
      }
    } else {
      this.between();
    }

    this.frameClock = end;
  }

  /**
   * The time on the player's clock: the real clock's since the start, and
   * what a spin skipped on getTimer, so that the timers keep to it; or the
   * frame clock.
   */
  now(): number {
    if (this.realTime === null || this.spin === null) {
      return this.frameClock;
    }

    const real = this.realTime() - this.start;
    return real + this.spin.lead(real);
  }

  /**
   * GetTime: whole ms since the start. A frame clock stands still through
   * a frame, so, as Ruffle has it, a script that asks it again and again,
   * waiting for it to move, sees a ms pass every fifth call from the 20th.
   */
  getTime(): number {
    if (this.spin !== null) {
      return Math.floor(this.spin.read());
    }

    this.timeCalls++;
    if (this.timeCalls >= 20 && this.timeCalls % 5 === 0) {
      this.timeOffset++;
    }

    return Math.floor(this.movie.realm.timers.now) + this.timeOffset;
  }

  /** Scripts start running: the script timeout counts from now. */
  begin(): void {
    if (this.beginDepth++ > 0) {
      return;
    }

    this.movie.realm.timers.now = this.now();
    this.movie.rt.begin(timeoutClock(), timeoutClock);
  }

  end(): void {
    if (--this.beginDepth > 0) {
      return;
    }

    this.movie.rt.end();
    this.movie.eventPictured();
  }

  /**
   * Between frames: the timers due whose interval is shorter than a frame,
   * and then what they queued. Those as long as a frame wait for one, even
   * while Flash Player 32 fires others in between.
   */
  between(): void {
    if (this.fire(frameMs(this.movie.frameRate))) {
      this.movie.queue.run();
    }
  }

  /**
   * The timers due by now, those of an interval below `limit`, one after
   * another, the stage drawn after one that asked updateAfterEvent: whether
   * any were.
   */
  fire(limit = Number.POSITIVE_INFINITY): boolean {
    const movie = this.movie;
    const root = movie.root as MovieClip | null;
    if (movie.realm.timers.size === 0 || root === null) {
      return false;
    }

    let fired = false;
    movie.rt.fireTimers(
      this.now(),
      limit,
      movie.version,
      () => movie.activationOf(root),
      (callback) => {
        fired = true;
        movie.unqueued(callback);
        movie.eventPictured();
      },
    );
    return fired;
  }
}
