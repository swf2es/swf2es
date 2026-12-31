// What AVM1's timeline actions do to a clip: play on from a frame, by its
// number or its label, or call its actions.
import type { avm1 } from "@swf2es/runtime";
import type { MovieClip } from "../display/display.js";
import type { Timeline } from "../display/timeline.js";
import type { Avm1 } from "./avm1.js";
import { asciiLower } from "./paths.js";

/**
 * Each timeline's goto labels by their ASCII lower case, the frame of the
 * first of each, and by their names as written, the frame of their lower
 * case's: a name that has capitals is never a lower case.
 */
const labelFrames = new WeakMap<Timeline, Map<string, number>>();

/**
 * The frame a goto to `label` finds on `timeline`: the first of its goto
 * labels of that name without ASCII case, as Flash's AVM1 finds one. Made
 * once a timeline, as a goto by label otherwise lowers each label's name;
 * a label as the SWF writes it is found without lowering it.
 */
export function avm1LabelFrame(timeline: Timeline, label: string): number | undefined {
  let frames = labelFrames.get(timeline);
  if (frames === undefined) {
    frames = new Map();
    for (const l of timeline.gotoLabels) {
      const key = asciiLower(l.name);
      if (!frames.has(key)) {
        frames.set(key, l.frame);
      }
    }

    for (const l of timeline.gotoLabels) {
      frames.set(l.name, frames.get(asciiLower(l.name)) as number);
    }

    labelFrames.set(timeline, frames);
  }

  return frames.get(label) ?? frames.get(asciiLower(label));
}

/** The timelines of a movie's clips as code acts on them, each made as it is first asked for. */
export class Timelines {
  private readonly made = new WeakMap<MovieClip, avm1.Timeline>();

  constructor(private readonly movie: Avm1) {}

  /** What timeline actions do to `clip`. */
  of(clip: MovieClip): avm1.Timeline {
    let timeline = this.made.get(clip);
    if (timeline === undefined) {
      timeline = {
        get currentFrame() {
          return clip.currentFrame;
        },
        get totalFrames() {
          return clip.totalFrames;
        },
        goto: (frame, play) => {
          clip.playing = play;
          // One unloaded, waiting for a load or in error has no frame to go to.
          if (frame !== clip.currentFrame && clip.totalFrames > 0) {
            clip.gotoFrame(frame);
          }
        },
        labelFrame: (label) => avm1LabelFrame(clip.timeline, label),
        call: (frame) => this.movie.queue.callFrame(clip, frame),
      };
      this.made.set(clip, timeline);
    }

    return timeline;
  }
}
