// flash.display.SimpleButton: a button's four states and its flags, on the
// player's ButtonObject. The state it shows is the up one until the pointer
// moves it (input/pointer.ts); a state set while shown takes its place at once.
import { avm2 } from "@swf2es/runtime";
import { type ButtonObject, type ButtonState, pickWork } from "../../../display/display.js";
import type { Scripting } from "../../../scripting.js";
import { mixerTransform, setMixerTransform } from "../media/Sound.js";
import { displayOf } from "./DisplayObject.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

/** The ButtonObject a SimpleButton is the face of. */
function buttonOf(o: AsObject): ButtonObject {
  return displayOf(o) as ButtonObject;
}

export function simpleButtonNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  const get = (o: AsObject, state: ButtonState | "hitTest"): Value => {
    const b = buttonOf(o);
    const d = state === "hitTest" ? b.hitTestState : b.stateObject(state);
    return d?.object ?? null;
  };
  const set = (o: AsObject, state: ButtonState | "hitTest", v: Value): void => {
    const b = buttonOf(o);
    const d = v === null || v === undefined ? null : displayOf(v);
    const old = state === "hitTest" ? b.hitTestState : b.stateObject(state);
    // A state is the button's own: out of the container it was in, unheard where it is not
    // shown (`button-state-set`). One that holds the button stays where it is: it cannot be the
    // button's child (show).
    const shown = state === b.state;
    if (!shown && d?.parent && d.parent !== b && !d.encloses(b)) {
      d.parent.removeChild(d);
    }

    switch (state) {
      case "up":
        b.upState = d;
        break;
      case "over":
        b.overState = d;
        break;
      case "down":
        b.downState = d;
        break;
      default:
        b.hitTestState = d;
    }

    if (shown) {
      s.showState(b);
    } else {
      b.show();
      // One that is no state any more plays on, as what a script took off a list does.
      if (old !== null && old.parent === null && !b.holds(old)) {
        s.lifecycle.orphan(old);
      }
    }

    // adl reports #2150 as an error nothing caught, from the setter of the state the button
    // shows, and the script goes on with the state set (`button-cycle`).
    if (shown && d?.encloses(b)) {
      s.reportUncaught(s.rt.error("ArgumentError", 2150));
    }
  };

  class SimpleButtonNatives {
    "flash.display:SimpleButton::_updateButton"(): void {
      buttonOf(this).show();
    }

    get upState(): Value {
      return get(this, "up");
    }

    set upState(v: Value) {
      set(this, "up", v);
    }

    get overState(): Value {
      return get(this, "over");
    }

    set overState(v: Value) {
      set(this, "over", v);
    }

    get downState(): Value {
      return get(this, "down");
    }

    set downState(v: Value) {
      set(this, "down", v);
    }

    get hitTestState(): Value {
      return get(this, "hitTest");
    }

    set hitTestState(v: Value) {
      set(this, "hitTest", v);
    }

    get enabled(): boolean {
      return buttonOf(this).enabled;
    }

    set enabled(v: Value) {
      buttonOf(this).enabled = !!v;
      pickWork.changes++;
    }

    get useHandCursor(): boolean {
      return buttonOf(this).useHandCursor;
    }

    set useHandCursor(v: Value) {
      buttonOf(this).useHandCursor = !!v;
    }

    get trackAsMenu(): boolean {
      return buttonOf(this).trackAsMenu;
    }

    set trackAsMenu(v: Value) {
      buttonOf(this).trackAsMenu = !!v;
    }

    // SoundMixer's, as Flash has it, not the button's own (the sound-mixer case).
    get soundTransform(): Value {
      return mixerTransform(s);
    }

    set soundTransform(v: Value) {
      setMixerTransform(s, v);
    }
  }

  avm2.registerNativeClass(natives, "flash.display::SimpleButton", SimpleButtonNatives);
  return natives;
}
