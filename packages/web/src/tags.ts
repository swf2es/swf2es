// The tags in a page that the player is for: its own, and Flash's <object>
// and <embed>, now and as the page adds them; and what those tell.
//
// This file imports nothing, so that the browser build's one script
// (packages/swf2es/src/polyfill.ts) can tell whether a page needs the
// player before it loads any of it, and so that the browser extension's
// script for every page (apps/extension) stays small.

/** The element's tag name. */
export const TAG = "swf2es-player";

/** The types a SWF is served and embedded as. */
export const FLASH_TYPES: ReadonlySet<string> = new Set([
  "application/x-shockwave-flash",
  "application/futuresplash",
  "application/vnd.adobe.flash.movie",
]);
const FLASH_CLASSID = "clsid:d27cdb6e-ae6d-11cf-96b8-444553540000";

const isSwfUrl = (url: string | null) => /\.swf$/i.test((url ?? "").replace(/[?#].*$/s, ""));

/** The parameters the element takes, by their lower-case names in a tag. */
export const CARRIED = [
  "flashvars",
  "wmode",
  "scale",
  "salign",
  "base",
  "allowscriptaccess",
  "allownetworking",
  "allowcapture",
  "allowfullscreen",
  "allowfullscreeninteractive",
  "quality",
  "bgcolor",
  "menu",
];

/** Attributes the element keeps as they were, for the page's styles and scripts. */
export const KEPT = ["id", "name", "class", "style", "title", "width", "height", "align"];

/** The <param>s directly in an <object>, by lower-case name. */
export function params(object: Element): Map<string, string> {
  const found = new Map<string, string>();
  for (const child of object.children) {
    const name = child.getAttribute("name")?.toLowerCase();
    if (child.localName === "param" && name && !found.has(name)) {
      found.set(name, child.getAttribute("value") ?? "");
    }
  }

  return found;
}

/** Whether `element` is a Flash <object> or <embed>: by its type, its ActiveX class, or a .swf for its movie. */
export function isFlash(element: Element): boolean {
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
    isSwfUrl(p.get("movie") ?? p.get("src") ?? null)
  );
}

/** Whether `element` is a Flash tag, and no fallback inside another, which goes with that one. */
export function isOutermostFlash(element: Element): boolean {
  const outer = element.parentElement?.closest("object, embed");
  return isFlash(element) && !(outer && isFlash(outer));
}

/**
 * What a Flash tag and the Flash tags nested in it as fallbacks tell, the
 * outer first, as attributes of the element: an IE <object> with <param>s
 * often wraps an <embed> with the same as attributes, or with what the
 * <object> left out.
 */
export function flashAttributes(outer: Element): Map<string, string> {
  return attributesOf([outer, ...outer.querySelectorAll("object, embed")].filter(isFlash));
}

/**
 * What `tags` tell, the first to tell something winning. A tag whose name
 * ends in "embed" tells it by attributes, any other by <param>s too:
 * Ruffle's <ruffle-embed> and <ruffle-object> are read as what they stand for.
 */
export function attributesOf(tags: Iterable<Element>): Map<string, string> {
  const attributes = new Map<string, string>();
  const set = (name: string, value: string | null | undefined) => {
    if (value !== null && value !== undefined && !attributes.has(name)) {
      attributes.set(name, value);
    }
  };
  for (const tag of tags) {
    const embed = /embed(-\d+)?$/.test(tag.localName);
    const p = embed ? new Map<string, string>() : params(tag);
    const at = (name: string) => tag.getAttribute(name);
    set("src", embed ? at("src") : (p.get("movie") ?? p.get("src") ?? at("data")));
    for (const name of CARRIED) {
      set(name, p.get(name) ?? at(name));
    }

    for (const name of KEPT) {
      set(name, at(name));
    }
  }

  return attributes;
}

/**
 * "550" is pixels, as a tag's width is; "100%" and other CSS lengths are
 * themselves. Strings containing rule or declaration separators are rejected.
 */
export function cssLength(value: string | null): string | null {
  if (value === null) {
    return null;
  }

  const trimmed = value.trim();
  if (trimmed === "" || /[;{}\r\n\0]/.test(trimmed)) {
    return null;
  }

  return /^\d+(\.\d+)?$/.test(trimmed) ? `${Number(trimmed)}px` : trimmed;
}

/** By its type rather than its class: `root` may be another window's document. */
const isElement = (node: Node | null): node is Element => node?.nodeType === 1;

/**
 * Tells `listener` of each element the page adds under `root` from now on,
 * its descendants with it, and of each whose attributes may have made it
 * Flash's since, or are among `others`, until the returned function is
 * called.
 */
export function watchTags(
  root: Node,
  listener: (tag: Element) => void,
  others: string[] = [],
): () => void {
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      // A tag added, or one made Flash after it was added, its src or type set by a script.
      const added = mutation.type === "attributes" ? [mutation.target] : mutation.addedNodes;
      for (const node of added) {
        // A <param>'s tag is its <object>.
        const tag = isElement(node) && node.localName === "param" ? node.parentElement : node;
        if (isElement(tag) && tag.isConnected) {
          listener(tag);
        }
      }
    }
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src", "type", "data", "classid", "value", ...others],
  });
  return () => observer.disconnect();
}
