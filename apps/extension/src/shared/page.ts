// What a page's content script and the frame it puts in a tag's place (player/frame.html) say to
// each other, over the one port that the script gives the frame. The script runs in the page's
// process, which the page may have taken over: it is told what to fetch and nothing else, and what
// it answers is the page's own or nobody's (player/loader.ts).
import type { FetchRequest } from "@swf2es/player";

/** Comes with the port. */
export interface Start {
  /** The tag's, `src` and `base` as whole addresses. */
  attributes: Record<string, string>;
  /** The page's address without its query. It is the page's word, and gives no right to anything. */
  page: string;
  /** Which visit of the page this is: when it was loaded. A no to a socket holds as long. */
  visit: number;
  /** Whether the user's colours are dark ones, which a frame has by its element, not by the user. */
  isDark: boolean;
}

/** The frame to the content script. */
export type ToPage =
  /** `asPage`: with the cookies of the page's own site; else as anyone, from another. */
  | { kind: "fetch"; id: number; request: FetchRequest; asPage: boolean }
  | { kind: "abort"; id: number }
  /** The frame goes, with its element or its page: Chrome tells nothing of a port's other end. */
  | { kind: "gone" };

export interface PageAnswer {
  url: string;
  status: number;
  headers: [string, string][];
  bytes: Uint8Array<ArrayBuffer> | null;
}

/** The content script to the frame. */
export interface FromPage {
  id: number;
  answer?: PageAnswer;
  error?: string;
  /** Whether there was no answer that the browser would let the page see. */
  isUnseen?: boolean;
}
