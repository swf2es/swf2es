// Loads files for the player, whose sandboxed frame has no origin of its own: the page's own site
// from here, as the page itself could, and any other through the background worker, by Flash's rules.
import type { FetchRequest, FetchResult } from "@swf2es/player";
import {
  type Asker,
  CROSS_SITE_PORT,
  type CrossSiteAnswer,
  type CrossSiteRequest,
} from "../shared/cross-site.ts";
import { joined, read, withDeadline } from "../shared/limits.ts";
import { NOBODY, originOf } from "../shared/served.ts";

/** What the player's host answers, as the port takes it, and always with the address it came from. */
export interface LoadResult extends FetchResult {
  url: string;
  bytes: Uint8Array<ArrayBuffer> | null;
  /** Whose it is, if it is a SWF: an origin, or NOBODY. */
  origin: string;
}

class CrossSiteError extends Error {
  /** Whether the request may have reached the site. */
  readonly sent: boolean;

  constructor(message: string, sent: boolean) {
    super(message);
    this.sent = sent;
  }
}

/** The page's own request got no answer that the browser would let it see. */
class NoAnswer extends Error {}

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
    const movie = asked.purpose === "movie" && asked.url === this.src ? this.#at : null;
    const isMovie = movie !== null;
    const purpose = asked.purpose === "movie" && !isMovie ? "data" : asked.purpose;
    const url = movie ?? asked.url;
    const { protocol, origin: at } = new URL(url);
    const request: FetchRequest = { ...asked, url, purpose };
    if (isMovie) {
      this.#at = null;
    }

    const result = await this.#load(request, protocol, at, signal);
    const { origin: from } = result;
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
        // The site may have sent us on to another, which the browser does not tell but the worker
        // may follow. Asked for once more so is only what is to be shown: a script's own request
        // may do something each time.
        const isShown = request.purpose === "movie" || request.purpose === "content";
        if (!(error instanceof NoAnswer) || request.method !== "GET" || !isShown) {
          throw error;
        }

        return this.#crossSite(request, signal).catch(() => Promise.reject(error));
      }
    }

    try {
      return await this.#crossSite(request, signal);
    } catch (error) {
      // What Flash's rules refuse, a site may still allow this page by CORS, which the browser
      // checks. That is the page's to use: not another site's SWF's. Nothing is asked for twice.
      const isSent = !(error instanceof CrossSiteError) || error.sent;
      if (!asPage || toPage || isSent || signal.aborted) {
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
      signal: withDeadline(signal),
    }).catch((error) => {
      throw signal.aborted ? error : new NoAnswer(String(error));
    });
    const wanted = response.ok || request.errorBody;
    const parts: Uint8Array<ArrayBuffer>[] = [];
    if (wanted) {
      await read(response, (bytes) => parts.push(bytes));
    } else {
      await response.body?.cancel();
    }

    const url = response.url || request.url;
    const headers = [...response.headers];
    return {
      url,
      status: response.status,
      headers,
      bytes: wanted ? await joined(parts) : null,
      // Another site's headers by CORS lack those that tell. Nor would the worker believe it.
      origin: response.type === "cors" ? NOBODY : originOf(url, headers),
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

        const { url, status, headers } = answer;
        const bytes = answer.read ? await joined(parts) : null;
        resolve({ url, status, headers, bytes, origin: originOf(url, headers) });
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
