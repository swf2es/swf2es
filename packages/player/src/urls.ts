// URLs as Flash has them, for both VMs: a relative one resolved against the
// base a SWF's go by, the query read into a movie's parameters and added to,
// a URL's origin, and the sandbox a SWF loaded from one is in.
import type { Scripting } from "./scripting.js";

/**
 * `url` against `base`, as Flash resolves a load's URL, AVM1's too, as a
 * browser resolves a relative reference but leaving its characters as they
 * are: one with a scheme is itself; `//host/...` takes the base's scheme;
 * `/...` its origin; `?query` its path and `#fragment` all but its
 * fragment; any other replaces the last segment of the base's path, its
 * query and fragment left out (a page's `play.php?file=/games/a.swf` or
 * `#/game/5` is no directory); and `.` and `..` segments go.
 */
export function resolve(base: string, url: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return url;
  }

  const whole = base.replace(/#.*$/s, "");
  if (url.startsWith("#")) {
    return whole + url;
  }

  const path = whole.replace(/\?.*$/s, "");
  if (url.startsWith("?")) {
    return path + url;
  }

  if (url.startsWith("//")) {
    return (path.match(/^[a-z][a-z0-9+.-]*:/i)?.[0] ?? "") + url;
  }

  const origin = path.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i)?.[0] ?? "";
  const slash = path.lastIndexOf("/");
  // A base that is an origin alone, http://host, has the root as its directory.
  const directory = origin && slash < origin.length ? "/" : path.slice(origin.length, slash + 1);
  return origin + withoutDots(url.startsWith("/") ? url : directory + url);
}

/** `path`'s `.` and `..` segments taken out, as a URL's are; its query and fragment as they are. */
function withoutDots(path: string): string {
  const at = path.search(/[?#]/);
  const head = at < 0 ? path : path.slice(0, at);
  if (!/(^|\/)\.\.?(\/|$)/.test(head)) {
    return path;
  }

  const kept: string[] = [];
  const segments = head.split("/");
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const last = i === segments.length - 1;
    if (segment === "." || segment === "..") {
      // The first segment, "" before a leading slash or a scheme, stays.
      if (segment === ".." && kept.length > 1) {
        kept.pop();
      }

      if (last) {
        kept.push("");
      }

      continue;
    }

    kept.push(segment);
  }

  return kept.join("/") + (at < 0 ? "" : path.slice(at));
}

/**
 * The names and values of a URL's query in their order, each a variable of
 * an AVM1 SWF's root, as Ruffle's movie_loader_complete defines a movie's
 * parameters: decoded, `+` a space, a name without `=` an empty value.
 */
export function queryVariables(url: string): [name: string, value: string][] {
  const path = url.split("#", 1)[0];
  const at = path.indexOf("?");
  if (at < 0) {
    return [];
  }

  return [...new URLSearchParams(path.slice(at + 1))];
}

/**
 * A URL's query as Flash reads it into AS3's loaderInfo.parameters: an
 * empty name left out, and the last of a name kept.
 */
export function queryParameters(url: string): Map<string, string> {
  return new Map(queryVariables(url).filter(([name]) => name !== ""));
}

export function appendQuery(url: string, query: string): string {
  if (!query) {
    return url;
  }

  const at = url.indexOf("#");
  const path = at < 0 ? url : url.slice(0, at);
  const fragment = at < 0 ? "" : url.slice(at);
  const separator = path.includes("?") ? (/[?&]$/.test(path) ? "" : "&") : "?";
  return path + separator + query + fragment;
}

/** A URL's origin, or the URL where it has none to read. */
export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/**
 * The sandbox Security.sandboxType reports for a SWF from `url`: one
 * loaded from the network is remote, wherever the SWF that loaded it is;
 * the main SWF, and any other, is in the host's. It reports, and gates
 * nothing: a check that must fail closed asks Code.securityUrls.
 */
export function loadedSandbox(s: Scripting, url: string | null): string {
  return url !== null && url !== s.url && /^https?:/i.test(url) ? "remote" : s.sandboxType;
}
