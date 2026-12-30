// The blinking of the caret of the field that has the focus.
import type { TextObject } from "../display/display.js";

/** How long a caret shows, and is then gone, in ms. */
const BLINK_MS = 400;

/**
 * A player's one blinking: the focused field's caret comes or goes with the
 * first frame that starts BLINK_MS or more after the last time. It goes on
 * whatever has the focus: a field shows its caret as it takes the focus and
 * as the caret moves, until the blinking next has it go (Flash Player 32).
 */
export class CaretBlink {
  /** Milliseconds since the last time. */
  private since = 0;
  /** Whether a host tells the time that passes, rather than frames alone. */
  private hosted = false;

  /** A host's `ms` passed. */
  passed(ms: number): void {
    this.hosted = true;
    this.since += ms;
  }

  /** A frame of `ms` milliseconds starts, `field` the field that has the focus. */
  frame(ms: number, field: TextObject | null): void {
    if (!this.hosted) {
      this.since += ms;
    }

    // Within a thousandth: 24 frames of a sixtieth of a second each are 400 ms.
    if (this.since >= BLINK_MS - 1e-3) {
      this.since = 0;
      field?.blinkCaret();
    }
  }
}
