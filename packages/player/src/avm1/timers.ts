// An AVM1 movie's clock: the time getTimer and setInterval's timers go by,
// the real clock's or the frames', and the script timeout's start and end
// around the scripts that run. On the real clock, a script that spins on
// getTimer to wait has the clock skip to the time it waits for, as AS3's
// does (clock.ts).
// GetTime's frame clock follows Ruffle's (https://github.com/ruffle-rs/
// ruffle): MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle
// contributors.
import { avm1 } from "@swf2es/runtime";
import { GRID_SLACK, HostClock, SpinClock } from "../clock.js";
import type { MovieClip } from "../display/display.js";
import type { Avm1 } from "./avm1.js";

/** The ms in a frame of the SWF's rate. */
const frameMs = (rate: number) => 1000 / (rate || 24);

/** How often Flash looks for timers due, in ms: those it finds in one look run before what any queued. */
const POLL_MS = 1000 / 60;

export const defaultClock = (): (() => number) | null =>
  typeof performance !== "undefined" ? () => performance.now() : null;

/** The real clock the script timeout reads, whatever clock the timers go by. */
const timeoutClock =
  typeof performance !== "undefined" ? () => performance.now() : () => Date.now();

/** The movie's clock and its timers, which fire in its frames and between them. */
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
  /** What was told of the handlers given before each begin(), another movie's scripts' or none's. */
  private readonly heard: (avm1.HandlerNews | null)[] = [];
  /** getTimer on the real clock, skipping a spin on it; none on the frame clock. */
  private readonly spin: SpinClock | null;
  /** The time the timers go by with a real clock, an AS3 loader's for a movie it loads; none on the frame clock. */
  private readonly host: HostClock | null;

  constructor(
    private readonly movie: Avm1,
    readonly realTime: (() => number) | null,
    host: HostClock | null,
  ) {
    this.start = this.realTime?.() ?? 0;
    const real = this.realTime;
    if (real === null) {
      this.spin = null;
      this.host = null;
      return;
    }

    const elapsed = () => real() - this.start;
    const spin = new SpinClock(elapsed);
    this.spin = spin;
    const clock = host ?? new HostClock(elapsed, (time) => spin.lead(time));
    this.host = clock;
    movie.rt.shared.timers.from = (interval) => this.setAt(clock, interval);
  }

  /** advance() was called with `passed` ms. */
  hostPassed(passed: number): void {
    this.host?.passed(passed);
  }

  /** The call's next frame, or NaN once they are over (HostClock.frameAt). */
  frameAt(slot: number, rest: number): void {
    this.host?.frameAt(slot, rest);
  }

  /**
   * What a timer of `interval` ms set now counts from: the time as it is
   * set, however long the script has run (Flash Player 32), but one as
   * long as a frame from the frame's place on the grid, whole ms after it,
   * so that one set again and again as it fires keeps to the frames.
   */
  private setAt(host: HostClock, interval: number): number {
    const long = interval >= frameMs(this.movie.frameRate);
    return long && !Number.isNaN(host.grid) ? host.grid + Math.floor(host.ran()) : host.now();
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

  /**
   * A frame's actions have run: on the frame clock, its time passes until
   * the next frame, looking at the timers on the way. On the real clock
   * the host's calls between frames do (idle).
   */
  afterFrame(rate: number): void {
    const end = this.frameClock + frameMs(rate);
    if (this.realTime === null) {
      while (this.frameClock + POLL_MS < end - GRID_SLACK) {
        this.frameClock += POLL_MS;
        this.between();
      }
    }

    this.frameClock = end;
  }

  /**
   * The time on the player's clock: the real clock's since the start, and
   * what a spin skipped on getTimer; or the frame clock.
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

    return Math.floor(this.movie.rt.shared.timers.now) + this.timeOffset;
  }

  /** What getTime gives a script now, not counted as a call of it. */
  get time(): number {
    return Math.floor(this.now()) + this.timeOffset;
  }

  /** Scripts start running: the script timeout counts from now. */
  begin(): void {
    this.heard.push(avm1.hear(this.movie.handlers.news));
    if (this.beginDepth++ > 0) {
      return;
    }

    this.movie.rt.shared.timers.now = this.now();
    this.movie.rt.begin(timeoutClock(), timeoutClock);
  }

  end(): void {
    if (--this.beginDepth === 0) {
      this.movie.rt.end();
      this.movie.frames.eventPictured();
    }

    avm1.hear(this.heard.pop() ?? null);
  }

  /** A look at the timers with a frame, whose queue runs what they queue: all that are due. */
  withFrame(): void {
    this.look(true);
  }

  /**
   * A look between frames: the timers due whose interval is shorter than a
   * frame, and then what they queued.
   */
  between(): void {
    if (this.look(false)) {
      this.movie.queue.run();
    }
  }

  /**
   * The timers due, one after another, the stage drawn after one that asked
   * updateAfterEvent: whether any were.
   */
  private look(withFrame: boolean): boolean {
    const movie = this.movie;
    const { timers } = movie.rt.shared;
    const root = movie.root as MovieClip | null;
    if (timers.size === 0 || root === null) {
      return false;
    }

    const host = this.host;
    const time = host === null ? this.frameClock : host.lookAt();
    const slot = host === null || Number.isNaN(host.grid) ? time : host.grid;
    let fired = false;
    timers.now = this.now();
    movie.rt.fireTimers(
      { time, frame: withFrame ? slot : null, frameMs: frameMs(movie.frameRate) },
      movie.version,
      () => movie.activationOf(root),
      (callback) => {
        fired = true;
        movie.callbacks.unqueued(callback);
        movie.frames.eventPictured();
      },
    );
    return fired;
  }
}
