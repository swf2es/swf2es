// Reads Flash tags: which elements are Flash, and what they tell the player.
// isFlash, params and flashAttributes follow @swf2es/web's replace.ts, whose package exports only
// whole players, too much to load into every page. If it comes to export its reading of a tag, use
// that instead.

const FLASH_TYPES = new Set([
  "application/x-shockwave-flash",
  "application/futuresplash",
  "application/vnd.adobe.flash.movie",
]);
const FLASH_CLASSID = "clsid:d27cdb6e-ae6d-11cf-96b8-444553540000";

/** What the player takes, by its lower-case name in a tag. */
const CARRIED = [
  "flashvars",
  "wmode",
  "scale",
  "salign",
  "base",
  "allowfullscreen",
  "allowfullscreeninteractive",
  "quality",
  "bgcolor",
  "menu",
];

/** What the page's styles and scripts find an element by, and its size. */
export const KEPT = ["id", "name", "class", "style", "title", "width", "height", "align"];

/** Where src/page/ruffle.ts notes what Ruffle was asked to play. */
export const RUFFLE_MARK = "data-swf2es-ruffle";

export type Attributes = Map<string, string>;

const isSwfUrl = (url: string | null | undefined) =>
  /\.swf$/i.test((url ?? "").replace(/[?#].*$/s, ""));

function params(object: Element): Attributes {
  const found: Attributes = new Map();
  for (const child of object.children) {
    const name = child.getAttribute("name")?.toLowerCase();
    if (child.localName === "param" && name && !found.has(name)) {
      found.set(name, child.getAttribute("value") ?? "");
    }
  }

  return found;
}

function isFlash(element: Element): boolean {
  const type = element.getAttribute("type")?.toLowerCase().trim() ?? "";
  if (element.localName === "embed") {
    return FLASH_TYPES.has(type) || isSwfUrl(element.getAttribute("src"));
  }

  if (element.localName !== "object") {
    return false;
  }

  const p = params(element);
  return (
    FLASH_TYPES.has(type) ||
    element.getAttribute("classid")?.toLowerCase().trim() === FLASH_CLASSID ||
    isSwfUrl(element.getAttribute("data")) ||
    isSwfUrl(p.get("movie") ?? p.get("src"))
  );
}

/** What `tags` tell, the first to tell something winning. */
function read(tags: Element[]): Attributes {
  const attributes: Attributes = new Map();
  const set = (name: string, value: string | null | undefined) => {
    if (value !== null && value !== undefined && !attributes.has(name)) {
      attributes.set(name, value);
    }
  };
  for (const tag of tags) {
    const p = params(tag);
    set(
      "src",
      tag.getAttribute("src") ?? p.get("movie") ?? p.get("src") ?? tag.getAttribute("data"),
    );
    for (const name of CARRIED) {
      set(name, p.get(name) ?? tag.getAttribute(name));
    }

    for (const name of KEPT) {
      set(name, tag.getAttribute(name));
    }
  }

  return attributes;
}

/**
 * What a page's own Flash tag tells, with the Flash tags nested in it as fallbacks; null for an
 * element that is not one, or that goes with the Flash tag around it.
 */
export function flashTag(element: Element): Attributes | null {
  const outer = element.parentElement?.closest("object, embed");
  if (!isFlash(element) || (outer && isFlash(outer))) {
    return null;
  }

  return read([element, ...element.querySelectorAll("object, embed")].filter(isFlash));
}

/** What an element of Ruffle's plays; null for another element, or a player still without a movie. */
export function rufflePlayer(element: Element): Attributes | null {
  if (!/^ruffle-(player|embed|object)(-\d+)?$/.test(element.localName)) {
    return null;
  }

  const attributes = read([element]);
  const mark = element.getAttribute(RUFFLE_MARK);
  if (mark !== null) {
    try {
      for (const [name, value] of Object.entries(JSON.parse(mark))) {
        attributes.set(name, String(value));
      }
    } catch {
      // Not our script's: the page can write the attribute too.
    }
  }

  return attributes;
}
