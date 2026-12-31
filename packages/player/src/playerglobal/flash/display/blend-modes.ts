// The blend-mode names display objects and BitmapData draws take.
import type { avm2 } from "@swf2es/runtime";
import { BLEND_MODES } from "../../../display/displayobject.js";
import type { Scripting } from "../../../scripting.js";

type Value = avm2.Value;

/** The blend modes Flash accepts; another is ArgumentError #2008. A tag names all but a shader's. */
const ACCEPTED: ReadonlySet<string> = new Set([...BLEND_MODES, "shader"]);

/** The same blend-mode names on display objects and BitmapData draws. */
export function blendModeOf(s: Scripting, v: Value): string {
  if (v === null || v === undefined) {
    throw s.rt.error("TypeError", 2007, "blendMode");
  }

  const mode = s.rt.toString(v);
  if (!ACCEPTED.has(mode)) {
    throw s.rt.error("ArgumentError", 2008, "blendMode");
  }

  return mode;
}
