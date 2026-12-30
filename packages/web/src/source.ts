// What an element is asked to play, read: a SWF's bytes, and the URLs it
// goes by.
import { AirApp } from "./air.js";
import { fetchMovie } from "./fetching.js";
import { log } from "./logging.js";

/** What `load` takes: a URL, relative to the page, or the SWF's bytes. */
export type SwfSource = string | URL | ArrayBuffer | Uint8Array;

export interface Movie {
  bytes: Uint8Array;
  /** Its own URL, by which its SharedObjects are kept and its rights judged. */
  url: string;
  /** The URL it came from, a redirect followed, where it came from one. */
  fetched: string | null;
  /**
   * `url`, where it is only the page's: bytes given without an explicit
   * `base` keep it for SharedObject, loaderInfo and LocalConnection, while
   * pageAccess treats it as opaque.
   */
  opaqueUrl: string | null;
}

/**
 * `source` read: at once where it holds the bytes, else fetched, `progress`
 * told of what has come. `explicitBase` is the element's `base`, resolved.
 */
export function readSource(
  source: SwfSource | AirApp,
  pageUrl: string,
  explicitBase: string | null,
  signal: AbortSignal,
  progress: (loaded: number, total: number) => void,
): Movie | Promise<Movie> {
  if (source instanceof AirApp) {
    // The content SWF, by the app: URL adl names it with.
    const content = source.descriptor.content;
    return {
      bytes: source.read(content) as Uint8Array,
      url: `app:/${content.split("/").map(encodeURIComponent).join("/")}`,
      fetched: null,
      opaqueUrl: null,
    };
  }

  if (typeof source === "string" || source instanceof URL) {
    const href = new URL(source, pageUrl).href;
    log("debug", `swf2es: loading ${href}`);
    return fetchMovie(href, signal, progress).then(({ bytes, url }) => ({
      bytes,
      url,
      fetched: url,
      opaqueUrl: null,
    }));
  }

  return {
    // A copy: the page may reuse its buffer.
    bytes: new Uint8Array(source instanceof Uint8Array ? source : new Uint8Array(source)),
    url: explicitBase ?? pageUrl,
    fetched: null,
    opaqueUrl: explicitBase === null ? pageUrl : null,
  };
}
