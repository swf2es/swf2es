// What the extension's parts say with chrome.runtime's messages; a request to another site has a
// port of its own (cross-site.ts). They carry JSON, so bytes are base64.
import type { Settings } from "./settings.ts";

/** The popup to every frame of a page: play what is here, whatever the switches say, until it is left. */
export const PLAY_ONCE = "play-once";
/** The worker to a page's top frame, for another of its frames: whether PLAY_ONCE was sent. */
export const ASK_ONCE = "ask-once";
/** The worker to every frame: the switches are not as they were. */
export const SETTINGS_CHANGED = "settings-changed";

/** What is to be played. */
export type Wanted = Pick<Settings, "flash" | "ruffle">;

/** A content script to the worker, which knows itself what page and what movie it is about. */
export type Question =
  /** What to play in its frame: a Wanted. */
  | { kind: "wanted" }
  /** Whether its players are to smooth animations. */
  | { kind: "smooth" }
  /** The saves of the site of the movie that one of its players has: [key, bytes][]. */
  | { kind: "saves"; player: number }
  /** To keep one of those, or none where `bytes` is null: null, or why it was not. */
  | { kind: "save"; player: number; key: string; bytes: string | null }
  /** Whether that site's crossdomain.xml lets SWFs from `to` read it. */
  | { kind: "grants"; player: number; to: string };

export interface Answers {
  wanted: Wanted;
  smooth: boolean;
  saves: [key: string, bytes: string][];
  save: string | null;
  grants: boolean;
}

/** Bytes to a message, of which Chrome takes 64 MB: a multiple of 3, though each is decoded by itself. */
const PIECE = 3 * 1024 * 1024;

/** `bytes` as base64, in as many messages as they need. */
export function* pieces(bytes: Uint8Array): Generator<string> {
  for (let at = 0; at < bytes.length; at += PIECE) {
    yield bytes.subarray(at, at + PIECE).toBase64();
  }
}

export async function askWorker<T extends Question>(question: T): Promise<Answers[T["kind"]]> {
  const { value, error } = await chrome.runtime.sendMessage(question);
  if (error) {
    throw new Error(error);
  }

  return value;
}
