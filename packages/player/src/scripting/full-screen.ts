// Full screen as an AS3 SWF's Stage has it: displayState, which a script
// sets and the host's window or element follows, the FullScreenEvent each
// change dispatches, and fullScreenSourceRect, the part of the stage a
// host draws over the screen while it is in full screen. As adl (AIR 51.3)
// has them: the state has changed and the event is dispatched before the
// setter returns, and a change between "fullScreen" and
// "fullScreenInteractive" dispatches none.
import { type DisplayState, StageFullScreen } from "../full-screen.js";
import type { FullScreenHost } from "../hosts.js";
import type { Scripting } from "../scripting.js";
import { dispatchTo, heard } from "./events.js";

export class FullScreen extends StageFullScreen {
  /** Stage.mouseLock, which only full screen holds. */
  private locked = false;
  onMouseLock: ((locked: boolean) => void) | null = null;

  constructor(
    private readonly s: Scripting,
    host: FullScreenHost | null,
  ) {
    super(host);
  }

  get mouseLock(): boolean {
    return this.locked;
  }

  set mouseLock(locked: boolean) {
    if (this.onMouseLock) {
      this.onMouseLock(locked);
    } else {
      this.setMouseLocked(locked);
    }
  }

  /** The coordinate system changes when the canvas acquires or releases the lock. */
  setMouseLocked(locked: boolean): void {
    if (locked !== this.locked) {
      this.s.pointer?.mouseLockChanged();
      this.locked = locked;
    }
  }

  /**
   * `ask`, where a host that refuses throws SecurityError #2152, as Flash
   * Player does outside a user's click or key and without allowFullScreen.
   */
  set(state: DisplayState): void {
    if (!this.ask(state)) {
      throw this.s.rt.error("SecurityError", 2152);
    }
  }

  protected place(): void {
    this.s.onStageLayout?.();
  }

  /**
   * In adl's order: the stage placed where the host's box has changed
   * already, whose RESIZE in noScale still reads the state before; then the
   * state and its FullScreenEvent, and after it the onFullScreen of the
   * AVM1 movies there are (Flash Player 32); then the stage placed by the
   * new state, with or without the source rect. A host whose box changes
   * later, as a window does, places it again then.
   */
  protected change(state: DisplayState): void {
    const s = this.s;
    this.place();
    this.state = state;
    if (!this.active) {
      this.mouseLock = false;
    }

    const stage = s.stage?.object;
    if (stage && heard(stage, "fullScreen")) {
      // `interactive` is false in AIR whichever state was asked for; Flash Player's tells the keys' state.
      const interactive = !s.air && state === "fullScreenInteractive";
      dispatchTo(
        s,
        stage,
        s.rt.construct(
          s.rt.classNamed("flash.events::FullScreenEvent"),
          "fullScreen",
          false,
          false,
          this.active,
          interactive,
        ),
      );
    }

    s.avm1Movies.fullScreenChanged(this.active);
    this.place();
  }
}
