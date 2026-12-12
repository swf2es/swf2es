import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument } from "../../display/InteractiveObject.js";
import { lockElementFormat } from "./ElementFormat.js";

type Value = avm2.Value;

const rotations = ["rotate0", "rotate90", "rotate180", "rotate270"];

export function invalidateText(group: avm2.AsObject): void {
  for (let o = group; o; o = o.$group) {
    o.$groupText = undefined;
    o.$groupRaw = undefined;
    o.$groupLength = undefined;
  }
}

// Even a graphic allocated without running its constructor occupies one
// character in rawText, regardless of its current display object.
function leaf(element: avm2.AsObject, raw: boolean): string | null {
  if (element.$contentText !== undefined) {
    return element.$contentText;
  }

  if (element.$traits.name === "flash.text.engine::GraphicElement") {
    return raw ? "\ufdef" : "";
  }

  return null;
}

type Part = string | null | number;

/** Graphics contribute only to rawText. Until a nonempty string has been
 * seen, AIR takes even the distinction between null and "" from the last
 * element. Walk nested groups without recursing on the JavaScript stack. */
function content(element: avm2.AsObject, key: "$groupText" | "$groupRaw"): string | null;
function content(element: avm2.AsObject, key: "$groupLength"): number;
function content(element: avm2.AsObject, key: "$groupText" | "$groupRaw" | "$groupLength"): Part {
  const raw = key !== "$groupText";
  if (element[key] !== undefined) {
    return element[key];
  }

  const empty = key === "$groupLength" ? 0 : null;
  let text: Part = empty;
  let group = element;
  let index = 0;
  let parents: avm2.Value[] | undefined;
  let views: Map<avm2.AsObject, Part> | undefined;
  let shared = false;
  for (;;) {
    let part: Part;
    if (index === group.$elements.length) {
      // Ungrouping leaves the detached group readable, but edits to its
      // children notify their new parent. Reuse this view only in this walk.
      if (shared) {
        views ??= new Map();
        views.set(group, text);
      } else {
        group[key] = text;
      }

      if (!parents?.length) {
        return text;
      }

      part = text;
      shared = parents.pop() || shared;
      text = parents.pop();
      index = parents.pop();
      group = parents.pop();
    } else {
      const child = group.$elements[index++];
      shared ||= child.$group !== group;
      if (!child.$elements?.length) {
        part = leaf(child, raw);
      } else if (child[key] !== undefined) {
        part = child[key];
      } else if (views?.has(child)) {
        shared = true;
        part = views.get(child) ?? null;
      } else {
        parents ??= [];
        parents.push(group, index, text, shared);
        group = child;
        index = 0;
        text = empty;
        shared = false;
        continue;
      }
    }

    if (typeof text === "number") {
      // Character indices are signed ints. A shared subtree can span more
      // than that without ever needing a JavaScript string of that length.
      const length = typeof part === "number" ? part : (part?.length ?? 0);
      text = Math.min(0x80000000, text + length);
    } else {
      text = text ? text + (part ?? "") : part;
    }
  }
}

export function contentLength(element: avm2.AsObject): number {
  return element.$elements?.length
    ? content(element, "$groupLength")
    : (leaf(element, true)?.length ?? 0);
}

export function contentElementNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class ContentElementNatives {
    declare $elements?: avm2.AsObject[];
    declare $contentFormat: avm2.AsObject;
    declare $eventMirror: avm2.AsObject;
    declare $textRotation: string;
    declare $group: avm2.AsObject;

    get textBlock(): null {
      return null;
    }

    get textBlockBeginIndex(): number {
      return -1;
    }

    get groupElement(): Value {
      return this.$group ?? null;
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
      return this.$elements?.length ? content(this, "$groupRaw") : leaf(this, true);
    }

    get text(): string | null {
      return this.$elements?.length ? content(this, "$groupText") : leaf(this, false);
    }
  }

  class TextElementNatives {
    declare $contentText: string | null;
    declare $group: avm2.AsObject;

    set text(value: string | null) {
      this.$contentText = value;
      if (this.$group) {
        invalidateText(this.$group);
      }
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

      invalidateText(this.$group);
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::ContentElement", ContentElementNatives);
  avm2.registerNativeClass(natives, "flash.text.engine::TextElement", TextElementNatives);
  return natives;
}
