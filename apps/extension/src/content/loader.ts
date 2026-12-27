// Loads files for the player, whose sandboxed frame has no origin of its own: the page's own site
// from here, as the page itself could, and any other through the background worker, by Flash's rules.
import { isSwf } from "@swf2es/format";
import type { FetchRequest, FetchResult } from "@swf2es/player";
import {
  type Asker,
  CROSS_SITE_PORT,
  type CrossSiteAnswer,
  type CrossSiteRequest,
} from "../shared/cross-site.ts";
import { joined, read, withDeadline } from "../shared/limits.ts";
import { askWorker } from "../shared/messages.ts";
import { NOBODY, originOf } from "../shared/served.ts";

/** What the player's host answers, as the port takes it, and always with the address it came from. */
export interface LoadResult extends FetchResult {
  url: string;
  bytes: Uint8Array<ArrayBuffer> | null;
  /** Whose it is, if it is a SWF: an origin, or NOBODY. */
  origin: string;
  /** Whether it is a SWF that the movie's saves are to be kept from. */
  isStrange?: boolean;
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

/** The page's origin: nobody's in a frame whose sandbox took it away, which its address still names. */
const PAGE = self.origin;

let players = 0;

export class Loader {
  /** What the movie named with Security.loadPolicyFile. */
  readonly policyFiles = new Set<string>();
  /** Which of the page's players it is. */
  readonly player = players++;
  /** The movie, once it is here. */
  movie: LoadResult | null = null;
  /** Where the movie came from; null for nobody's. */
  #movieOrigin: string | null = null;
  /** Whose saves the movie has: its origin's, or the page's own for bytes that the page gave it. */
  #site: string | null = null;
  /** Where else SWFs it loaded came from: any of them may be the one that asks. */
  readonly #otherOrigins = new Set<string>();
  /** Whether the movie has read its saves, or data that was asked for with the user's cookies. */
  #hasSecrets = false;
  /** Whether it shares its memory with a SWF that its site does not let read it. */
  #isShared = false;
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
      player: this.player,
      isNobodys: this.#movieOrigin === null,
      otherOrigins: [...this.#otherOrigins],
    };
  }

  /** Whether the movie may read and keep saves. A page that is sandboxed leaves it no storage. */
  get hasSaves(): boolean {
    return this.#site !== null && PAGE !== NOBODY && !this.#isShared;
  }

  /** Told before the movie is given the first of them. */
  readSaves(): void {
    this.#hasSecrets = true;
  }

  /** Whether all that plays may read the page's own site, and so may ask it with the user's cookies. */
  get #asUser(): boolean {
    return this.#movieOrigin === PAGE && !this.#isShared;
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

    const isUsersData = purpose === "data" && at === PAGE && this.#asUser;
    const result = await this.#load(request, protocol, at, signal);
    const { origin: from } = result;
    if (isMovie) {
      this.movie = result;
      this.#movieOrigin = from === NOBODY ? null : from;
      this.#site = this.#movieOrigin;
      if (protocol === "blob:") {
        result.url = this.src;
        this.#site = PAGE;
      }
    } else if (isUsersData) {
      if (this.#isShared) {
        throw new Error("another site's SWF came in before it");
      }

      this.#hasSecrets = true;
    } else if (purpose === "content" && from !== this.#site && isSwf(result.bytes ?? [])) {
      await this.#letIn(result);
    }

    return result;
  }

  /**
   * Lets another site's SWF in with the movie. Flash kept the two apart; here they share one
   * player's memory, so what the movie's site gives this user alone and such a SWF are not both
   * let in, whichever comes first, but where that site lets the SWF's read it anyway.
   */
  async #letIn(swf: LoadResult): Promise<void> {
    const isGranted =
      this.#isShared ||
      this.#site === null ||
      (await askWorker({ kind: "grants", player: this.player, to: swf.origin }).catch(() => false));
    if (!isGranted) {
      const why = `it is not of ${this.#site}, whose crossdomain.xml does not let it read that site`;
      if (this.#hasSecrets) {
        console.warn(
          `swf2es: ${swf.url} was not loaded: ${why}, and the movie has read its saves or data of the user's`,
        );
        throw new Error("a SWF that the movie's site does not let read it");
      }

      console.warn(
        `swf2es: ${swf.url}: ${why}, so the movie has no saves and no cookies from here on`,
      );
      this.#isShared = true;
      swf.isStrange = true;
    }

    this.#otherOrigins.add(swf.origin);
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
    const asPage = request.purpose === "movie" || this.#asUser;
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
      const isPages = asPage && this.#otherOrigins.size === 0;
      if (!isPages || toPage || isSent || signal.aborted) {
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
