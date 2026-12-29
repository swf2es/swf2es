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

/** What saves are found by: the site a movie came from, and its path there. */
export interface Movie {
  origin: string;
  path: string;
}

/** One that was given its saves, and how often its site's had been deleted by then. */
export interface GivenMovie extends Movie {
  deletions: number;
}

/** Where a movie's saves are: among its site's, or in a box of its own, apart from those. */
export type Place = "site" | "box";

/**
 * Why a save is not kept: its site's were deleted since the movie was given them. The movie still
 * has them in mind, and would write them back.
 */
export const DELETED = "its site's saves were deleted in the settings";

/**
 * What a player's frame may. It is the extension's own page, in the extension's process, so the
 * worker takes its word for whose movie it plays.
 */
export type FrameQuestion =
  /** The saves a movie is to have. */
  | { kind: "saves"; movie: Movie }
  /** To keep one of those, or none where `bytes` is null: null, or why it was not. */
  | { kind: "save"; movie: GivenMovie; isBox: boolean; key: string; bytes: string | null }
  /** To note that a movie has saves of its site's, and is to have no box. */
  | { kind: "keeps-site"; movie: GivenMovie }
  /** To give a movie a box, those of its site's saves in it that it made itself: what is there. */
  | { kind: "box"; movie: GivenMovie; keys: string[] }
  /** Whether the crossdomain.xml of the site at `origin` lets SWFs from `to` read it. */
  | { kind: "grants"; origin: string; to: string };

/** What the settings page may. */
export type SettingsQuestion =
  /** How many bytes each site has saved, its movies' boxes included. */
  { kind: "sizes" } | { kind: "delete-saves"; origin: string };

export type Question = PageQuestion | FrameQuestion | SettingsQuestion;

export interface Saved {
  saves: [key: string, bytes: string][];
  /** Null where that is not settled yet. */
  place: Place | null;
  /** How much of the site's room all its other saves take. */
  others: number;
  /** How often they were deleted (GivenMovie). */
  deletions: number;
}

export interface Answers {
  wanted: Wanted;
  saves: Saved;
  save: string | null;
  "keeps-site": null;
  box: Saved;
  grants: boolean;
  sizes: [origin: string, bytes: number][];
  "delete-saves": null;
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
