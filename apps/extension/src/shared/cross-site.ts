// What the content script and the background worker say to each other for a request to another
// site: one chrome.runtime port a request, closed to abort it. Ports carry JSON, so bytes are base64.
import type { FetchPurpose } from "@swf2es/player";

export const CROSS_SITE_PORT = "cross-site";

/** How many files named with Security.loadPolicyFile are asked for one movie. */
export const MAX_POLICY_FILES = 64;

/** Whose SWFs ask for something. */
export interface Asker {
  /** Which of the document's players asks. */
  player: number;
  /**
   * Where the content script has its movie from. Believed only where it is the page's own origin,
   * or what the worker itself loaded; null for a movie of no origin, as one given as bytes.
   */
  movieOrigin: string | null;
  /**
   * Where else the SWFs it loaded came from. The player does not tell which of them asks, so all
   * must be allowed what one asks.
   */
  otherOrigins: string[];
}

export interface CrossSiteRequest extends Asker {
  purpose: FetchPurpose;
  url: string;
  method: string;
  headers: [string, string][];
  body: string | null;
  /** The policy files the movie named with Security.loadPolicyFile. */
  policyFiles: string[];
}

export type CrossSiteAnswer =
  | { kind: "chunk"; bytes: string }
  | { kind: "end"; url: string; status: number; headers: [string, string][]; read: boolean }
  /** `sent`: whether the request may have reached the site, so that a POST is not repeated. */
  | { kind: "error"; error: string; sent: boolean };
