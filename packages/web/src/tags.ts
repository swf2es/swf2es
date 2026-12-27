// The tags in a page that the player is for: its own, and Flash's <object>
// and <embed>, now and as the page adds them.
//
// This file imports nothing, so that the browser build's one script
// (packages/swf2es/src/polyfill.ts) can tell whether a page needs the
// player before it loads any of it.

/** The element's tag name. */
export const TAG = "swf2es-player";

const FLASH_TYPES = new Set([
  "application/x-shockwave-flash",
  "application/futuresplash",
  "application/vnd.adobe.flash.movie",
]);
const FLASH_CLASSID = "clsid:d27cdb6e-ae6d-11cf-96b8-444553540000";

const isSwfUrl = (url: string | null) => /\.swf$/i.test((url ?? "").replace(/[?#].*$/s, ""));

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

/** By its type rather than its class: `root` may be another window's document. */
const isElement = (node: Node | null): node is Element => node?.nodeType === 1;

/**
 * Tells `listener` of each element the page adds under `root` from now on,
 * its descendants with it, and of each whose attributes may have made it
 * Flash's since, until the returned function is called.
 */
export function watchTags(root: Node, listener: (tag: Element) => void): () => void {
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
    attributeFilter: ["src", "type", "data", "classid", "value"],
  });
  return () => observer.disconnect();
}
