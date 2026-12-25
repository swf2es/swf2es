// The state a SimpleButton shows, as scripts hear of it. To Flash it is a
// child the button puts on the display list and takes off again: ADDED and
// ADDED_TO_STAGE, REMOVED and REMOVED_FROM_STAGE, though its `parent` is
// null. Then each clip in it plays from its first frame again, sent there
// as by a script. A state it does not show comes and goes unheard, its
// clips as they were (`button-states`, `button-state-set`). So it is as the
// button is made, as a script sets the state and as the pointer changes
// it (PointerInput.buttonState); AVM1's buttons tell nothing, and make most
// of a state's clips anew.
import {
  BUTTON,
  type ButtonObject,
  Container,
  type DisplayObject,
  MovieClip,
} from "../display/display.js";
import type { Scripting } from "../scripting.js";
import { extendsClass } from "./construct.js";
import { cycle, gotoFrame } from "./frame.js";

/** Have `button` show the state it is in, each clip in it playing again from its first frame. */
export function showState(s: Scripting, button: ButtonObject): void {
  s.unstated.push(button);
  try {
    const state = putState(s, button);
    if (state !== null) {
      playState(s, button, state, false);
    }
  } finally {
    s.unstated.pop();
  }
}

/**
 * Put the state `button` is in in place of the one it showed: that one is
 * told that it goes, then the new one that it leaves what holds it, and
 * that it comes, though the two be one. The state it shows, if any.
 */
export function putState(s: Scripting, button: ButtonObject): DisplayObject | null {
  const old = button.shown;
  if (old !== null) {
    s.lifecycle.hiding(old, button.holds(old));
    button.hide();
  }

  const state = button.stateObject(button.state);
  // One that holds the button cannot be its child (ButtonObject.show).
  if (state === null || state.encloses(button)) {
    return null;
  }

  if (state.parent !== null && state.parent !== button) {
    s.lifecycle.remove(state);
  }

  button.show();
  s.lifecycle.added(state);
  return state;
}

/**
 * Have each clip in `state`, which `button` shows, play again from its
 * first frame, the button in Scripting.unstated. `made`, its states are
 * new, and their first scripts run up, over, down, hit.
 */
export function playState(
  s: Scripting,
  button: ButtonObject,
  state: DisplayObject,
  made: boolean,
): void {
  playAgain(s, button, state, { made, settled: -1 });
}

/** Between the gotos of a state's clips: whether its button is new and yet to run a script, and what runFrameScripts returned. */
interface Showing {
  made: boolean;
  settled: number;
}

/**
 * gotoAndPlay(1) on `display`, if a clip, and on each clip under it, a
 * parent before its children, as Flash has it (`button-state-restart`):
 * after version 9 each goto runs a frame's phases before the next, so that
 * scripts there may change what comes. A clip on its first frame already
 * goes nowhere, its script not run again, but has those phases too. Only
 * MovieClips to scripts are sent, no Sprite of several frames, and none
 * under another button.
 *
 * Flash goes by index through as many children as a container has when it
 * comes to it. So one added meanwhile may be passed by, and one taken off
 * ends it, thrown #2006.
 */
function playAgain(
  s: Scripting,
  button: ButtonObject,
  display: DisplayObject,
  showing: Showing,
): void {
  if (
    display instanceof MovieClip &&
    display.object &&
    extendsClass(display.object.$traits.cls, "flash.display::MovieClip") &&
    gotoFrame(s, display, 1, true) &&
    (display.library.version ?? 10) > 9
  ) {
    if (showing.made) {
      button.firstScripts = true;
      showing.made = false;
    }

    // The display list is walked for scripts only where something has moved since that a pass
    // of them reads: not for clips on their first frames.
    showing.settled = cycle(s, button, showing.settled);
  }

  if (display instanceof Container && display.kind !== BUTTON) {
    const children = display.children;
    const count = children.length;
    for (let i = 0; i < count; i++) {
      if (i >= children.length) {
        throw s.rt.error("RangeError", 2006);
      }

      playAgain(s, button, children[i], showing);
    }
  }
}
