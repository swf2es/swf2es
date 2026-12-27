// Runs in the sandboxed frame, which has no extension API, no storage, an origin of its own and no
// way to the network: what the player loads and saves goes through the content script, over the
// one port it gives.
//
// @swf2es/web is the browser build's here, beside this file's folder (build.ts).
import type { FetchHost, FetchResult, SharedObjectStorage } from "@swf2es/player";
import { configure, type Swf2esPlayerElement } from "@swf2es/web";
import { SITE_QUOTA, sizeOf } from "../shared/quota.ts";
import type { Opened } from "./open.ts";

/** What the content script says (src/content/player.ts). */
type Told =
  | { kind: "start"; attributes: Record<string, string> }
  | {
      kind?: undefined;
      id: number;
      error?: string;
      /** `isStrange`: a SWF that the movie's saves are to be kept from. */
      result?: FetchResult & { isStrange?: boolean };
      saves?: [string, Uint8Array][];
    };

// Chrome refuses a sandboxed frame its Clipboard API, whatever it is allowed. The player copies by
// the copy command where there is none.
Object.defineProperty(navigator, "clipboard", { value: undefined });

// Nor may the frame open a window or send a form: the one around it does both (frame.ts), for the
// two ways in which the player opens a page.
const open = (opened: Opened) => parent.postMessage(opened, location.origin);
globalThis.open = (url) => {
  open({ url: String(url) });
  return null;
};
HTMLFormElement.prototype.submit = function () {
  const form = [...new FormData(this)].map(([name, value]): [string, string] => [name, `${value}`]);
  open({ url: this.getAttribute("action") ?? "", form });
};

// The one way to the network that no Content-Security-Policy closes and a script can: gone before
// any SWF is here, as no other realm is within reach to take it from.
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
  Reflect.deleteProperty(globalThis, name);
}

let port: MessagePort | null = null;
let nextId = 0;
const waiting = new Map<
  number,
  { resolve(result: FetchResult): void; reject(reason: unknown): void }
>();
/** The movie's saves; null where it has none, or no more. */
let saves: Map<string, Uint8Array> | null = null;
/** Whether the SWF was given any of them, or told that there is none. */
let isRead = false;

const tell = (message: object) => port?.postMessage(message);

/** What the player calls for the SWF and for all that the SWF loads. */
const load: FetchHost = (request, signal) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    signal.addEventListener("abort", () => {
      if (waiting.delete(id)) {
        tell({ kind: "abort", id });
        reject(signal.reason);
      }
    });
    tell({ kind: "load", id, request });
  });

/** The saves, for a SWF that is about to read or change them. */
function opened(): Map<string, Uint8Array> {
  if (!saves) {
    throw new Error("no saves are kept for this SWF");
  }

  if (!isRead) {
    isRead = true;
    tell({ kind: "reads-saves" });
  }

  return saves;
}

const storage: SharedObjectStorage = {
  get: (key) => opened().get(key) ?? null,
  set(key, bytes) {
    const saves = opened();
    // As the worker counts: SharedObject.flush() is to say so to the SWF now.
    let size = sizeOf(key, bytes);
    for (const [other, kept] of saves) {
      size += other === key ? 0 : sizeOf(other, kept);
    }

    if (size > SITE_QUOTA) {
      throw new Error("no room left for this site's saves");
    }

    const copy = bytes.slice();
    saves.set(key, copy);
    tell({ kind: "save", key, bytes: copy });
  },
  remove(key) {
    opened().delete(key);
    tell({ kind: "save", key, bytes: null });
  },
};

configure({
  cache: false,
  storage,
  fetch: load,
  loadPolicyFile: (url) => tell({ kind: "policy", url: String(url) }),
});

async function start(attributes: Record<string, string>): Promise<void> {
  const player = document.createElement("swf2es-player") as Swf2esPlayerElement;
  const { src, ...others } = attributes;
  for (const [name, value] of Object.entries(others)) {
    player.setAttribute(name, value);
  }

  // Two are ours to say, whatever the page's tag does: the page is out of reach from here, so
  // ExternalInterface must not say it is there, and the frame has no camera or microphone to give.
  player.setAttribute("allowscriptaccess", "never");
  player.setAttribute("allowcapture", "false");
  document.body.append(player);
  // A script of the page that focuses its movie, to give it the keys, gets as far as this window.
  addEventListener("focus", () => {
    if (document.activeElement === document.body) {
      player.focus();
    }
  });
  try {
    await player.load(src);
    document.documentElement.dataset.state = "playing";
  } catch (error) {
    document.documentElement.dataset.state = "failed";
    const message = document.createElement("p");
    const what = document.createElement("b");
    what.textContent = "swf2es could not play this SWF";
    const why = document.createElement("small");
    why.textContent = `${src}: ${error instanceof Error ? error.message : error}`;
    message.append(what, why);
    player.replaceWith(message);
    tell({ kind: "failed", error: String(error) });
  }
}

function receive({ data }: MessageEvent<Told>): void {
  if (data.kind === "start") {
    void start(data.attributes);
    return;
  }

  // With the movie come its site's saves.
  if (data.saves) {
    saves = new Map(data.saves);
  }

  const request = waiting.get(data.id);
  waiting.delete(data.id);
  if (data.result?.isStrange && isRead) {
    // The movie read them as this was on its way.
    request?.reject(new Error("a SWF that the movie's site does not let read it"));
    return;
  }

  if (data.result?.isStrange) {
    saves = null;
  }

  if (data.result) {
    request?.resolve(data.result);
  } else {
    request?.reject(new Error(data.error));
  }
}

addEventListener("message", (event) => {
  if (!port && event.source === parent && event.data === "swf2es" && event.ports[0]) {
    port = event.ports[0];
    port.onmessage = receive;
  }
});
