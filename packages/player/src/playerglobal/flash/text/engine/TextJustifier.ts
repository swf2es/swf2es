import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";

const lines = ["unjustified", "allButLast", "allIncludingLast", "allButMandatoryBreak"];
const styles = ["pushInKinsoku", "pushOutOnly", "prioritizeLeastAdjustment"];

export function textJustifierNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  function choice(name: string, value: string | null, legal: string[]): string {
    if (value === null) {
      throw s.rt.error("TypeError", 2007, name);
    }

    if (!legal.includes(value)) {
      throw s.rt.error("ArgumentError", 2008, name);
    }

    return value;
  }

  class TextJustifierNatives {
    declare $locale: string;
    declare $lineJustification: string;

    get locale(): string {
      return this.$locale ?? "en";
    }

    "flash.text.engine:TextJustifier::setLocale"(value: string | null): void {
      if (value === null) {
        throw s.rt.error("TypeError", 2007, "locale");
      }

      if (value.length < 2) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$locale = value;
    }

    get lineJustification(): string {
      return this.$lineJustification ?? "unjustified";
    }

    set lineJustification(value: string | null) {
      this.$lineJustification = choice("lineJustification", value, lines);
    }
  }

  class SpaceJustifierNatives {
    declare $letterSpacing: boolean;
    declare $minimumSpacing: number;
    declare $optimumSpacing: number;
    declare $maximumSpacing: number;

    // The source range need not contain the default optimum of 1. Copy all
    // three limits together so intermediate states never trigger validation.
    "flash.text.engine:SpaceJustifier::cloneSpacing"(source: SpaceJustifierNatives): void {
      this.$minimumSpacing = source.$minimumSpacing;
      this.$optimumSpacing = source.$optimumSpacing;
      this.$maximumSpacing = source.$maximumSpacing;
    }

    get letterSpacing(): boolean {
      return this.$letterSpacing ?? false;
    }

    set letterSpacing(value: boolean) {
      this.$letterSpacing = value;
    }

    get minimumSpacing(): number {
      return this.$minimumSpacing ?? 0.5;
    }

    set minimumSpacing(value: number) {
      if (value < 0 || value > (this.$optimumSpacing ?? 1)) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$minimumSpacing = value;
    }

    get optimumSpacing(): number {
      return this.$optimumSpacing ?? 1;
    }

    set optimumSpacing(value: number) {
      if (value < (this.$minimumSpacing ?? 0.5) || value > (this.$maximumSpacing ?? 1.5)) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$optimumSpacing = value;
    }

    get maximumSpacing(): number {
      return this.$maximumSpacing ?? 1.5;
    }

    set maximumSpacing(value: number) {
      if (value < (this.$optimumSpacing ?? 1)) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$maximumSpacing = value;
    }
  }

  class EastAsianJustifierNatives {
    declare $style: string;
    declare $trailingSpaces: boolean;

    get justificationStyle(): string {
      return this.$style ?? "pushInKinsoku";
    }

    set justificationStyle(value: string | null) {
      this.$style = choice("justificationStyle", value, styles);
    }

    get composeTrailingIdeographicSpaces(): boolean {
      return this.$trailingSpaces ?? false;
    }

    set composeTrailingIdeographicSpaces(value: boolean) {
      this.$trailingSpaces = value;
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::TextJustifier", TextJustifierNatives);
  avm2.registerNativeClass(natives, "flash.text.engine::SpaceJustifier", SpaceJustifierNatives);
  avm2.registerNativeClass(
    natives,
    "flash.text.engine::EastAsianJustifier",
    EastAsianJustifierNatives,
  );
  return natives;
}
