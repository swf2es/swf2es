// Movies' TCP sockets, which a browser has none of, by the relay that the user runs. It connects to
// whatever public server it is told, so the user is asked about each first (shared/servers.ts).
import { badPort, namesHost } from "@swf2es/player-hosts/addresses";
import { webSocketSocketHost } from "@swf2es/player-hosts/websocket";
import { pieces } from "../shared/messages.ts";
import { findRelay, RELAY } from "../shared/relay.ts";
import { NOBODY } from "../shared/served.ts";
import { ANSWERED, type Asked, isAllowed } from "../shared/servers.ts";
import { SOCKET_PORT, type SocketAnswer, type SocketRequest } from "../shared/sockets.ts";
import { isLocal, Refused, socketHost } from "./addresses.ts";
import { onPort, stayAwake } from "./ports.ts";

type Transport = ReturnType<ReturnType<typeof webSocketSocketHost>["connect"]>;

const relay = webSocketSocketHost(
  (host, port) => `ws://${RELAY}/${encodeURIComponent(host)}/${port}`,
);

/** A page that asks: the tab it is in, and which visit of it. */
interface Visit {
  tab: number;
  visit: number;
}

/** Where something is noted of a visit, for as long as its tab is open. */
const noteOf = ({ tab, visit }: Visit, what: "refused" | "unanswered") => `${tab}:${visit}:${what}`;

/** The extension's button as a tab has it: what a click on it opens, and the mark on it. */
const setButton = (tabId: number, popup: string, text: string) =>
  Promise.all([
    chrome.action.setPopup({ tabId, popup }),
    chrome.action.setBadgeText({ tabId, text }),
  ]).catch(() => {
    // The tab is gone, and its button with it.
  });

/** Opens what the button does. Not for a tab that is out of sight: it would be about another's page. */
async function openBubble(tab: number): Promise<void> {
  const { active, windowId } = await chrome.tabs.get(tab);
  if (active) {
    await chrome.action.openPopup({ windowId });
  }
}

/**
 * Asks in the bubble at the extension's button, which is the browser's own: no page can cover or
 * click it. That stores the answer itself, as this worker may have been stopped by then. A click
 * elsewhere closes it, so the question stays behind the button, marked, until it is answered here or
 * in another tab, or the movie gives up: undefined. Only the first of a visit opens by itself while
 * none was answered, so that no page can have it open again and again.
 */
async function ask(
  asked: Asked,
  port: number,
  isPublic: boolean,
  visit: Visit,
  signal: AbortSignal,
): Promise<boolean | undefined> {
  const query = new URLSearchParams({ asked: JSON.stringify(asked), port: String(port) });
  if (isPublic) {
    query.set("public", "");
  }

  const answers = new BroadcastChannel(ANSWERED);
  const answer = new Promise<boolean | undefined>((resolve, reject) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
    const look = () =>
      isAllowed(asked, isPublic).then((said) => said !== undefined && resolve(said), reject);
    answers.onmessage = look;
    // One may have come just before that.
    void look();
  });
  const unanswered = noteOf(visit, "unanswered");
  try {
    await setButton(visit.tab, `popup/question.html?${query}`, "?");
    if (!(unanswered in (await chrome.storage.session.get(unanswered)))) {
      await chrome.storage.session.set({ [unanswered]: true });
      // Chrome opens none in a window that the user is not at: the player tells of it there.
      await openBubble(visit.tab).catch(() => {});
    }

    const said = await answer;
    if (said !== undefined) {
      await chrome.storage.session.remove(unanswered);
    }

    return said;
  } finally {
    answers.close();
    await setButton(visit.tab, "popup/index.html", "");
  }
}

export function forgetClosedTabs(): void {
  chrome.tabs.onRemoved.addListener(async (tab) => {
    const keys = await chrome.storage.session.getKeys();
    await chrome.storage.session.remove(keys.filter((key) => key.startsWith(`${tab}:`)));
  });
}

/** The last question of each tab: they come one at a time. */
const asking = new Map<number, Promise<unknown>>();

/** Whether the user lets these movies reach the server, asked now if never before, which `onAsk` is told. */
function letsReach(
  asked: Asked,
  port: number,
  visit: Visit,
  signal: AbortSignal,
  onAsk: () => void,
): Promise<boolean> {
  const isPublic = !isLocal(asked.host);
  const refused = noteOf(visit, "refused");
  const answer = (asking.get(visit.tab) ?? Promise.resolve()).then(async () => {
    const known = await isAllowed(asked, isPublic);
    // After a no, a page asks for nothing more until it is loaded again.
    const wasRefused = refused in (await chrome.storage.session.get(refused));
    if (known !== undefined || signal.aborted || wasRefused) {
      return known ?? false;
    }

    onAsk();
    const said = await ask(asked, port, isPublic, visit, signal);
    if (said === false) {
      await chrome.storage.session.set({ [refused]: true });
    }

    return said ?? false;
  });
  const settled = answer
    .catch(() => {})
    .then(() => {
      if (asking.get(visit.tab) === settled) {
        asking.delete(visit.tab);
      }
    });
  asking.set(visit.tab, settled);
  return answer;
}

/** That the relay is not there for it, which the user can change. */
class NoRelay extends Refused {}

/** The host to connect to; throws a Refused unless the relay and the user let these movies reach it. */
async function judge(
  request: SocketRequest,
  tab: number | undefined,
  signal: AbortSignal,
  onAsk: () => void,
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

  if (tab === undefined) {
    throw new Refused("it is in no tab, and so has nowhere to ask the user");
  }

  const found = await findRelay();
  if (!found?.isOurs) {
    throw new NoRelay("no relay runs for it");
  }

  // The relay judges the address that a name has; what is plainly local is not even asked about.
  if (isLocal(host) && !found.allow.includes(host)) {
    throw new NoRelay(`it is on a local network, and not named to the relay: --allow ${host}`);
  }

  // Not to be asked about for nothing.
  if (found.allow.length > 0 && !found.allow.some((pattern) => namesHost(pattern, host))) {
    throw new NoRelay(`the relay was started for other servers: --allow ${host}`);
  }

  const origins = request.askers.map((origin) => (origin === NOBODY ? "unknown" : origin));
  const asked = { page, movies: [...new Set(origins)].sort(), host };
  if (!(await letsReach(asked, port, { tab, visit: request.visit }, signal, onAsk))) {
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
        const host = await judge(message, sender.tab?.id, gone.signal, () =>
          answer({ kind: "asking" }),
        );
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
        answer({
          kind: "error",
          error: error instanceof Refused ? error.message : String(error),
          isRelays: error instanceof NoRelay,
        });
        end();
      }
    });
  });
}
