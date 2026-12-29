// Runs in the sandboxed frame, which has no extension API, no storage, an origin of its own and no
// way to the network: what the player loads and saves goes through the frame around it, over the
// one port that gives (frame.ts), and what a SWF's sockets carry over one for each.
//
// @swf2es/web is the browser build's here, beside this file's folder (build.ts).
import type {
  CachedModule,
  FetchHost,
  FetchResult,
  OpenPage,
  SharedObjectStorage,
  SocketHost,
} from "@swf2es/player";
import { configure, type Swf2esPlayerElement } from "@swf2es/web";
import { SITE_QUOTA, sizeOf } from "../shared/quota.ts";
import type { Drawing, FromPlayer, ToPlayer } from "./messages.ts";
import type { SocketTold } from "./sockets.ts";

// Chrome refuses a sandboxed frame its Clipboard API, whatever it is allowed. The player copies by
// the copy command where there is none.
Object.defineProperty(navigator, "clipboard", { value: undefined });

/** Nor may the frame open a window or send a form: the one around it does both (frame.ts). */
const openPage: OpenPage = (page) => parent.postMessage(page, location.origin);

// The one way to the network that no Content-Security-Policy closes and a script can: gone before
// any SWF is here, as no other realm is within reach to take it from.
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
  Reflect.deleteProperty(globalThis, name);
}

/** How often what a SWF changed in its saves is looked for, in ms. */
const SAVED_EVERY = 5_000;

let port: MessagePort | null = null;
let nextId = 0;
const waiting = new Map<
  number,
  { resolve(result: FetchResult): void; reject(reason: unknown): void }
>();
const reading = new Map<number, (module?: CachedModule) => void>();
/** The movie's saves. Where none are kept they are there all the same, as long as the player is. */
let saves = new Map<string, Uint8Array>();
/** What its site had before: more than the movie, whose saves are among them, may let others see. */
let sites: ReadonlySet<string> = new Set();
/** Whether the movie was given any of that. */
let isRead = false;
/** What it saved or removed itself. */
const own = new Set<string>();
/** How much of its site's room is taken by saves that are not here. */
let others = 0;

const tell = (message: FromPlayer, ports: MessagePort[] = []) => port?.postMessage(message, ports);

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

const storage: SharedObjectStorage = {
  get(key) {
    const bytes = saves.get(key) ?? null;
    if (bytes && !isRead && sites.has(key) && !own.has(key)) {
      isRead = true;
      tell({ kind: "reads-saves" });
    }

    return bytes;
  },
  set(key, bytes) {
    // As the worker counts: SharedObject.flush() is to say so to the SWF now.
    let size = others + sizeOf(key, bytes);
    for (const [other, kept] of saves) {
      size += other === key ? 0 : sizeOf(other, kept);
    }

    if (size > SITE_QUOTA) {
      throw new Error("no room left for this site's saves");
    }

    const copy = bytes.slice();
    own.add(key);
    saves.set(key, copy);
    tell({ kind: "save", key, bytes: copy });
  },
  remove(key) {
    own.add(key);
    saves.delete(key);
    tell({ kind: "save", key, bytes: null });
  },
};

/** Has `kept` for saves, but for what the movie saved itself since. */
function have(kept: Map<string, Uint8Array>): void {
  for (const key of own) {
    const bytes = saves.get(key);
    if (bytes) {
      kept.set(key, bytes);
    } else {
      kept.delete(key);
    }
  }

  saves = kept;
}

/** flash.net.Socket and XMLSocket. */
const sockets: SocketHost = {
  connect(host, number, events) {
    const { port1: socket, port2 } = new MessageChannel();
    socket.onmessage = ({ data }: MessageEvent<SocketTold>) => {
      switch (data) {
        case "open":
          events.open();
          break;
        case "error":
          events.error("Error #2031: Socket Error.");
          break;
        case "close":
          events.close();
          break;
        default:
          events.data(data, true);
      }
    };
    tell({ kind: "socket", host, port: number }, [port2]);
    return {
      // Of its own, as a view would be sent with all that is behind it.
      send: (bytes) => socket.postMessage(bytes.slice()),
      // As a message, as Chrome does not tell the other end that a port was closed.
      close: () => socket.postMessage(null),
    };
  },
};

configure({
  // IndexedDB is not this frame's to open.
  cache: {
    get: (key) =>
      new Promise((resolve) => {
        const id = nextId++;
        reading.set(id, resolve);
        tell({ kind: "read-code", id, key });
      }),
    put: async (key, module) => tell({ kind: "keep-code", key, module }),
    delete: async (key) => tell({ kind: "keep-code", key, module: null }),
  },
  sockets,
  storage,
  fetch: load,
  loadPolicyFile: (url) => tell({ kind: "policy", url: String(url) }),
  openPage,
});

async function start(
  attributes: Record<string, string>,
  { sharpBitmaps, drawer }: Drawing,
): Promise<void> {
  configure({ bitmapResolution: sharpBitmaps ? "display" : "stage", drawer });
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
  // Flash wrote what a SWF had not flushed as the SWF closed, and so does the element. But as this
  // page goes, so does the frame around it that is to hear of it. So it is done as the browser asks
  // whether the page may be left, and now and again, as nothing is asked where a page's script
  // takes the player away.
  const save = () => player.player?.saveSharedObjects();
  addEventListener("beforeunload", save);
  setInterval(save, SAVED_EVERY);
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

function receive({ data }: MessageEvent<ToPlayer>): void {
  switch (data.kind) {
    case "start":
      document.documentElement.toggleAttribute("data-dark", data.isDark);
      void start(data.attributes, data.drawing);
      break;
    case "smooth":
      configure({ interpolate: data.on });
      break;
    case "loaded": {
      if (data.given) {
        saves = new Map(data.given.saves);
        sites = new Set(saves.keys());
        others = data.given.others;
      }

      const request = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.result) {
        request?.resolve(data.result);
      } else {
        request?.reject(new Error(data.error));
      }
      break;
    }
    case "code":
      reading.get(data.id)?.(data.module);
      reading.delete(data.id);
      break;
    case "part":
      if (!isRead) {
        have(new Map());
        sites = new Set();
      }

      tell({ kind: "parted" });
      break;
    case "box":
      have(new Map(data.given.saves));
      others = data.given.others;
      break;
  }
}

addEventListener("message", (event) => {
  if (!port && event.source === parent && event.data === "swf2es" && event.ports[0]) {
    port = event.ports[0];
    port.onmessage = receive;
  }
});
