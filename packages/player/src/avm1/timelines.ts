// What a goto finds on a clip's timeline by a frame's label.
import type { Timeline } from "../display/timeline.js";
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
