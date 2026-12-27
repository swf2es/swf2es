// A SWF's TCP socket between the content script and the worker: one chrome.runtime port a socket,
// closed with it. Ports carry JSON, so bytes are base64 (pieces in messages.ts).
import type { Asker } from "./cross-site.ts";

export const SOCKET_PORT = "socket";

/** The first message of the content script. Each after it is bytes to send. */
export interface SocketRequest extends Asker {
  host: string;
  port: number;
}

export type SocketAnswer =
  | { kind: "open" }
  | { kind: "data"; bytes: string }
  /** `error` is for the page's console: the SWF is told no more than that it failed. */
  | { kind: "error"; error: string };
