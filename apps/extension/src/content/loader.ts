// Loads files for the player, whose sandboxed frame has no origin of its own: the page's own site
// from here, as the page itself could, and any other through the background worker, by Flash's rules.
import type { FetchRequest, FetchResult } from "@swf2es/player";
import {
  type Asker,
  CROSS_SITE_PORT,
  type CrossSiteAnswer,
  type CrossSiteRequest,
} from "../shared/cross-site.ts";

/** What the player's host answers, as the port takes it, and always with the address it came from. */
export interface LoadResult extends FetchResult {
  url: string;
  bytes: Uint8Array<ArrayBuffer> | null;
}

class CrossSiteError extends Error {
  /** Whether the request may have reached the site. */
  readonly sent: boolean;

  constructor(message: string, sent: boolean) {
    super(message);
    this.sent = sent;
  }
}

/**
 * How another site is asked from the page: without the user's cookies or the page's address, and
 * as the worker does, at public addresses alone, whether or not the user lets the page itself
 * reach the local network.
 */
const AS_ANYONE: RequestInit & { targetAddressSpace: string } = {
  credentials: "omit",
  referrerPolicy: "no-referrer",
  targetAddressSpace: "public",
};

/** Whether `bytes` are a SWF's, by its first three: FWS, CWS or ZWS. */
const isSwf = (bytes: Uint8Array | null) =>
  bytes !== null && /^[FCZ]WS$/.test(String.fromCharCode(...bytes.subarray(0, 3)));

/**
 * Whose SWF an answer is: the site it came from, or nobody's where it is served as a file to
 * download. Flash Player, since 10, played none of those, as a site serves what its visitors
 * upload so, and a SWF among it would read the site as whoever looks at it. Ruffle plays them.
 */
function originOf(result: LoadResult): string {
  const { protocol, origin } = new URL(result.url);
  const isDownload = result.headers.some(
    ([name, value]) =>
      name.toLowerCase() === "content-disposition" && /^\s*attachment/i.test(value),
  );
  // blob: is of the page's origin, whose bytes may be anyone's.
  return isDownload || !/^https?:$/.test(protocol) ? NOBODY : origin;
}

/** An origin of no site, as a data: URL's is told. */
const NOBODY = "null";

/** The page's origin: nobody's in a frame whose sandbox took it away, which its address still names. */
const PAGE = self.origin;

let players = 0;

export class Loader {
  /** What the movie named with Security.loadPolicyFile. */
  readonly policyFiles = new Set<string>();
  readonly #player = players++;
  /** The movie, once it is here. */
  movie: LoadResult | null = null;
  /** The host whose saves the movie has; null for a movie of no site. */
  savesHost: string | null = null;
  /** Where the movie came from; null for none, as one a page gave as bytes. */
  #movieOrigin: string | null = null;
  /** Where else SWFs it loaded came from: any of them may be the one that asks. */
  readonly #otherOrigins = new Set<string>();
  /**
   * The movie's address for the player. Bytes a page gave are at the page's, without a query,
   * which would be FlashVars: saves are found by it, and a blob: URL is another at each visit.
   */
  readonly src: string;
  /** Where the movie is, until it is asked for. */
  #at: string | null;

  constructor(at: string) {
    this.#at = at;
    this.src = at.startsWith("blob:") ? new URL(location.pathname, location.href).href : at;
  }

  get asker(): Asker {
    return {
      player: this.#player,
      movieOrigin: this.#movieOrigin,
      otherOrigins: [...this.#otherOrigins],
    };
  }

  /** Whether all that plays is the page's own site's, and may ask as the page would. */
  get #ownSite(): boolean {
    return this.#movieOrigin === PAGE && this.#otherOrigins.size === 0;
  }

  async load(asked: FetchRequest, signal: AbortSignal): Promise<LoadResult> {
    // The movie once, and only the one the tag named: nothing in the frame may choose another to
    // be judged by.
    const at = asked.purpose === "movie" && asked.url === this.src ? this.#at : null;
    const isMovie = at !== null;
    const purpose = asked.purpose === "movie" && !isMovie ? "data" : asked.purpose;
    const url = at ?? asked.url;
    const { protocol, origin } = new URL(url);
    const request: FetchRequest = { ...asked, url, purpose };
    if (isMovie) {
      this.#at = null;
    }

    const result = await this.#load(request, protocol, origin, signal);
    const from = originOf(result);
    if (isMovie) {
      this.movie = result;
      this.#movieOrigin = from === NOBODY ? null : from;
      this.savesHost = URL.parse(from)?.host ?? null;
      if (protocol === "blob:") {
        result.url = this.src;
        this.savesHost = URL.parse(PAGE)?.host ?? null;
      }
    } else if (from !== this.#movieOrigin && isSwf(result.bytes)) {
      this.#otherOrigins.add(from);
    }

    return result;
  }

