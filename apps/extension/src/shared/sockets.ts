// A SWF's TCP socket between a player's frame and the worker: one chrome.runtime port a socket,
// closed with it. Ports carry JSON, so bytes are base64 (pieces in messages.ts).

export const SOCKET_PORT = "socket";

/** The first message of the frame. Each after it is bytes to send. */
export interface SocketRequest {
  /** The origin of the page, or NOBODY. */
  page: string;
  /** Which visit of it: after a no, it asks for nothing more until it is loaded again. */
  visit: number;
  /** Where the movie and the SWFs it loaded came from, as with a request to another site. */
  askers: string[];
  host: string;
  port: number;
}

export type SocketAnswer =
  | { kind: "open" }
  /** The user is asked whether it may: until the next of these, or the port closes. */
  | { kind: "asking" }
  | { kind: "data"; bytes: string }
  /**
   * `error` is for the page's console, and for the user where it is about the relay, which is theirs
   * to start: the SWF is told no more than that it failed.
   */
  | { kind: "error"; error: string; isRelays?: boolean };
