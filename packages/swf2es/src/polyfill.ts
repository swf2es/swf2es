// dist/polyfill.js, the one script a page with Flash needs: a classic
// script at the top of its <head>. As the page reads it, it lists Flash's
// plug-in for the page's scripts that look for Flash (plugin.ts); once the
// page has a Flash tag or a <swf2es-player>, it loads swf2es.js, beside it,
// and has watchFlash swap the tags. A page with neither loads no more than
// this file. `window.swf2esConfig` holds the options.
//
// The page's frames of its own origin get the same. This script watches
// them from the page, as a frame's own scripts would run before one put
// into it had loaded, and puts itself into one that has Flash, whose
// player has to run in the frame's own window.
import type { Configuration } from "@swf2es/web";
import { installFlashPlugin } from "@swf2es/web/plugin";
import { isFlash, TAG, watchTags } from "@swf2es/web/tags";

/** What `window.swf2esConfig` holds. */
interface Options extends Configuration {
  /** Whether navigator lists Flash's plug-in, in the page and its frames: true by default. */
  plugin?: boolean;
}

type PageWindow = Window & typeof globalThis & { swf2esConfig?: Options };

/**
 * On a document, the window whose copy of this script sees to it; on the
 * script put into a frame, the options it has from the page.
 */
const MARK = Symbol.for("swf2es.polyfill");
type Marked<T, M> = T & { [MARK]?: M };

const script = document.currentScript as Marked<HTMLScriptElement, Options> | null;
const page = window as PageWindow;

if (!script?.src) {
  // currentScript is null in a module, and an inline script has no URL to find swf2es.js by.
  console.error(
    'swf2es: polyfill.js does nothing here: load it with <script src="…/polyfill.js"></script>, without type="module"',
  );
} else if ((document as Marked<Document, Window>)[MARK] !== window) {
  start(script);
}

function start(self: Marked<HTMLScriptElement, Options>): void {
  const player = new URL("swf2es.js", self.src).href;

  /** A window's own options, else those of the page it is a frame of. */
  const options = (of: PageWindow): Options =>
    of.swf2esConfig ?? (of === page ? (self[MARK] ?? {}) : options(of.parent as PageWindow));

  /** Loads the player into this window. */
  async function play(): Promise<void> {
    const { plugin, ...configuration } = options(page);
    // Read by swf2es.js as it loads (given.ts), and set again below in case the page had loaded it.
    Object.assign(page, { [Symbol.for("swf2es.configuration")]: configuration });
    let web: typeof import("@swf2es/web");
    try {
      web = await import(/* webpackIgnore: true */ player);
    } catch (error) {
      console.error(`swf2es: ${player} did not load, so this page's Flash does not play:`, error);
      return;
    }

    web.configure(configuration);
    web.watchFlash(document, { plugin: plugin !== false });
  }

  /** Puts this script into a frame's document, which then sees to itself. */
  function enter(frame: Marked<Document, Window>): void {
    const view = frame.defaultView as PageWindow | null;
    // Gone since, or one whose own scripts have loaded swf2es, or this one: it plays its Flash itself.
    if (!view || frame[MARK] !== window || view.customElements.get(TAG)) {
      return;
    }

    const copy: Marked<HTMLScriptElement, Options> = frame.createElement("script");
    copy.src = self.src;
    copy.crossOrigin = self.crossOrigin;
    copy.nonce = self.nonce;
    copy[MARK] = options(view);
    (frame.head ?? frame.documentElement).append(copy);
  }

  /** Sees to `document`, the page's or a frame's; `reading` where a navigation has just brought it. */
  function attend(document: Marked<Document, Window>, reading = false): void {
    const own = document === page.document;
    const view = document.defaultView as PageWindow | null;
    if (!view || (!own && document[MARK])) {
      return;
    }

    document[MARK] = window;
    if (options(view).plugin !== false) {
      installFlashPlugin(view);
    }

    // When its module scripts, swf2es's own among them, have run: at DOMContentLoaded, or for a
    // page found when that may have gone by, once it has loaded.
    const read =
      reading && document.readyState !== "complete"
        ? new Promise((done) => {
            document.addEventListener("DOMContentLoaded", done);
            view.addEventListener("load", done);
          })
        : null;
    let found = false;
    const look = (root: Element) => {
      // A frame's own copy of this script, run since, has it from here.
      if (document[MARK] !== window) {
        stop();
        return;
      }

      for (const tag of [root, ...root.querySelectorAll(`object, embed, ${TAG}, iframe, frame`)]) {
        if (tag.localName === "iframe" || tag.localName === "frame") {
          visit(tag as HTMLIFrameElement);
        } else if (!found && (tag.localName === TAG || isFlash(tag))) {
          found = true;
          if (own) {
            void play();
          } else if (read) {
            void read.then(() => enter(document));
          } else {
            enter(document);
          }
        }
      }
    };
    const stop = watchTags(document, look);
    if (document.documentElement) {
      look(document.documentElement);
    }
  }

  /**
   * Sees to what a frame holds now and will. As the page adds one, it holds
   * an empty document, whose window the browser keeps for the first page
   * the frame loads: the plug-in is listed before that page's scripts run.
   * A later page has a new window, made as the last one's pagehide ends: a
   * message sent from there comes before the new page's first script.
   */
  function visit(frame: HTMLIFrameElement, reading = false): void {
    // The same functions each time, so that a window or frame seen again listens once.
    frame.addEventListener("load", loaded);
    // Null for a page of another origin, which is not ours to see to.
    const document = frame.contentDocument;
    if (document) {
      document.defaultView?.addEventListener("pagehide", left);
      attend(document, reading);
    }
  }

  const loaded = (event: Event) => visit(event.currentTarget as HTMLIFrameElement);
  const left = (event: Event) => {
    const frame = (event.currentTarget as Window).frameElement as HTMLIFrameElement | null;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      if (frame) {
        visit(frame, true);
      }
    };
    port2.postMessage(null);
  };

  attend(document);
}
