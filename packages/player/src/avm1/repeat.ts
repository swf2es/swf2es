// What a movie that plays the same each run starts from, for tests: the
// seed of its random numbers and its date. Both are set once, as the movie
// is made, and nothing asks for them again.
import type { Avm1 } from "./avm1.js";

export interface RepeatOptions {
  /**
   * The seed of Math.random()'s and random()'s numbers, the same for the
   * same seed: a whole number other than 0, of which its low 32 bits count.
   * From the clock by default, as Flash's.
   */
  randomSeed?: number;
  /**
   * The date as the movie starts, a Date or ms since 1970: `new Date()` is
   * this and what getTimer() gives. The real date by default.
   */
  startDate?: Date | number;
}

export function repeatable(movie: Avm1, { randomSeed, startDate }: RepeatOptions): void {
  if (randomSeed !== undefined) {
    // The generator stays at 0 once there, and is then seeded from the clock.
    if (!Number.isInteger(randomSeed) || (randomSeed | 0) === 0) {
      throw new RangeError("swf2es: randomSeed is a whole number of 32 bits other than 0");
    }

    movie.rt.shared.random.seed(randomSeed);
  }

  if (startDate !== undefined) {
    const start = Number(startDate);
    if (!Number.isFinite(start)) {
      throw new RangeError("swf2es: startDate is a valid Date or a number of ms since 1970");
    }

    // By getTimer's own count, so that a script that waits on the date ends as one on getTimer does.
    movie.rt.shared.date = () => start + movie.timers.getTime();
  }
}
