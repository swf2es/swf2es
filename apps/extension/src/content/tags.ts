// What an element in the page has for a player: a Flash tag's by @swf2es/web's reading, and that
// of Ruffle's elements beside it.
import { attributesOf, CARRIED, flashAttributes, isOutermostFlash } from "@swf2es/web/tags";

/** Where src/page/ruffle.ts notes what Ruffle was asked to play. */
export const RUFFLE_MARK = "data-swf2es-ruffle";

export type Attributes = Map<string, string>;

/** What a page's own Flash tag tells; null for an element that is none, or goes with the one around it. */
export function flashTag(element: Element): Attributes | null {
  return isOutermostFlash(element) ? flashAttributes(element) : null;
}

/** What an element of Ruffle's plays; null for another element, or a player still without a SWF. */
export function rufflePlayer(element: Element): Attributes | null {
  if (!/^ruffle-(player|embed|object)(-\d+)?$/.test(element.localName)) {
    return null;
  }

  const attributes = attributesOf([element]);
  const mark = element.getAttribute(RUFFLE_MARK);
  if (mark !== null) {
    try {
      const noted: Record<string, unknown> = JSON.parse(mark);
      for (const name of ["src", ...CARRIED]) {
        if (Object.hasOwn(noted, name)) {
          attributes.set(name, String(noted[name]));
        }
      }
    } catch {
      // Not our script's: the page can write the attribute too.
    }
  }

  return attributes;
}
