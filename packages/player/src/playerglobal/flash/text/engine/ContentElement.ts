import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument } from "../../display/InteractiveObject.js";
import { lockElementFormat } from "./ElementFormat.js";

type Value = avm2.Value;

const rotations = ["rotate0", "rotate90", "rotate180", "rotate270"];

export function contentElementNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class ContentElementNatives {
    declare $contentFormat: avm2.AsObject;
    declare $eventMirror: avm2.AsObject;
    declare $textRotation: string;
    declare $contentText: string | null;

    get textBlock(): null {
      return null;
    }

    get textBlockBeginIndex(): number {
      return -1;
    }

    get groupElement(): null {
      return null;
    }

    get elementFormat(): Value {
      return this.$contentFormat ?? null;
    }

    set elementFormat(value: Value) {
      const format = coerceArgument(s, value, "flash.text.engine::ElementFormat");
      if (format !== null) {
        lockElementFormat(format);
      }

      this.$contentFormat = format;
    }

    get eventMirror(): Value {
      return this.$eventMirror ?? null;
    }

    set eventMirror(value: Value) {
      this.$eventMirror = coerceArgument(s, value, "flash.events::EventDispatcher");
    }

    get textRotation(): string {
      return this.$textRotation ?? "rotate0";
    }

    set textRotation(value: string | null) {
      if (value === null) {
        throw s.rt.error("TypeError", 2007, "textRotation");
      }

      if (!rotations.includes(value)) {
        throw s.rt.error("ArgumentError", 2008, "textRotation");
      }

      this.$textRotation = value;
    }

    get rawText(): string | null {
      return this.$contentText ?? null;
    }

    get text(): string | null {
      return this.$contentText ?? null;
    }
  }

  class TextElementNatives {
    declare $contentText: string | null;

    set text(value: string | null) {
      this.$contentText = value;
    }

    replaceText(begin: number, end: number, replacement: string | null): void {
      const text = this.$contentText ?? null;
      const length = text?.length ?? 0;
      if (begin < 0 || begin > length || end < 0 || end > length) {
        throw s.rt.error("RangeError", 2006);
      }

      // AIR keeps both slices even when the end precedes the beginning.
      if (text === null) {
        this.$contentText = replacement;
      } else {
        this.$contentText = text.slice(0, begin) + (replacement ?? "") + text.slice(end);
      }
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::ContentElement", ContentElementNatives);
  avm2.registerNativeClass(natives, "flash.text.engine::TextElement", TextElementNatives);
  return natives;
}
