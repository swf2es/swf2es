// A page's Flash tags, <object> and <embed>, swapped for <swf2es-player>
// with what they told Flash: the movie, its FlashVars, how it is shown
// and scripted, its size, and the id and name the page's scripts find it by.
import { defineElement, type Swf2esPlayerElement } from "./element.js";
import { installFlashPlugin } from "./plugin.js";
import { isFlash, params, TAG, watchTags } from "./tags.js";

export { isFlash } from "./tags.js";

/** What replaceFlash and watchFlash do besides swapping the tags. */
export interface ReplaceOptions {
  /**
   * Whether navigator lists Flash Player's plug-in (installFlashPlugin),
   * for the page's scripts that look for it before they write a Flash
   * tag: true by default for watchFlash, which swaps the tags they write;
   * false for replaceFlash, which swaps only the tags there now, so that
   * a page's later look for Flash does not write tags nothing swaps.
   */
  plugin?: boolean;
}

/** The parameters the element takes, by their lower-case names in a tag. */
const CARRIED = [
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
const KEPT = ["id", "name", "class", "style", "title", "width", "height", "align"];

/**
 * What a Flash tag and the Flash tags nested in it as fallbacks tell, the
 * outer first, as attributes of the element: an IE <object> with <param>s
 * often wraps an <embed> with the same as attributes, or with what the
 * <object> left out.
 */
export function flashAttributes(outer: Element): Map<string, string> {
  const attributes = new Map<string, string>();
  const set = (name: string, value: string | null | undefined) => {
    if (value !== null && value !== undefined && !attributes.has(name)) {
      attributes.set(name, value);
    }
  };
  const tags = [outer, ...outer.querySelectorAll("object, embed")].filter(isFlash);
  for (const tag of tags) {
    const p = tag.localName === "object" ? params(tag) : new Map<string, string>();
    const at = (name: string) => tag.getAttribute(name);
    set(
      "src",
      tag.localName === "embed" ? at("src") : (p.get("movie") ?? p.get("src") ?? at("data")),
    );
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
 * Swap each Flash <object> and <embed> under `root` for a <swf2es-player>
 * carrying its parameters, in its place: the outermost of nested ones, its
 * fallbacks going with it, and list Flash's plug-in in navigator if
 * `options.plugin` is true. Returns the elements made.
 */
export function replaceFlash(
  root: ParentNode = document,
  options: ReplaceOptions = {},
): Swf2esPlayerElement[] {
  // Where it cannot be defined, a tag swapped for it would play nothing.
  if (!defineElement()) {
    return [];
  }

  if (options.plugin === true) {
    installFlashPlugin();
  }

  const made: Swf2esPlayerElement[] = [];
  const tags = [...root.querySelectorAll("object, embed")];
  if (root instanceof Element && (root.localName === "object" || root.localName === "embed")) {
    tags.unshift(root);
  }

  for (const tag of tags) {
    // A fallback of an outer one goes with it.
    const outer = tag.parentElement?.closest("object, embed");
    if (!isFlash(tag) || (outer && isFlash(outer))) {
      continue;
    }

    const attributes = flashAttributes(tag);
    if (!attributes.get("src")) {
      continue;
    }

    const player = document.createElement(TAG) as Swf2esPlayerElement;
    for (const [name, value] of attributes) {
      player.setAttribute(name, value);
    }

    tag.replaceWith(player);
    made.push(player);
  }

  return made;
}

/**
 * replaceFlash now, and again for each Flash tag the page adds under `root`
 * later, until the returned function is called; Flash's plug-in listed in
 * navigator unless `options.plugin` is false.
 */
export function watchFlash(
  root: ParentNode & Node = document,
  options: ReplaceOptions = {},
): () => void {
  replaceFlash(root, { plugin: options.plugin !== false });
  return watchTags(root, (tag) => replaceFlash(tag, { plugin: false }));
}
