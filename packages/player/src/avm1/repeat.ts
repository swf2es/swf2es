// What has a movie play the same each run, for tests: the seed of its
// random numbers, its date and the order of its loads. All are set once, as
// the movie is made, and nothing asks for them again.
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
  /**
   * Whether the answers in by a frame are delivered in the order the movie
   * asked, not as they arrived: for a host that waits for them (settled)
   * before each. False by default.
   */
  loadsInOrder?: boolean;
}

export function repeatable(
  movie: Avm1,
  { randomSeed, startDate, loadsInOrder = false }: RepeatOptions,
): void {
  movie.net.ordered = loadsInOrder;
  if (randomSeed !== undefined) {
    // The generator stays at 0 once there, and is then seeded from the clock.
    if (!Number.isInteger(randomSeed) || (randomSeed | 0) === 0) {
      throw new RangeError("swf2es: randomSeed is a whole number of 32 bits other than 0");
    }

    movie.rt.shared.random.seed(randomSeed);
  }

  if (startDate !== undefined) {
    // A Date of another realm too, a test runner's, and nothing that merely converts to a number.
    const start = typeof startDate === "number" ? startDate : Object(startDate).getTime?.();
    if (Number.isNaN(new Date(start).getTime())) {
      throw new RangeError("swf2es: startDate is a valid Date or a number of ms since 1970");
    }

    // By getTimer's own count, so that a script that waits on the date ends as one on getTimer does.
    movie.rt.shared.date = () => start + movie.timers.getTime();
  }
}
