// AVM1's depths: scripts count from the timeline's depth 16384, and place,
// swap, find and remove what is at them within bounds of their own, as
// Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/globals/movie_clip.rs and Flash have them: MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import { avm1 } from "@swf2es/runtime";
import { type DisplayObject, MovieClip, parentage } from "../display/display.js";
import { type Movie, targetOf } from "./clip-native.js";

type Value = avm1.Value;

/** AVM1's depths are the timeline's less this, as Flash gives them to scripts. */
export const DEPTH_BIAS = 16384;

/** The highest timeline depth scripts swap to and find clips at, 2^31 - 16777220, as Ruffle has it. */
export const MAX_DEPTH = 2130706428;

/** The depth scripts read of a timeline depth, which wrapped as the bias was added (Flash 32). */
export const scriptDepth = (depth: number): number => (depth - DEPTH_BIAS) | 0;

/**
 * The depth Flash gives the root of an AVM1 movie an AS3 Loader holds,
 * -77824 to its getDepth (the corpus's mixed_avm/avm2_loads_avm1).
 */
export const LOADER_DEPTH = -0xf000;

/**
 * The timeline depth from which removeMovieClip in code of `version`
 * removes nothing: a script's 1048576 up to SWF 8, 2130690032 from 9
 * (Flash 32; the corpus's remove_movie_clip is a SWF 15).
 */
export const maxRemoveDepth = (version: number) =>
  version < 9 ? 1048576 + DEPTH_BIAS : 2130706416;

/** swapDepths: to a depth, or to where a sibling is, swapping with what is there. */
export function swapDepths(movie: Movie, clip: DisplayObject, arg: Value, version: number): void {
  const parent = clip === movie.root ? null : clip.parent;
  if (movie.removed(clip) || !(parent instanceof MovieClip)) {
    return;
  }

  let depth: number | null = null;
  if (typeof arg === "number") {
    depth = ((avm1.toNumber(arg, version) | 0) + DEPTH_BIAS) | 0;
  } else {
    const target = targetOf(movie, clip, arg, version);
    if (target !== null && target.parent === parent && !movie.removed(target)) {
      depth = target.depth;
    }
  }

  // Nor does a clip already out of that range leave its depth (Flash 32).
  const from = clip.depth as number;
  const swaps = (d: number) => d >= 0 && d <= MAX_DEPTH;
  if (depth === null || depth === from || !swaps(depth) || !swaps(from)) {
    return;
  }

  const other = parent.depths.get(depth);
  if (other !== undefined) {
    if (parent.swapChildren(clip, other)) {
      // What is at a path may be another object (ClipNative.found).
      parentage.changes++;
    }

    parent.depths.set(from, other);
    other.depth = from;
    // The clip swapped away is the script's too: the timeline no longer
    // moves it, nor makes it anew on a rewind (`avm1-rewind-swapped-other`).
    other.touch();
  } else {
    // It never leaves the picture last drawn (display/picture.ts).
    const { drawnMatrix, movedAt } = clip;
    parent.removeChild(clip);
    parent.placeAtDepth(clip, depth);
    clip.drawnMatrix = drawnMatrix;
    clip.movedAt = movedAt;
  }

  parent.depths.set(depth, clip);
  clip.depth = depth;
  clip.touch();
}
