// The transforms AVM1's Sound gives clips, the movie and what it loads.
// Sound's state follows Ruffle's (https://github.com/ruffle-rs/ruffle): MIT
// OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import type { SoundMix } from "../media/audio.js";

/** A transform as AVM1 keeps it: whole percentages, as getVolume and getTransform give them back. */
export interface Avm1SoundTransform {
  volume: number;
  leftToLeft: number;
  leftToRight: number;
  rightToLeft: number;
  rightToRight: number;
}

export const FULL: Readonly<Avm1SoundTransform> = {
  volume: 100,
  leftToLeft: 100,
  leftToRight: 0,
  rightToLeft: 0,
  rightToRight: 100,
};

/** A mix in SoundMixer's hundredths as Sound reads it: whole percents. */
export function transformOfMix(mix: SoundMix): Avm1SoundTransform {
  return {
    volume: Math.round(mix.volume * 100),
    leftToLeft: Math.round(mix.leftToLeft * 100),
    leftToRight: Math.round(mix.leftToRight * 100),
    rightToLeft: Math.round(mix.rightToLeft * 100),
    rightToRight: Math.round(mix.rightToRight * 100),
  };
}

/** An AVM1 transform as the device mixes it, from percentages to fractions. */
export function mixOfTransform(t: Avm1SoundTransform): SoundMix {
  return {
    volume: t.volume / 100,
    leftToLeft: t.leftToLeft / 100,
    leftToRight: t.leftToRight / 100,
    rightToLeft: t.rightToLeft / 100,
    rightToRight: t.rightToRight / 100,
  };
}
