// Stands between a page and the sandboxed player (player.ts), which it frames. It is the
// extension's own page and runs in the extension's process, where neither can reach:
//  - it loads, saves and has sockets for the player (loader.ts, saves.ts, sockets.ts), and asks the
//    background worker itself, so that nothing of another site's goes through the page's process;
//  - it keeps the code compiled for the movie (compiled.ts), and tells the player the settings;
//  - by its Content-Security-Policy (frame-src), it keeps the player from taking its frame to an
//    address of the network, and what it knows with it;
//  - it opens what the SWF opens in a new window, which the player's sandbox may not do itself.
// It has the extension's rights, so it does no more than this with what either side tells it.
import type { OpenedPage } from "@swf2es/player";
import { MAX_NAMED } from "@swf2es/player-hosts/policy";
import type { FromPage, PageAnswer, Start, ToPage } from "../shared/page.ts";
import { onSettingsChanged, readSettings } from "../shared/settings.ts";
import { compiledFor } from "./compiled.ts";
import { Loader, NoAnswer, type PlayersPage } from "./loader.ts";
import type { FromPlayer, ToPlayer } from "./messages.ts";
import { carry } from "./sockets.ts";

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
function serve(
  port: MessagePort,
  loader: Loader,
  attributes: Record<string, string>,
  page: { page: string; visit: number },
  isDark: boolean,
): void {
  const loads = new Map<number, AbortController>();
  const tell = (message: ToPlayer, bytes: Transferable[] = []) => port.postMessage(message, bytes);
  let settings = readSettings();
  const smooth = async () => tell({ kind: "smooth", on: (await settings).smooth });
  onSettingsChanged(() => {
    settings = readSettings();
    void smooth();
  });
  // Made now, it has its database open by the time the movie is here.
  const compiled = compiledFor(page.page, loader);

  port.onmessage = async ({ data, ports }: MessageEvent<FromPlayer>) => {
    switch (data.kind) {
      case "load": {
        const { id, request } = data;
        const abort = new AbortController();
        loads.set(id, abort);
        try {
          const result = await loader.load(request, abort.signal);
          // Before its SWF starts, as the player wants an answer at once.
          const given = result === loader.movie ? await loader.saves?.read() : undefined;
          const bytes = result.bytes ? [result.bytes.buffer] : [];
          tell({ kind: "loaded", id, result, given }, bytes);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          tell({ kind: "loaded", id, error: text });
        } finally {
          loads.delete(id);
        }
        break;
      }
      case "abort":
        loads.get(data.id)?.abort();
        break;
      case "socket":
        carry(ports[0], { ...page, askers: loader.askers, host: data.host, port: data.port });
        break;
      case "policy":
        // As many as the worker reads.
        if (loader.policyFiles.size < MAX_NAMED) {
          loader.policyFiles.add(data.url);
        }
        break;
      case "reads-saves":
        loader.saves?.readsSites();
        break;
      case "parted":
        loader.saves?.parted();
        break;
      case "save":
        loader.saves?.save(data.key, data.bytes);
        break;
      case "read-code": {
        const { id, key } = data;
        const module = (await settings).cache
          ? await compiled.get(key).catch(() => undefined)
          : undefined;
        tell({ kind: "code", id, module });
        break;
      }
      case "keep-code": {
        const { key, module } = data;
        // Without room or a database, it is compiled again.
        if (module === null) {
          await compiled.delete(key).catch(() => {});
        } else if ((await settings).cache) {
          await compiled.put(key, module).catch(() => {});
        }
        break;
      }
      case "failed":
        console.warn(`swf2es: ${loader.src}: ${data.error}`);
        break;
    }
  };
  void settings.then(({ sharpBitmaps, drawer }) => {
    tell({ kind: "start", attributes, drawing: { sharpBitmaps, drawer }, isDark });
    void smooth();
  });
}

/** Plays what a page of `origin` names, by the port of its content script. */
function start(
  { attributes, page, visit, isDark }: Start,
  origin: string,
  toPage: MessagePort,
): void {
  document.documentElement.toggleAttribute("data-dark", isDark);
  const { port1, port2 } = new MessageChannel();
  const its: PlayersPage = { origin, address: page, fetch: fetchBy(toPage) };
  const loader = new Loader(attributes.src, its, (message) => port1.postMessage(message));
  serve(port1, loader, { ...attributes, src: loader.src }, { page: origin, visit }, isDark);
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
