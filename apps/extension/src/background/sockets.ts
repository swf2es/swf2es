// Movies' TCP sockets, which a browser has none of, through the relay the user named. The relay
// connects wherever it is told, so each game asks the user once for each server.
import { badPort } from "@swf2es/player-hosts/addresses";
import type { Asker } from "../shared/cross-site";
import {
  ownRelayRuns,
  readGrant,
  readRelay,
  relayFor,
  type SocketGrant,
  writeGrant,
} from "../shared/relay";
import {
  type PromptAnswer,
  SOCKET_PORT,
  type SocketAnswer,
  type SocketRequest,
} from "../shared/sockets";
import { bareHost, isLocal, Refused } from "./addresses";
import { movieOrigin } from "./cross-site";

/** A relay may take this long to reach the server. */
const CONNECT_DEADLINE = 30_000;

/** Documents whose question was answered no, or closed: they ask no more. */
const REFUSED = "sockets-refused";

type Asked = Omit<SocketGrant, "allowed">;

/** Shows the question in a window of its own, which no page can cover or click; null if closed. */
async function prompt(asked: Asked, port: number): Promise<boolean | null> {
  const id = crypto.randomUUID();
  const query = new URLSearchParams({
    id,
    page: asked.page,
    movies: asked.movies.join(" "),
    server: `${asked.host}:${port}`,
  });
  const window = await chrome.windows.create({
    url: `${chrome.runtime.getURL("src/prompt/index.html")}?${query}`,
    type: "popup",
    width: 440,
    height: 330,
  });
  return new Promise((resolve) => {
    const done = (answer: boolean | null) => {
      chrome.runtime.onMessage.removeListener(answered);
      chrome.windows.onRemoved.removeListener(closed);
      resolve(answer);
    };
    const answered = (message: PromptAnswer, sender: chrome.runtime.MessageSender) => {
      // A page's content script can send messages too.
      if (sender.origin === location.origin && message.prompt === id) {
        done(message.allowed);
      }
    };
    const closed = (id: number) => {
      if (id === window?.id) {
        done(null);
      }
    };
    chrome.runtime.onMessage.addListener(answered);
    chrome.windows.onRemoved.addListener(closed);
  });
}

let asking: Promise<unknown> = Promise.resolve();

/** Whether the user lets these movies reach the host, asked if it was not; one question at a time. */
function allowed(asked: Asked, port: number, documentId: string, signal: AbortSignal) {
  const answer = asking.then(async () => {
    const known = await readGrant(asked);
    if (known) {
      return known.allowed;
    }

    const refused: string[] =
      ((await chrome.storage.session.get(REFUSED))[REFUSED] as string[]) ?? [];
    if (signal.aborted || refused.includes(documentId)) {
      return false;
    }

    const answer = await prompt(asked, port);
    if (answer !== null) {
      await writeGrant({ ...asked, allowed: answer });
    }

    if (answer !== true) {
      await chrome.storage.session.set({ [REFUSED]: [...refused, documentId].slice(-200) });
    }

    return answer === true;
  });
  asking = answer.catch(() => {});
  return answer;
}

/** The relay's address for what is asked, once the user allows it. */
async function relayUrl(
  request: { host: string; port: number } & Asker,
  sender: chrome.runtime.MessageSender,
  signal: AbortSignal,
): Promise<string> {
  const { port } = request;
  const target = /[\s/\\?#@%]/.test(request.host)
    ? null
    : URL.parse(`http://${request.host.includes(":") ? `[${request.host}]` : request.host}/`);
  if (!target || target.port || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Refused("not a server's address");
  }

  // Mail, shell and such: no game's.
  if (port < 1024 && badPort(port)) {
    throw new Refused(`port ${port} is not for games`);
  }

  const host = bareHost(target);
  const relay = relayFor(await readRelay(), host, port);
  // As a user's own game server is: reached only where a rule names it.
  if (isLocal(host) && !relay.named) {
    throw new Refused(`${host} is on a local network, and no relay is set for it by name`);
  }

  if (relay.own && !(await ownRelayRuns())) {
    throw new Refused(
      `no relay for ${host}:${port}. Start one with: pnpm --filter @swf2es/relay start`,
    );
  }

  // "null" is every sandboxed page's: one's answer would be all others' too.
  const page = sender.origin;
  if (!page || page === "null") {
    throw new Refused("a page without an address of its own has no sockets");
  }

  const first = await movieOrigin(sender, request);
  const movies = [
    ...new Set([first, ...request.otherOrigins].map((origin) => origin ?? "unknown")),
  ];
  const asked = { page, movies, host };
  if (!(await allowed(asked, port, sender.documentId ?? "", signal))) {
    throw new Refused(`${host} was not allowed`);
  }

  return relay.url;
}

export function serveSockets(): void {
  chrome.runtime.onConnect.addListener((port) => {
    const { sender } = port;
    if (port.name !== SOCKET_PORT) {
      return;
    }

    if (sender?.id !== chrome.runtime.id || !sender.tab) {
      port.disconnect();
      return;
    }

    const closed = new AbortController();
    let socket: WebSocket | null = null;
    let asked = false;
    // Chrome stops a worker 30 s after its last event, and with it its sockets.
    const awake = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
    const answer = (message: SocketAnswer) => {
      if (!closed.signal.aborted) {
        port.postMessage(message);
      }
    };
    const close = () => {
      if (!closed.signal.aborted) {
        closed.abort();
        clearInterval(awake);
        socket?.close();
        port.disconnect();
      }
    };
    port.onDisconnect.addListener(close);
    port.onMessage.addListener(async (request: SocketRequest) => {
      if (request.kind === "send") {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(Uint8Array.fromBase64(request.bytes));
        }

        return;
      }

      if (asked) {
        return;
      }

      asked = true;
      try {
        const url = await relayUrl(request, sender, closed.signal);
        if (closed.signal.aborted) {
          return;
        }

        socket = new WebSocket(url);
      } catch (error) {
        answer({ kind: "error", error: error instanceof Error ? error.message : String(error) });
        close();
        return;
      }

      socket.binaryType = "arraybuffer";
      let opened = false;
      const late = setTimeout(() => {
        answer({ kind: "error", error: "the relay did not answer" });
        close();
      }, CONNECT_DEADLINE);
      socket.onopen = () => {
        opened = true;
        clearTimeout(late);
        answer({ kind: "open" });
      };
      socket.onmessage = ({ data }) => {
        if (data instanceof ArrayBuffer) {
          answer({ kind: "data", bytes: new Uint8Array(data).toBase64() });
        } else {
          answer({ kind: "error", error: "the relay sent text, not bytes" });
          close();
        }
      };
      socket.onclose = () => {
        clearTimeout(late);
        if (!opened) {
          answer({ kind: "error", error: "the relay could not be reached, or refused" });
        }

        close();
      };
    });
  });
}
