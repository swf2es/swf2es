// A module Web Worker started on a script of any origin, for the hosts whose
// threads are Web Workers (workers.ts, jpegxr.ts).

/** The page's own scripts that import a worker script from another origin, by its URL. */
const importers = new Map<string, string>();

/**
 * A module Web Worker running the script at `url`. A browser starts one only
 * on a script of the page's origin, so another's, as a CDN's, starts through
 * a `blob:` script of the page's that imports it. All are another's for a page
 * in a sandboxed frame, which has no origin. A script that does not load, or
 * that a policy refuses, is the worker's error event, or, where the browser
 * refuses at once, a throw here.
 */
export function startWorker(url: string | URL): Worker {
  const { href } = new URL(url, globalThis.location?.href);
  const { origin } = globalThis;
  // Asked rather than tried: Firefox does not throw for another origin's, and fails later as for
  // a script that is not there.
  const own = [`${origin}/`, `blob:${origin}/`].some((start) => href.startsWith(start));
  if (own && origin !== "null") {
    return new Worker(href, { type: "module" });
  }

  let importer = importers.get(href);
  if (importer === undefined) {
    importer = URL.createObjectURL(new Blob([importing(href)], { type: "text/javascript" }));
    importers.set(href, importer);
  }

  // Not a module: Chrome starts none from a blob in a sandboxed frame.
  return new Worker(importer);
}

/** A script that runs the module at `href`, which gets what was posted while it loaded. */
function importing(href: string): string {
  return `{
  const held = [];
  const hold = (event) => {
    event.stopImmediatePropagation();
    held.push(event);
  };
  addEventListener("message", hold);
  import(${JSON.stringify(href)}).then(() => {
    removeEventListener("message", hold);
    held.forEach((event) => dispatchEvent(new MessageEvent("message", event)));
  }, reportError);
}`;
}
