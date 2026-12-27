// flash.display.InteractiveObject: what it keeps about input, kept as
// fields with Flash's defaults until input reaches the player.
import { avm2 } from "@swf2es/runtime";
import { pickWork } from "../../../display/display.js";
import { tabEnabledDefault } from "../../../input/keyboard.js";
import type { Scripting } from "../../../scripting.js";
import { displayOf } from "./DisplayObject.js";

type Value = avm2.Value;

export function interactiveObjectNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class InteractiveObjectNatives {
    declare $tabEnabled: boolean | undefined;
    declare $tabIndex: number | undefined;
    declare $focusRect: boolean | null | undefined;
    declare $mouseEnabled: boolean | undefined;
    declare $doubleClickEnabled: boolean | undefined;
    declare $accessibility: Value;
    declare $softKeyboardArea: Value;
    declare $needsSoftKeyboard: boolean | undefined;
    declare $contextMenu: Value;

    get tabEnabled(): boolean {
      return this.$tabEnabled ?? tabEnabledDefault(displayOf(this as unknown as avm2.AsObject));
    }

    set tabEnabled(v: Value) {
      this.$tabEnabled = !!v;
    }

    get tabIndex(): number {
      return this.$tabIndex ?? -1;
    }

    set tabIndex(v: Value) {
      const index = Number(v) | 0;
      // -1, none, is no error, whatever the message says (Flash Player 32).
      if (index < -1) {
        throw s.rt.error("RangeError", 2027, "tabIndex", index);
      }

      this.$tabIndex = index;
    }

    get focusRect(): boolean | null {
      return this.$focusRect ?? null;
    }

    /** Null for the stage's; of anything else, only true is true, not 1 nor "true". */
    set focusRect(v: Value) {
      this.$focusRect = v === null || v === undefined ? null : v === true;
    }

    get mouseEnabled(): boolean {
      return this.$mouseEnabled ?? true;
    }

    set mouseEnabled(v: Value) {
      this.$mouseEnabled = !!v;
      pickWork.changes++;
    }

    get doubleClickEnabled(): boolean {
      return this.$doubleClickEnabled ?? false;
    }

    set doubleClickEnabled(v: Value) {
      this.$doubleClickEnabled = !!v;
    }

    get accessibilityImplementation(): Value {
      return this.$accessibility ?? null;
    }

    set accessibilityImplementation(v: Value) {
      this.$accessibility = v;
    }

    get softKeyboardInputAreaOfInterest(): Value {
      return this.$softKeyboardArea ?? null;
    }

    set softKeyboardInputAreaOfInterest(v: Value) {
      this.$softKeyboardArea = v;
    }

    get needsSoftKeyboard(): boolean {
      return this.$needsSoftKeyboard ?? false;
    }

    set needsSoftKeyboard(v: Value) {
      this.$needsSoftKeyboard = !!v;
    }

    /** Read when the host opens the SWF's context menu. */
    get contextMenu(): Value {
      return this.$contextMenu ?? null;
    }

    set contextMenu(v: Value) {
      this.$contextMenu = v;
    }

    requestSoftKeyboard(): boolean {
      return false;
    }
  }

  avm2.registerNativeClass(natives, "flash.display::InteractiveObject", InteractiveObjectNatives);
  return natives;
}
