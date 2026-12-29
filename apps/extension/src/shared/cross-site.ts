// What a player's frame and the background worker say to each other for a request to another
// site: one chrome.runtime port a request, closed to abort it. Ports carry JSON, so bytes are base64.
import type { FetchPurpose } from "@swf2es/player";

export const CROSS_SITE_PORT = "cross-site";

export interface CrossSiteRequest {
  /**
   * Where the movie and the SWFs it loaded came from, NOBODY for one of no site. The player does
   * not tell which of them asks, so all must be allowed what one asks. None for the movie itself.
   */
  askers: string[];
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
