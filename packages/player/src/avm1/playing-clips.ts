// The clips of an AVM1 movie that play, which each frame and event goes
// through the newest first.
import type { MovieClip } from "../display/display.js";
import type { Avm1 } from "./avm1.js";

/** The clips of a movie in the order they were made, or filled by a load. */
export class PlayingClips {
  private clips: MovieClip[] = [];

  constructor(private readonly movie: Avm1) {}

  /** The clips as they are now, those gone from the display list since the last sweep among them. */
  get list(): readonly MovieClip[] {
    return this.clips;
  }

  /** `clip`, just made, is the newest. */
  add(clip: MovieClip): void {
    this.clips.push(clip);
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

  /** Those of `clips` gone from the display list are left out from now on. */
  sweep(clips = this.list): void {
    this.clips = clips.filter((clip) => !this.movie.removed(clip));
  }
}
