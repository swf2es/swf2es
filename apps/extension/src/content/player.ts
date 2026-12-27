// Puts the sandboxed player frame in an element's place and serves what the frame asks for.
import type { FetchRequest } from "@swf2es/player";
import { MAX_NAMED } from "@swf2es/player-hosts/policy";
import { cssLength, KEPT } from "@swf2es/web/tags";
import { askWorker, SETTINGS_CHANGED } from "../shared/messages.ts";
import { Loader } from "./loader.ts";
import { carry } from "./sockets.ts";
import type { Attributes } from "./tags.ts";

type FrameMessage =
  | { kind: "load"; id: number; request: FetchRequest }
  | { kind: "abort"; id: number }
  | { kind: "policy"; url: string }
  /** A SWF's socket, which the port that comes with this is for. */
  | { kind: "socket"; host: string; port: number }
  /** Told before the SWF is given the first of its saves. */
  | { kind: "reads-saves" }
  | { kind: "save"; key: string; bytes: Uint8Array | null }
  | { kind: "failed"; error: string }
  /** The frame goes, with its element or its page. */
  | { kind: "gone" };

const EXTENSION = new URL(chrome.runtime.getURL("")).origin;
const PLAYER = chrome.runtime.getURL("player/player.html");

/** What places an element among others. The page's rules may name the tag, which ours is not. */
const LAYOUT = [
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "float",
  "clear",
  "display",
  "vertical-align",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "min-width",
  "min-height",
  "max-width",
  "max-height",
  "aspect-ratio",
  "transform",
  "order",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "align-self",
  "justify-self",
  "grid-row-start",
  "grid-row-end",
  "grid-column-start",
  "grid-column-end",
];

/** An element's style as computed, percentages still percentages. */
function layoutOf(element: Element): Map<string, string> {
  const computed = element.computedStyleMap();
  const layout = new Map<string, string>();
  for (const name of [...LAYOUT, "width", "height"]) {
    const value = computed.get(name)?.toString();
    if (value) {
      layout.set(name, value);
    }
  }

  if (layout.get("display") === "inline") {
    layout.set("display", "inline-block");
  }

  return layout;
}

/** The attributes for the frame, whose own address is no use to resolve anything against. */
function forFrame(attributes: Attributes): Record<string, string> {
  const given: Record<string, string> = {};
  for (const [name, value] of attributes) {
    if (!KEPT.includes(name)) {
      given[name] = value;
    }
  }

  given.src = new URL(given.src, document.baseURI).href;
  // Flash resolved a movie's addresses against the page, or against `base`; "." is the SWF's folder.
  const base = given.base?.trim();
  if (base !== ".") {
    given.base = URL.parse(base ?? "", document.baseURI)?.href ?? document.baseURI;
  }

  return given;
}