  async #load(
    request: FetchRequest,
    protocol: string,
    origin: string,
    signal: AbortSignal,
  ): Promise<LoadResult> {
    const isMovie = request.purpose === "movie";
    // blob: is for the movie alone, which a page may hand to Ruffle as bytes.
    if (protocol === "data:" || (isMovie && protocol === "blob:")) {
      return this.#fetch(request, { credentials: "omit" }, signal);
    }

    if (!/^https?:$/.test(protocol)) {
      throw new Error(`${protocol} addresses are not loaded`);
    }

    // The page's own site is asked with the user's cookies.
    if (request.method !== "GET" && request.method !== "POST") {
      throw new Error(`no ${request.method} request is sent for a movie`);
    }

    return this.#route(request, origin === PAGE, signal);
  }

  async #route(request: FetchRequest, toPage: boolean, signal: AbortSignal): Promise<LoadResult> {
    // A movie of another site, as a forum's users may embed, must not read this one as the
    // signed-in user: to it the page's site is another, like any.
    const asPage = request.purpose === "movie" || this.#ownSite;
    if (toPage && asPage) {
      try {
        return await this.#fetch(request, { credentials: "same-origin" }, signal);
      } catch (error) {
        // It may have been sent on to another site.
        if (request.method !== "GET" || signal.aborted) {
          throw error;
        }

        return this.#crossSite(request, signal).catch(() => Promise.reject(error));
      }
    }

    try {
      return await this.#crossSite(request, signal);
    } catch (error) {
      // What Flash's rules refuse, a site may still allow this page by CORS, which the browser
      // checks. That is the page's to use: not another site's SWF's.
      const again = request.method === "GET" || (error instanceof CrossSiteError && !error.sent);
      if (!asPage || toPage || !again || signal.aborted) {
        throw error;
      }

      return this.#fetch(request, AS_ANYONE, signal).catch(() => Promise.reject(error));
    }
  }

  async #fetch(request: FetchRequest, how: RequestInit, signal: AbortSignal): Promise<LoadResult> {
    const response = await fetch(request.url, {
      ...how,
      method: request.method,
      headers: request.headers.map(([name, value]) => [name, value]),
      body: request.body as Uint8Array<ArrayBuffer> | null,
      signal,
    });
    const wanted = response.ok || request.errorBody;
    return {
      url: response.url || request.url,
      status: response.status,
      headers: [...response.headers],
      bytes: wanted ? new Uint8Array(await response.arrayBuffer()) : null,
    };
  }

  #crossSite(request: FetchRequest, signal: AbortSignal): Promise<LoadResult> {
    return new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: CROSS_SITE_PORT });
      const abort = () => {
        port.disconnect();
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      const parts: Uint8Array<ArrayBuffer>[] = [];
      port.onMessage.addListener(async (answer: CrossSiteAnswer) => {
        if (answer.kind === "chunk") {
          parts.push(Uint8Array.fromBase64(answer.bytes));
          return;
        }

        signal.removeEventListener("abort", abort);
        port.disconnect();
        if (answer.kind === "error") {
          reject(new CrossSiteError(answer.error, answer.sent));
          return;
        }

        const { url, status, headers, read } = answer;
        const bytes = read ? new Uint8Array(await new Blob(parts).arrayBuffer()) : null;
        resolve({ url, status, headers, bytes });
      });
      port.onDisconnect.addListener(() =>
        reject(new CrossSiteError("the extension's worker stopped", true)),
      );
      port.postMessage({
        ...this.asker,
        purpose: request.purpose ?? "data",
        url: request.url,
        method: request.method,
        headers: request.headers.map(([name, value]) => [name, value]),
        body: request.body?.toBase64() ?? null,
        policyFiles: [...this.policyFiles],
      } satisfies CrossSiteRequest);
    });
  }
}
