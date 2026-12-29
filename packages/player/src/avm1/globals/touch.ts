// When a script's setting a property of a display object keeps the timeline
// from moving it, as Flash Player 32 has it (docs/avm1.md).
import type { DisplayObject } from "../../display/display.js";

/** What tells the SWF a display object is of. */
export interface SwfHost {
  swfOf(d: DisplayObject): { readonly version: number };
}

/**
 * A script set of `d` what Flash Player 8 brought: its blend mode, filters,
 * cacheAsBitmap, scrollRect, opaque background, or its transform's matrix or
 * colours. The timeline moves it on where the SWF it is of, or the one loaded
 * into it, is of a version before 9, whoever's code set it.
 */
export function touchFrom9(host: SwfHost, d: DisplayObject): void {
  if (host.swfOf(d).version >= 9) {
    d.touch();
  }
}
