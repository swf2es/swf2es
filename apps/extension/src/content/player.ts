// Puts the sandboxed player frame in an element's place and serves what the frame asks for.
import { Loader, type LoadRequest } from "./loader";
import { readSaves, type Saves, writeSave } from "./saves";
import { type SocketMessage, Sockets } from "./sockets";
import { type Attributes, KEPT } from "./tags";

type FrameMessage =
  | SocketMessage
  | { kind: "load"; id: number; request: LoadRequest }
  | { kind: "abort"; id: number }
  | { kind: "policy"; url: string }
  | { kind: "save"; key: string; bytes: Uint8Array | null }
  | { kind: "failed"; error: string };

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

/** "550" is pixels, as in a tag's width; "100%" is itself; null for anything else. */
function length(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  if (/^\d+(\.\d+)?(px)?$/.test(trimmed)) {
    return `${Number.parseFloat(trimmed)}px`;
  }

  return /^\d+(\.\d+)?%$/.test(trimmed) ? trimmed : null;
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

/** Whose saved games a movie from `url` has; null for a data: one, which is no site's. */
function savesHost(url: string): string | null {
  const { protocol, host } = new URL(url);
  // blob: is what the page itself gave.
  return protocol === "data:" ? null : host || location.host;
}

function serve(port: MessagePort, given: Record<string, string>): void {
  const loader = new Loader(given.src);
  const loads = new Map<number, AbortController>();
  /** Known once the movie is here: a redirect may have led to another site's. */
  let host: string | null = null;
  let hasMovie = false;

  const sockets = new Sockets(
    () => loader.asker,
    (event) => port.postMessage(event),
  );
  // The frame is gone, its page or its element with it.
  port.addEventListener("close", () => {
    sockets.close();
    for (const abort of loads.values()) {
      abort.abort();
    }
  });

  port.onmessage = async ({ data }: MessageEvent<FrameMessage>) => {
    switch (data.kind) {
      case "load": {
        const abort = new AbortController();
        loads.set(data.id, abort);
        try {
          const result = await loader.load(data.request, abort.signal);
          let saves: Saves | undefined;
          if (!hasMovie) {
            // The player asks for nothing else before its movie.
            hasMovie = true;
            host = savesHost(result.url);
            saves = host === null ? [] : await readSaves(host).catch(() => []);
          }

          port.postMessage(
            { id: data.id, result, saves },
            result.bytes ? [result.bytes.buffer] : [],
          );
        } catch (error) {
          port.postMessage({ id: data.id, error: String(error) });
        } finally {
          loads.delete(data.id);
        }
        break;
      }
      case "abort":
        loads.get(data.id)?.abort();
        break;
      case "socket-connect":
      case "socket-send":
      case "socket-close":
        sockets.receive(data);
        break;
      case "policy":
        loader.policyFiles.push(data.url);
        break;
      case "save":
        if (host === null) {
          break;
        }

        writeSave(host, data.key, data.bytes).catch((error) =>
          console.warn("swf2es: the game could not be saved:", error),
        );
        break;
      case "failed":
        console.warn(`swf2es: ${given.src}: ${data.error}`);
        break;
    }
  };

  port.postMessage({ kind: "start", attributes: given });
}

/** Swaps `element` for a player of what `attributes` tell. */
export function replace(element: Element, attributes: Attributes): void {
  let given: Record<string, string>;
  try {
    given = forFrame(attributes);
  } catch {
    // The address of its movie is none.
    return;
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
    const given = length(host.getAttribute(name));
    const computed = layout.get(name);
    return !resized.has(name) && computed && computed !== "auto" ? computed : (given ?? fallback);
  };
  const size = () =>
    sheet.replaceSync(`
      :host { ${placed} width: ${side("width", "550px")}; height: ${side("height", "400px")}; }
      iframe { display: block; width: 100%; height: 100%; border: 0; }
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
  const root = host.attachShadow({ mode: "closed" });
  root.adoptedStyleSheets = [sheet];
  const frame = document.createElement("iframe");
  frame.allow = "autoplay; fullscreen; gamepad; clipboard-write";
  let served: Window | null = null;
  frame.addEventListener("load", () => {
    const view = frame.contentWindow;
    // The page may move the element, which loads the frame anew in a new window. The same window
    // loading again is a movie that sent it to another address, which gets no port.
    if (view && view !== served) {
      served = view;
      const { port1, port2 } = new MessageChannel();
      view.postMessage("swf2es", "*", [port2]);
      serve(port1, given);
    }
  });
  frame.src = chrome.runtime.getURL("player/player.html");
  root.append(frame);
  element.replaceWith(host);
}
