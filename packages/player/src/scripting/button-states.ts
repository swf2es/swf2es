// The state a SimpleButton shows, as scripts hear of it. To Flash it is a
// child the button puts on the display list and takes off again: ADDED and
// ADDED_TO_STAGE, REMOVED and REMOVED_FROM_STAGE, though its `parent` is
// null. And for each clip in it a frame's phases run at once, but the
// timelines' advance, as after a goto. A state it does not show comes and
// goes unheard (`button-states`, `button-state-set`). So it is as the
// button is made, as a script sets the state and as the pointer changes
// it (PointerInput.buttonState); AVM1's buttons tell nothing.
import {
  BUTTON,
  type ButtonObject,
  Container,
  type DisplayObject,
  MovieClip,
} from "../display/display.js";
import type { Scripting } from "../scripting.js";
import { extendsClass } from "./construct.js";
import { cycle } from "./frame.js";

/**
 * Have `button` show the state it is in: the one it showed is told that it
 * goes, then the new one that it leaves what holds it, and that it comes,
 * though the two be one, and each clip in it has its frame. `made`, the
 * button's states are new, and their first scripts run up, over, down, hit.
 */
export function showState(s: Scripting, button: ButtonObject, made = false): void {
  const old = button.shown;
  if (old !== null) {
    s.lifecycle.hiding(old, button.holds(old));
    button.hide();
  }

  const state = button.stateObject(button.state);
  // One that holds the button cannot be its child (ButtonObject.show).
  if (state === null || state.encloses(button)) {
    return;
  }

  if (state.parent !== null && state.parent !== button) {
    s.lifecycle.remove(state);
  }

  button.show();
  s.lifecycle.added(state);

  const frames = clipsIn(state);
  if (made && frames > 0) {
    button.firstScripts = true;
  }

  // Its clips' scripts all run in the first, and the display list is walked again only where
  // something has moved since that a pass of frame scripts reads.
  let settled = -1;
  for (let i = 0; i < frames; i++) {
    settled = cycle(s, button, settled);
  }
}

/**
 * The clips at and under `display` that have a frame run for them:
 * MovieClips to scripts, no Sprite of several frames, after version 9, and
 * none under another button (`button-state-frames`).
 */
function clipsIn(display: DisplayObject): number {
  let count = 0;
  if (
    display instanceof MovieClip &&
    (display.library.version ?? 10) > 9 &&
    display.object &&
    extendsClass(display.object.$traits.cls, "flash.display::MovieClip")
  ) {
    count++;
  }

  if (display instanceof Container && display.kind !== BUTTON) {
    const children = display.children;
    for (let i = 0; i < children.length; i++) {
      count += clipsIn(children[i]);
    }
  }

  return count;
}
