// A stage in and out of full screen, whichever VM's scripts ask for it:
// what a script asks of the host's window or element, what the host tells
// of its own accord, and the part of the stage it shows meanwhile. How
// each VM tells its scripts is its own (scripting/full-screen.ts,
// avm1/full-screen.ts).
import type { FullScreenHost } from "./hosts.js";

/** flash.display.StageDisplayState's values, of which AVM1 has the first two. */
export type DisplayState = "normal" | "fullScreen" | "fullScreenInteractive";

/** A rectangle of the stage, in its pixels. */
export interface SourceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export abstract class StageFullScreen {
  /** Stage.displayState. */
  state: DisplayState = "normal";
  /** Stage.fullScreenSourceRect, kept in any state. */
  sourceRect: SourceRect | null = null;
  /** The last source rect set that has an area, which the host draws by. */
  private drawn: SourceRect | null = null;
  /**
   * How many times a script has taken the stage into or out of full
   * screen: a key in whose events it did is the SWF's own key for it,
   * which a host keeps from its own (see KeyboardInput.handle).
   */
  asked = 0;

  constructor(readonly host: FullScreenHost | null) {}

  /** The stage laid out anew by the host that shows it. */
  protected abstract place(): void;
  /** Into or out of full screen: `state` taken, the scripts told and the stage placed, each in its VM's order. */
  protected abstract change(state: DisplayState): void;

  /** Whether the stage is in full screen, either kind. */
  get active(): boolean {
    return this.state !== "normal";
  }

  /**
   * The part of the stage a host draws in place of the whole, scaled to
   * the screen: fullScreenSourceRect while in full screen.
   */
  get rect(): SourceRect | null {
    return this.active ? this.drawn : null;
  }

  /**
   * A script sets Stage.displayState to `state`: false where the host
   * refuses it. Without a host nothing can cover a screen, and the state
   * stays as it is.
   */
  ask(state: DisplayState): boolean {
    const { host } = this;
    if (state === this.state || !host) {
      return true;
    }

    if (state === "normal") {
      this.asked++;
      host.exit();
      this.change(state);
      return true;
    }

    const interactive = state === "fullScreenInteractive";
    if (!host.allowed(interactive)) {
      return false;
    }

    // From one kind of full screen to the other: nothing the screen shows changes.
    if (this.active) {
      this.state = state;
      return true;
    }

    if (!host.request(interactive)) {
      return false;
    }

    this.asked++;
    this.change(state);
    return true;
  }

  /**
   * A script sets Stage.fullScreenSourceRect, which a stage in full screen
   * is drawn by at once. One with no area is reported but leaves what is
   * drawn as it was, the rect before it still in force, as in adl.
   */
  setSourceRect(rect: SourceRect | null): void {
    this.sourceRect = rect;
    if (!rect || (rect.width > 0 && rect.height > 0)) {
      this.drawn = rect;
    }

    if (this.active) {
      this.place();
    }
  }

  /**
   * The host is in full screen, or no longer, without a script having
   * asked: the user's Esc, a window manager's key, or a request the system
   * turned down after the host took it.
   */
  hostChanged(fullScreen: boolean): void {
    if (fullScreen !== this.active) {
      this.change(fullScreen ? "fullScreen" : "normal");
    }
  }
}
