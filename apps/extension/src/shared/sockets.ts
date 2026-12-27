// A movie's TCP socket, between the content script and the background worker: one chrome.runtime
// port a socket, closed with it. Ports carry JSON, so bytes are base64.
import type { Asker } from "./cross-site";

export const SOCKET_PORT = "socket";

export type SocketRequest =
  | ({ kind: "connect"; host: string; port: number } & Asker)
  | { kind: "send"; bytes: string };

export type SocketAnswer =
  | { kind: "open" }
  | { kind: "data"; bytes: string }
  | { kind: "error"; error: string };

/** The answer of the window that asks the user. */
export interface PromptAnswer {
  prompt: string;
  allowed: boolean;
}
