// A module Web Worker started on a script of any origin, for the hosts whose
// threads are Web Workers (workers.ts, jpegxr.ts): one a page names, or this
// package's own, which a bundler bundles and a page without one gets as it is.

/** A script Web Workers run. */
export interface WorkerScript {
  /** What tells it from others: its URL, or this package's path of its own. */
  key: string;
  start(): Worker;
}

/** The script at a URL a page gives. */
export function scriptAt(url: string | URL): WorkerScript {
  return { key: String(url), start: () => startWorker(url) };
}

/**
 * This package's script at `path` from here. `start` starts a worker on it
 * in one expression, `new Worker(new URL("…", import.meta.url), { type:
 * "module" })`, the one form in which webpack, Rspack and Vite find a
 * worker's script and bundle it with what it imports: of the URL alone they
 * make a copy of that one file, whose imports are then not there. Where this
 * module itself came from another origin, as the packages do from a CDN, the
 * browser refuses that, and the script starts by its URL.
 */
export function ownScript(path: string, start: () => Worker): WorkerScript {
  return {
    key: path,
    start() {
      // Undefined in webpack's and Rspack's bundles, which warn of a call on import.meta. Not
      // import.meta.url, which they make the path this file had on the machine that bundled it.
      const resolve = import.meta.resolve;
      const url = resolve?.(path);
      return url === undefined || isOwn(url) ? start() : startWorker(url);
    },
  };
}

/** Whether `href` is of the page's own origin, which a page in a sandboxed frame has none of. */
function isOwn(href: string): boolean {
  const { origin } = globalThis;
  return (
    origin !== "null" && [`${origin}/`, `blob:${origin}/`].some((start) => href.startsWith(start))
  );
}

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
  // Asked rather than tried: Firefox does not throw for another origin's, and fails later as for
  // a script that is not there.
  if (isOwn(href)) {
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
