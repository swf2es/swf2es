// The clips of an AVM1 movie that play, which each frame and event goes
// through the newest first.
import type { MovieClip } from "../display/display.js";
import type { Avm1 } from "./avm1.js";

/** The clips of a movie in the order they were made, or filled by a load. */
export class PlayingClips {
  private clips: MovieClip[] = [];
  /** Those that sit out the next frame (wait). */
  private readonly waiting = new Set<MovieClip>();

  constructor(private readonly movie: Avm1) {}

  /** The clips as they are now, those gone from the display list since the last sweep among them. */
  get list(): readonly MovieClip[] {
    return this.clips;
  }

  /** `clip`, just made, is the newest. */
  add(clip: MovieClip): void {
    this.clips.push(clip);
  }

  /**
   * `clip` has no enterFrame and does not play on as the next frame comes,
   * but as the one after does: what the first frame of a clip a script
   * attaches or duplicates places, and what is placed in that, has it so in
   * a SWF of version 10 or later (Flash Player 32).
   */
  wait(clip: MovieClip): void {
    this.waiting.add(clip);
  }

  /** Whether `clip` sits out the frame that plays now. */
  waits(clip: MovieClip): boolean {
    return this.waiting.size > 0 && this.waiting.has(clip);
  }

  /** The clip just added does not play until a load fills it: a level's, which Flash makes then. */
  holdLast(): void {
    this.clips.pop();
  }

  /** `clip`, which a load filled, is the newest, but a level that has played keeps its place (Flash Player 32). */
  renew(clip: MovieClip): void {
    const at = this.clips.lastIndexOf(clip);
    if (at < 0) {
      this.clips.push(clip);
    } else if (this.movie.levels.levelOf(clip) === null) {
      this.clips.splice(at, 1);
      this.clips.push(clip);
    }
  }

  /** The frame has played: those that sat it out play on with the next. */
  played(): void {
    this.waiting.clear();
  }

  /** Those of `clips` gone from the display list are left out from now on. */
  sweep(clips = this.list): void {
    this.clips = clips.filter((clip) => !this.movie.removed(clip));
  }
}
