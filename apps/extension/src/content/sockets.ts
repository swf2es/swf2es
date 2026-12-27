// Carries the frame's sockets to the background worker, which has the relay.
import type { Asker } from "../shared/cross-site";
import { SOCKET_PORT, type SocketAnswer, type SocketRequest } from "../shared/sockets";

export type SocketMessage =
  | { kind: "socket-connect"; id: number; host: string; port: number }
  | { kind: "socket-send"; id: number; bytes: Uint8Array }
  | { kind: "socket-close"; id: number };

/** What the frame is told of one of its sockets. */
export interface SocketEvent {
  kind: "socket";
  id: number;
  event: SocketAnswer["kind"] | "close";
  bytes?: Uint8Array;
}

/** A page's sockets at a time: more than any game's. */
const MOST = 32;

export class Sockets {
  readonly #open = new Map<number, chrome.runtime.Port>();

  readonly #asker: () => Asker;
  readonly #tell: (event: SocketEvent) => void;

  constructor(asker: () => Asker, tell: (event: SocketEvent) => void) {
    this.#asker = asker;
    this.#tell = tell;
  }

  receive(message: SocketMessage): void {
    const { id } = message;
    const port = this.#open.get(id);
    const post = (request: SocketRequest) => this.#open.get(id)?.postMessage(request);
    if (message.kind === "socket-send") {
      post({ kind: "send", bytes: message.bytes.toBase64() });
    } else if (message.kind === "socket-close") {
      this.#open.delete(id);
      port?.disconnect();
    } else if (!port) {
      if (this.#open.size >= MOST) {
        this.#tell({ kind: "socket", id, event: "error" });
        this.#tell({ kind: "socket", id, event: "close" });
        return;
      }

      const opened = chrome.runtime.connect({ name: SOCKET_PORT });
      this.#open.set(id, opened);
      opened.onMessage.addListener((answer: SocketAnswer) => {
        if (answer.kind === "error") {
          console.warn(`swf2es: socket to ${message.host}:${message.port}: ${answer.error}`);
        }

        const bytes = answer.kind === "data" ? Uint8Array.fromBase64(answer.bytes) : undefined;
        this.#tell({ kind: "socket", id, event: answer.kind, bytes });
      });
      opened.onDisconnect.addListener(() => {
        if (this.#open.delete(id)) {
          this.#tell({ kind: "socket", id, event: "close" });
        }
      });
      post({ kind: "connect", host: message.host, port: message.port, ...this.#asker() });
    }
  }

  close(): void {
    for (const port of this.#open.values()) {
      port.disconnect();
    }

    this.#open.clear();
  }
}
