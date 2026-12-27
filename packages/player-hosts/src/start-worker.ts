// A module Web Worker started on a script of any origin, for the hosts whose
// threads are Web Workers (workers.ts, jpegxr.ts).

/** The page's own modules that import a worker script from another origin, by its URL. */
const importers = new Map<string, string>();

/**
 * A module Web Worker running the script at `url`; one from another
 * origin, as a CDN's, through a `blob:` module of the page's that imports
 * it. A script that does not load, or that a policy refuses, is the
 * worker's error event, or, where the browser refuses at once, a throw here.
 */
export function startWorker(url: string | URL): Worker {
  try {
    return new Worker(url, { type: "module" });
  } catch (error) {
    // A browser starts a worker only on a script of the page's origin.
    if (!(error instanceof DOMException && error.name === "SecurityError")) {
      throw error;
    }

    const href = new URL(url, globalThis.location?.href).href;
    let importer = importers.get(href);
    if (importer === undefined) {
      const source = `import ${JSON.stringify(href)};`;
      importer = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      importers.set(href, importer);
    }

    return new Worker(importer, { type: "module" });
  }
}
