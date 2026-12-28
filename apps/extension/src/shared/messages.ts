// What the extension's parts say with chrome.runtime's messages; a request to another site has a
// port of its own (cross-site.ts). They carry JSON, so bytes are base64.
import type { Settings } from "./settings.ts";

/** The popup to every frame of a page: play what is here, whatever the switches say, until it is left. */
export const PLAY_ONCE = "play-once";
/** The worker to a page's top frame, for another of its frames: whether PLAY_ONCE was sent. */
export const ASK_ONCE = "ask-once";
/** The worker to every frame of a page: the switches are not as they were. */
export const SETTINGS_CHANGED = "settings-changed";

/** What is to be played. */
export type Wanted = Pick<Settings, "flash" | "ruffle">;

/** What a content script may ask the worker, which knows itself what page it is about. */
export type PageQuestion =
  /** What to play in its frame: a Wanted. */
  { kind: "wanted" };

/**
 * What a player's frame may. It is the extension's own page, in the extension's process, so the
 * worker takes its word for whose movie it plays.
 */
export type FrameQuestion =
  /** The saves of the site at `origin`: [key, bytes][]. */
  | { kind: "saves"; origin: string }
  /** To keep one of those, or none where `bytes` is null: null, or why it was not. */
  | { kind: "save"; origin: string; key: string; bytes: string | null }
  /** Whether that site's crossdomain.xml lets SWFs from `to` read it. */
  | { kind: "grants"; origin: string; to: string };

export type Question = PageQuestion | FrameQuestion;

export interface Answers {
  wanted: Wanted;
  saves: [key: string, bytes: string][];
  save: string | null;
  grants: boolean;
}

export async function askWorker<T extends Question>(question: T): Promise<Answers[T["kind"]]> {
  const { value, error } = await chrome.runtime.sendMessage(question);
  if (error) {
    throw new Error(error);
  }

  return value;
}
