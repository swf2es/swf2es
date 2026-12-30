// Full screen as the Stage of an AVM1 movie that plays by itself has it, as
// Flash Player 32 does: "normal" or "fullScreen", a request it refuses
// changing nothing, and Stage's listeners told onFullScreen before the
// setter returns. One an AS3 SWF loads shares that SWF's
// (scripting/full-screen.ts).
import { type DisplayState, StageFullScreen } from "../full-screen.js";
import type { FullScreenHost } from "../hosts.js";

export class Avm1FullScreen extends StageFullScreen {
  constructor(
    host: FullScreenHost | null,
    private readonly layout: () => void,
    /** Stage's listeners told onFullScreen. */
    private readonly told: (fullScreen: boolean) => void,
  ) {
    super(host);
  }

  protected place(): void {
    this.layout();
  }

  /** On the way in the stage is placed before the listeners are told as well as after, on the way out only after. */
  protected change(state: DisplayState): void {
    if (state !== "normal") {
      this.place();
    }

    this.state = state;
    this.told(this.active);
    this.place();
  }
}
