// Stands between a page and the sandboxed player (player.ts), which it frames. It is the
// extension's own page and runs in the extension's process, where neither can reach:
//  - it loads and saves for the player (loader.ts), and asks the background worker itself, so
//    that nothing of another site's goes through the page's process;
//  - by its Content-Security-Policy (frame-src), it keeps the player from taking its frame to an
//    address of the network, and what it knows with it;
//  - it opens what the SWF opens in a new window, which the player's sandbox may not do itself.
// It has the extension's rights, so it does no more than this with what either side tells it.
import type { FetchRequest, OpenedPage } from "@swf2es/player";
import { MAX_NAMED } from "@swf2es/player-hosts/policy";
import { askWorker } from "../shared/messages.ts";
import type { FromPage, PageAnswer, Start, ToPage } from "../shared/page.ts";
import { onSettingsChanged, readSettings } from "../shared/settings.ts";
import { Loader, NoAnswer, type PlayersPage } from "./loader.ts";

/** What the player says (player.ts). */
type FromPlayer =
  | { kind: "load"; id: number; request: FetchRequest }
  | { kind: "abort"; id: number }
  | { kind: "policy"; url: string }
  /** Told before the SWF is given the first of its saves. */
  | { kind: "reads-saves" }
  | { kind: "save"; key: string; bytes: Uint8Array | null }
  | { kind: "failed"; error: string };

// The manifest gives the player's own page the same sandbox, but no other that it may go to. No
// list names its origin, so what it is allowed, any origin is, as far as this frame is itself.
const player = document.createElement("iframe");
player.sandbox.value = "allow-scripts allow-pointer-lock";
player.allow = "autoplay *; fullscreen *; gamepad *";

/** Opens a page at a press or a key alone, and only one of the web's. */
function open({ url, form }: OpenedPage): void {
  if (navigator.userActivation.isActive && /^https?:$/.test(URL.parse(url)?.protocol ?? "")) {
    // Not from here: as the extension has the right to every site, Chrome would send even the
    // cookies that a site keeps from others (SameSite).
    window.open(
      `open.html#${encodeURIComponent(JSON.stringify({ url, form }))}`,
      "_blank",
      "noopener",
    );
  }
}

/** Has the content script at the port's other end fetch what is the page's. */
function fetchBy(port: MessagePort): PlayersPage["fetch"] {
  const waiting = new Map<number, (from: FromPage) => void>();
  let nextId = 0;
  const tell = (message: ToPage) => port.postMessage(message);
  port.onmessage = ({ data }: MessageEvent<FromPage>) => waiting.get(data.id)?.(data);
  // Not where Chrome keeps the page, to show it again as it was.
  addEventListener("pagehide", ({ persisted }) => persisted || tell({ kind: "gone" }));

  return (request, asPage, signal) =>
    new Promise<PageAnswer>((resolve, reject) => {
      signal.throwIfAborted();
      const id = nextId++;
      const abort = () => {
        waiting.delete(id);
        tell({ kind: "abort", id });
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      waiting.set(id, ({ answer, error, isUnseen }) => {
        waiting.delete(id);
        signal.removeEventListener("abort", abort);
        if (answer) {
          resolve(answer);
        } else {
          reject(isUnseen ? new NoAnswer(error) : new Error(error));
        }
      });
      tell({ kind: "fetch", id, request, asPage });
    });
}

/** Loads and saves for the player at the port's other end. */
function serve(port: MessagePort, loader: Loader): void {
  const loads = new Map<number, AbortController>();
  const smooth = async () =>
    port.postMessage({ kind: "smooth", on: (await readSettings()).smooth });
  onSettingsChanged(smooth);

  port.onmessage = async ({ data }: MessageEvent<FromPlayer>) => {
    switch (data.kind) {
      case "load": {
        const { id, request } = data;
        const abort = new AbortController();
        loads.set(id, abort);
        try {
          const result = await loader.load(request, abort.signal);
          const saves = result === loader.movie ? await readSaves(loader.savesOf) : undefined;
          port.postMessage({ id, result, saves }, result.bytes ? [result.bytes.buffer] : []);
        } catch (error) {
          port.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
        } finally {
          loads.delete(id);
        }
        break;
      }
      case "abort":
        loads.get(data.id)?.abort();
        break;
      case "policy":
        // As many as the worker reads.
        if (loader.policyFiles.size < MAX_NAMED) {
          loader.policyFiles.add(data.url);
        }
        break;
      case "reads-saves":
        loader.readSaves();
        break;
      case "save": {
        const { kind, key, bytes } = data;
        const origin = loader.savesOf;
        if (origin !== null) {
          askWorker({ kind, origin, key, bytes: bytes?.toBase64() ?? null })
            .catch(String)
            .then((why) => why && console.warn("swf2es: a save could not be kept:", why));
        }
        break;
      }
      case "failed":
        console.warn(`swf2es: ${loader.src}: ${data.error}`);
        break;
    }
  };
  smooth();
}

/**
 * The movie's saves, before its SWF starts, as the player wants an answer at once. Where they
 * cannot be read none are kept, rather than an empty lot written over them.
 */
async function readSaves(origin: string | null): Promise<[string, Uint8Array][] | undefined> {
  const saves =
    origin === null
      ? undefined
      : await askWorker({ kind: "saves", origin }).catch((error) =>
          console.warn(
            "swf2es: saves could not be read, and new ones last only while the page is open:",
            error,
          ),
        );
  return saves?.map(([key, bytes]) => [key, Uint8Array.fromBase64(bytes)]);
}

/** Plays what a page of `origin` names, by the port of its content script. */
function start({ attributes, page }: Start, origin: string, toPage: MessagePort): void {
  const loader = new Loader(attributes.src, { origin, address: page, fetch: fetchBy(toPage) });
  const { port1, port2 } = new MessageChannel();
  serve(port1, loader);
  port1.postMessage({ kind: "start", attributes: { ...attributes, src: loader.src } });
  // By the address it has for pages in this session (use_dynamic_url): under a page of the web,
  // Chrome loads it by no other.
  player.src = chrome.runtime.getURL("player/player.html");
  player.addEventListener("load", () => player.contentWindow?.postMessage("swf2es", "*", [port2]), {
    once: true,
  });
  document.body.append(player);
}

addEventListener("message", ({ data, source, origin, ports: [port] }: MessageEvent) => {
  if (player.isConnected && source === player.contentWindow) {
    open(data);
    return;
  }

  // Whose page this is, is never taken from what it says. Chrome has it twice: as the origin of
  // the window above, and as that of the process the message is from. One alone could be another
  // page's that comes or goes at that moment. Where the player took its own frame to this page,
  // the window above is another of these, which gives no port.
  const isPages = source === parent && origin === location.ancestorOrigins[0];
  if (isPages && port && !player.isConnected) {
    start(data, origin, port);
  }
});

// A script of the page that focuses its movie, to give it the keys, gets as far as this window.
// Not at once, nor where the player is the last that had the focus: Chrome would not pass it on.
addEventListener("focus", () =>
  setTimeout(() => {
    player.blur();
    player.focus();
  }),
);