function serve(port: MessagePort, given: Record<string, string>): void {
  const loader = new Loader(given.src);
  const { player } = loader;
  const loads = new Map<number, AbortController>();
  const gone = new AbortController();
  const smooth = () =>
    askWorker({ kind: "smooth" }).then(
      (on) => port.postMessage({ kind: "smooth", on }),
      // The extension was taken away or updated: it stays as it was.
      () => {},
    );
  const onSettings = (message: unknown) => {
    if (message === SETTINGS_CHANGED) {
      smooth();
    }
  };
  chrome.runtime.onMessage.addListener(onSettings);

  port.onmessage = async ({ data, ports }: MessageEvent<FrameMessage>) => {
    switch (data.kind) {
      case "load": {
        const abort = new AbortController();
        loads.set(data.id, abort);
        try {
          const signal = AbortSignal.any([abort.signal, gone.signal]);
          const result = await loader.load(data.request, signal);
          let saves: [key: string, bytes: Uint8Array][] | undefined;
          // Before its SWF starts, as the player wants an answer at once. Where they cannot be read
          // it has none, rather than an empty lot to write over them.
          if (result === loader.movie && loader.hasSaves) {
            const stored = await askWorker({ kind: "saves", player }).catch((error) =>
              console.warn("swf2es: saves could not be read:", error),
            );
            saves = stored?.map(([key, bytes]) => [key, Uint8Array.fromBase64(bytes)]);
          }

          port.postMessage(
            { id: data.id, result, saves },
            result.bytes ? [result.bytes.buffer] : [],
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          port.postMessage({ id: data.id, error: message });
        } finally {
          loads.delete(data.id);
        }
        break;
      }
      case "abort":
        loads.get(data.id)?.abort();
        break;
      case "socket":
        carry(ports[0], { ...loader.asker, host: data.host, port: data.port }, gone.signal);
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
      case "save":
        if (loader.hasSaves) {
          const { kind, key, bytes } = data;
          askWorker({ kind, player, key, bytes: bytes?.toBase64() ?? null })
            .catch(String)
            .then((why) => why && console.warn("swf2es: a save could not be kept:", why));
        }
        break;
      case "failed":
        console.warn(`swf2es: ${given.src}: ${data.error}`);
        break;
      case "gone":
        gone.abort();
        chrome.runtime.onMessage.removeListener(onSettings);
        port.close();
        break;
    }
  };

  port.postMessage({ kind: "start", attributes: { ...given, src: loader.src } });
  smooth();
}

/** Swaps `element` for a player of what `attributes` tell, if they name an address. */
export function replace(element: Element, attributes: Attributes): boolean {
  let given: Record<string, string>;
  try {
    given = forFrame(attributes);
  } catch {
    // The address of its movie is none.
    return false;
  }

  const layout = layoutOf(element);
  const placed = LAYOUT.map((name) => `${name}: ${layout.get(name) ?? "initial"};`).join(" ");
  // Not an element of a name of our own: the page could define one, and as its maker reach even a
  // closed shadow root (attachInternals).
  const host = document.createElement("div");
  host.setAttribute("data-swf2es", "");
  const sheet = new CSSStyleSheet();
  const resized = new Set<string>();
  /** As the page's rules had it, until a script gives the attribute another value. */
  const side = (name: "width" | "height", fallback: string) => {
    const given = cssLength(host.getAttribute(name));
    const computed = layout.get(name);
    return !resized.has(name) && computed && computed !== "auto" ? computed : (given ?? fallback);
  };
  const size = () =>
    sheet.replaceSync(`
      :host { ${placed} width: ${side("width", "550px")}; height: ${side("height", "400px")}; }
      iframe { display: block; width: 100%; height: 100%; border: 0; color-scheme: light; }
    `);
  for (const name of KEPT) {
    const value = attributes.get(name);
    if (value !== undefined) {
      host.setAttribute(name, value);
    }
  }

  size();

  // A script that made the element may size or restyle it later.
  new MutationObserver((mutations) => {
    for (const { attributeName: name } of mutations) {
      if (!name) {
        continue;
      }

      resized.add(name);
      const value = element.getAttribute(name);
      if (value === null) {
        host.removeAttribute(name);
      } else {
        host.setAttribute(name, value);
      }
    }

    size();
  }).observe(element, { attributes: true, attributeFilter: KEPT });

  // Closed, so that the page can neither reach the frame nor put its own in it, to be given the
  // port and with it another site's saves.
  // A page's focus() on the element is the frame's.
  const root = host.attachShadow({ mode: "closed", delegatesFocus: true });
  root.adoptedStyleSheets = [sheet];
  const frame = document.createElement("iframe");
  // Without either, Flash gave no SWF the screen. The player keeps the two apart.
  const fullScreen = ["allowfullscreen", "allowfullscreeninteractive"].some(
    (name) => given[name]?.trim().toLowerCase() === "true",
  );
  frame.allow = `autoplay *; gamepad *${fullScreen ? "; fullscreen *" : ""}`;
  // Again where the page moves the element, which loads the frame anew.
  frame.addEventListener("load", () => {
    const { port1, port2 } = new MessageChannel();
    // To the extension's own page (src/player/frame.ts), and to no other that may stand there. In
    // a page whose sandbox took its origin away, that one has none to name either.
    const target = self.origin === "null" ? "*" : EXTENSION;
    frame.contentWindow?.postMessage({ player: PLAYER }, target, [port2]);
    serve(port1, given);
  });
  frame.src = chrome.runtime.getURL("player/frame.html");
  root.append(frame);
  element.replaceWith(host);
  return true;
}
