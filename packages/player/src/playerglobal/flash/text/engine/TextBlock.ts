import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument, coerceInstance } from "../../display/InteractiveObject.js";
import { contentLength } from "./ContentElement.js";
import { baselines, engineString, rotations } from "./values.js";

type Value = avm2.Value;

export function textBlockNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  let tabVector: avm2.AsObject;

  class TextBlockNatives {
    declare $content: avm2.AsObject;
    declare $font: avm2.AsObject;
    declare $fontSize: number;
    declare $baseline: string;
    declare $bidi: number;
    declare $nonLinear: boolean;
    declare $rotation: string;
    declare $justifier: avm2.AsObject;
    declare $tabs: avm2.AsObject[] | null;

    get content(): Value {
      return this.$content ?? null;
    }

    set content(value: Value) {
      const element = coerceArgument(s, value, "flash.text.engine::ContentElement");
      if (element?.$group) {
        throw s.rt.error("ArgumentError", 2004);
      }

      // AIR allows two blocks to retain the same root. The element's back
      // pointer follows the last setter, including a clear of either block.
      if (this.$content) {
        this.$content.$textBlock = null;
      }

      this.$content = element;
      if (element) {
        element.$textBlock = this;
      }
    }

    get baselineFontDescription(): Value {
      return this.$font ?? null;
    }

    set baselineFontDescription(value: Value) {
      this.$font = coerceArgument(s, value, "flash.text.engine::FontDescription");
    }

    get baselineFontSize(): number {
      return this.$fontSize ?? 12;
    }

    set baselineFontSize(value: number) {
      if (value < 0) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$fontSize = value;
    }

    get baselineZero(): string {
      return this.$baseline ?? "roman";
    }

    set baselineZero(value: string | null) {
      this.$baseline = engineString(s, "baselineZero", value, baselines);
    }

    get bidiLevel(): number {
      return this.$bidi ?? 0;
    }

    set bidiLevel(value: number) {
      if (value < 0) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$bidi = value;
    }

    get applyNonLinearFontScaling(): boolean {
      return this.$nonLinear ?? true;
    }

    set applyNonLinearFontScaling(value: boolean) {
      this.$nonLinear = value;
    }

    get lineRotation(): string {
      return this.$rotation ?? "rotate0";
    }

    set lineRotation(value: string | null) {
      this.$rotation = engineString(s, "lineRotation", value, rotations);
    }

    "flash.text.engine:TextBlock::getTextJustifier"(): Value {
      return this.$justifier ?? null;
    }

    "flash.text.engine:TextBlock::setTextJustifier"(value: Value): void {
      if (value == null) {
        throw s.rt.error("TypeError", 2007, "textJustifier");
      }

      if (
        !s.rt.isInstance(value, s.rt.classNamed("flash.text.engine::SpaceJustifier")) &&
        !s.rt.isInstance(value, s.rt.classNamed("flash.text.engine::EastAsianJustifier"))
      ) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$justifier = value;
    }

    "flash.text.engine:TextBlock::getTabStops"(): Value {
      if (!this.$tabs) {
        return null;
      }

      // The vector belongs to the caller but each TabStop is shared.
      const copy = tabVector.$it.instance();
      copy.$a = this.$tabs.slice();
      copy.$fixed = false;
      return copy;
    }

    "flash.text.engine:TextBlock::setTabStops"(value: Value): void {
      if (value == null) {
        this.$tabs = null;
        return;
      }

      tabVector ??= s.rt.applyType(s.rt.classNamed("__AS3__.vec::Vector"), [
        s.rt.classNamed("flash.text.engine::TabStop"),
      ]);
      const stops = coerceInstance(s, value, tabVector).$a;
      let previous = 0;
      for (const stop of stops) {
        const position = stop.$tabStop?.position ?? 0;
        if (!(position >= previous)) {
          throw s.rt.error("ArgumentError", 2004);
        }

        previous = position;
      }

      this.$tabs = stops.slice();
    }

    // Before the first line has been composed, there is no line list.
    get firstLine(): null {
      return null;
    }

    get firstInvalidLine(): null {
      return null;
    }

    get lastLine(): null {
      return null;
    }

    get textLineCreationResult(): null {
      return null;
    }

    getTextLineAtCharIndex(index: number): null {
      if (this.$content && (index < 0 || index >= contentLength(this.$content))) {
        throw s.rt.error("RangeError", 2006);
      }

      return null;
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::TextBlock", TextBlockNatives);
  return natives;
}
