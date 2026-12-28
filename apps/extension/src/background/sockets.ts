// Movies' TCP sockets, which a browser has none of, by the relay that the user runs. It connects to
// whatever public server it is told, so the user is asked about each first (shared/servers.ts).
import { badPort } from "@swf2es/player-hosts/addresses";
import { webSocketSocketHost } from "@swf2es/player-hosts/websocket";
import { pieces } from "../shared/messages.ts";
import { findRelay, RELAY } from "../shared/relay.ts";
import { NOBODY } from "../shared/served.ts";
import { type Asked, isAllowed } from "../shared/servers.ts";
import { SOCKET_PORT, type SocketAnswer, type SocketRequest } from "../shared/sockets.ts";
import { isLocal, Refused, socketHost } from "./addresses.ts";
import { onPort, stayAwake } from "./ports.ts";

type Transport = ReturnType<ReturnType<typeof webSocketSocketHost>["connect"]>;

const relay = webSocketSocketHost(
  (host, port) => `ws://${RELAY}/${encodeURIComponent(host)}/${port}`,
);

/**
 * Asks in a window of its own, which no page can cover or click. That stores the answer itself, as
 * this worker may have been stopped by then; closed without one, it is asked again another time.
 */
async function ask(asked: Asked, port: number, isPublic: boolean): Promise<void> {
  const query = new URLSearchParams({ asked: JSON.stringify(asked), port: String(port) });
  if (isPublic) {
    query.set("public", "");
  }

  const window = await chrome.windows.create({
    url: `popup/question.html?${query}`,
    type: "popup",
    width: 440,
    height: 400,
  });
  await new Promise<void>((resolve) => {
    const closed = (id: number) => {
      if (id === window?.id) {
        chrome.windows.onRemoved.removeListener(closed);
        resolve();
      }
    };
    chrome.windows.onRemoved.addListener(closed);
  });
}

/** Where it is noted that the user said no on a visit of a page, as long as its tab is open. */
const refusalOf = ({ visit }: SocketRequest, tab: number | undefined) => `${tab}:${visit}:refused`;

export function forgetClosedTabs(): void {
  chrome.tabs.onRemoved.addListener(async (tab) => {
    const keys = await chrome.storage.session.getKeys();
    await chrome.storage.session.remove(keys.filter((key) => key.startsWith(`${tab}:`)));
  });
}

// One question at a time.
let asking: Promise<unknown> = Promise.resolve();

/** Whether the user lets these movies reach the server, asked now if never before. */
function letsReach(
  asked: Asked,
  port: number,
  refusal: string,
  signal: AbortSignal,
): Promise<boolean> {
  const isPublic = !isLocal(asked.host);
  const answer = asking.then(async () => {
    const known = await isAllowed(asked, isPublic);
    // After a no, a page asks for nothing more until it is loaded again.
    const wasRefused = refusal in (await chrome.storage.session.get(refusal));
    if (known !== undefined || signal.aborted || wasRefused) {
      return known ?? false;
    }

    await ask(asked, port, isPublic);
    const said = (await isAllowed(asked, isPublic)) ?? false;
    if (!said) {
      await chrome.storage.session.set({ [refusal]: true });
    }

    return said;
  });
  asking = answer.catch(() => {});
  return answer;
}

/** The host to connect to; throws a Refused unless the relay and the user let these movies reach it. */
async function judge(
  request: SocketRequest,
  tab: number | undefined,
  signal: AbortSignal,
): Promise<string> {
  const host = socketHost(request.host);
  const { port, page } = request;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Refused("not a port");
  }

  // Mail, shells and such: no movie's.
  if (port < 1024 && badPort(port)) {
    throw new Refused("not a port for SWFs");
  }

  // "null" is every sandboxed page's: one's answer would be all the others' too.
  if (page === NOBODY) {
    throw new Refused("a page without an origin of its own has no sockets");
  }

  const found = await findRelay();
  if (!found?.isOurs) {
    throw new Refused("no relay runs for it: the extension's popup tells how to start one");
  }

  // The relay judges the address that a name has; what is plainly local is not even asked about.
  if (isLocal(host) && !found.allow.includes(host)) {
    throw new Refused(`it is on a local network, and not named to the relay: --allow ${host}`);
  }

  const origins = request.askers.map((origin) => (origin === NOBODY ? "unknown" : origin));
  const asked = { page, movies: [...new Set(origins)].sort(), host };
  if (!(await letsReach(asked, port, refusalOf(request, tab), signal))) {
    throw new Refused("the user did not allow it");
  }

  return host;
}

export function serveSockets(): void {
  onPort(SOCKET_PORT, (port, sender) => {
    const gone = new AbortController();
    const sleep = stayAwake();
    let isAsked = false;
    let isOpen = false;
    let socket: Transport | null = null;
    const answer = (message: SocketAnswer) => {
      if (!gone.signal.aborted) {
        port.postMessage(message);
      }
    };
    const end = () => {
      sleep();
      port.disconnect();
    };

    port.onDisconnect.addListener(() => {
      gone.abort();
      // What the movie sent last still goes out, which this worker stays awake for.
      socket?.close();
    });
    port.onMessage.addListener(async (message: SocketRequest | string) => {
      if (typeof message === "string") {
        if (isOpen) {
          socket?.send(Uint8Array.fromBase64(message));
        }

        return;
      }

      if (isAsked) {
        return;
      }

      isAsked = true;
      try {
        const host = await judge(message, sender.tab?.id, gone.signal);
        gone.signal.throwIfAborted();
        socket = relay.connect(host, message.port, {
          open() {
            isOpen = true;
            answer({ kind: "open" });
          },
          data(bytes) {
            for (const piece of pieces(bytes)) {
              answer({ kind: "data", bytes: piece });
            }
          },
          error: () =>
            answer({ kind: "error", error: "the relay did not reach it, and says why itself" }),
          close: end,
        });
      } catch (error) {
        answer({ kind: "error", error: error instanceof Refused ? error.message : String(error) });
        end();
      }
    });
  });
}
