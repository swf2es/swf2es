// Runs in the sandboxed frame, which has no extension API, no storage and an origin of its own:
// what the player loads and saves goes through the content script, over the one port it gives.
// Any page may open this file in a frame of its own. That is harmless while it only plays what it
// is given: keep it so.
//
// Not bundled: prepare.ts strips its types and puts it beside player.html.
import { configure, type Swf2esPlayerElement } from "../swf2es/swf2es.js";

type Config = Parameters<typeof configure>[0];
type LoadFile = NonNullable<Config["fetch"]>;
type Loaded = Awaited<ReturnType<LoadFile>>;
type SocketHost = NonNullable<Config["sockets"]>;
type SocketEvents = Parameters<SocketHost["connect"]>[2];

/** What the content script says (src/content/player.ts). */
type Told =
  | { kind: "start"; attributes: Record<string, string> }
  | { kind: "socket"; id: number; event: string; bytes?: Uint8Array }
  | {
      kind?: undefined;
      id: number;
      error?: string;
      result?: Loaded;
      saves?: [string, Uint8Array][];
    };

let port: MessagePort | null = null;
let nextId = 0;
const waiting = new Map<number, { resolve(result: Loaded): void; reject(reason: unknown): void }>();
const saves = new Map<string, Uint8Array>();

const tell = (message: object) => port?.postMessage(message);

/** What the player calls for the SWF and for all that the SWF loads. */
const load: LoadFile = ({ url, method, headers, body, errorBody, purpose }, signal) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    signal?.addEventListener("abort", () => {
      if (waiting.delete(id)) {
        tell({ kind: "abort", id });
        reject(signal.reason);
      }
    });
    const request = {
      url,
      method,
      headers: headers.map((header) => [...header]),
      body,
      errorBody,
      purpose,
    };
    tell({ kind: "load", id, request });
  });

const storage: NonNullable<Config["storage"]> = {
  get: (key) => saves.get(key) ?? null,
  set(key, bytes) {
    const copy = bytes.slice();
    saves.set(key, copy);
    tell({ kind: "save", key, bytes: copy });
  },
  remove(key) {
    saves.delete(key);
    tell({ kind: "save", key, bytes: null });
  },
};

/** flash.net.Socket and XMLSocket, by a relay beyond the port; what it tells, by the socket's id. */
const connections = new Map<number, SocketEvents>();
const sockets: SocketHost = {
  connect(host, number, events) {
    const id = nextId++;
    connections.set(id, events);
    tell({ kind: "socket-connect", id, host, port: number });
    return {
      send: (bytes) => tell({ kind: "socket-send", id, bytes: bytes.slice() }),
      close() {
        if (connections.delete(id)) {
          tell({ kind: "socket-close", id });
        }
      },
    };
  },
};

function socketEvent({ id, event, bytes }: Extract<Told, { kind: "socket" }>): void {
  const events = connections.get(id);
  switch (event) {
    case "open":
      events?.open();
      break;
    case "data":
      if (bytes) {
        events?.data(bytes, true);
      }

      break;
    case "error":
      events?.error("Error #2031: Socket Error.");
      break;
    case "close":
      connections.delete(id);
      events?.close();
      break;
  }
}

configure({
  sockets,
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

  // The page is out of reach from here, so ExternalInterface must not say it is there.
  player.setAttribute("allowscriptaccess", "never");
  document.body.append(player);
  try {
    await player.load(src);
    document.documentElement.dataset.state = "playing";
  } catch (error) {
    document.documentElement.dataset.state = "failed";
    const message = document.createElement("p");
    message.textContent = `swf2es could not play ${src}: ${error instanceof Error ? error.message : error}`;
    player.replaceWith(message);
    tell({ kind: "failed", error: String(error) });
  }
}

function receive({ data }: MessageEvent<Told>): void {
  if (data.kind === "start") {
    void start(data.attributes);
    return;
  }

  if (data.kind === "socket") {
    socketEvent(data);
    return;
  }

  // With the movie come its site's saved games.
  for (const [key, bytes] of data.saves ?? []) {
    saves.set(key, bytes);
  }

  const request = waiting.get(data.id);
  waiting.delete(data.id);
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
