// The stage's quality as AVM1's scripts set it: `_quality`, `_highquality`
// and ToggleQuality.
import { qualitySet } from "../display/picture.js";

/** What keeps a stage's quality, "LOW" to "BEST": the AS3 player that loaded the movie, or the movie. */
export interface StageQuality {
  quality: string;
}

const QUALITIES = ["LOW", "MEDIUM", "HIGH", "BEST"];

/** `_quality` set to `name`, in any case; nothing for one that is none. */
export function setQuality(stage: StageQuality, name: string): void {
  const quality = name.toUpperCase();
  if (QUALITIES.includes(quality)) {
    const changed = quality !== stage.quality;
    stage.quality = quality;
    qualitySet(changed);
  }
}

/** `_highquality`: MEDIUM reads as LOW does (Flash Player 32, the AS3 stage's set to it). */
export function highQuality({ quality }: StageQuality): number {
  return quality === "BEST" ? 2 : quality === "LOW" || quality === "MEDIUM" ? 0 : 1;
}

/** `_highquality` set to `n`. */
export function setHighQuality(stage: StageQuality, n: number): void {
  const quality = n > 1.5 ? "BEST" : n === 0 ? "LOW" : "HIGH";
  if (quality !== stage.quality) {
    stage.quality = quality;
    qualitySet(true);
  }
}

/** ToggleQuality: low from high or best, else high. */
export function toggleQuality(stage: StageQuality): void {
  stage.quality = stage.quality === "HIGH" || stage.quality === "BEST" ? "LOW" : "HIGH";
  qualitySet(true);
}
