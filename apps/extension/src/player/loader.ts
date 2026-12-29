// Loads files for the player: the page's own site through its content script, as the page itself
// could, and any other through the background worker, by Flash's rules. It runs in the player's
// frame (frame.ts), in the extension's process, and keeps there what decides whose saves and
// whose data the movie may have: where each SWF came from.
import { isSwf } from "@swf2es/format";
import type { FetchRequest } from "@swf2es/player";
import {
  CROSS_SITE_PORT,
  type CrossSiteAnswer,
  type CrossSiteRequest,
} from "../shared/cross-site.ts";
import { joined } from "../shared/limits.ts";
import { askWorker } from "../shared/messages.ts";
import type { PageAnswer } from "../shared/page.ts";
import { NOBODY, originOf } from "../shared/served.ts";
import type { ToPlayer } from "./messages.ts";
import { MovieSaves } from "./saves.ts";

/** The page a player is in. */
export interface PlayersPage {
  /** Whose it is by Chrome's word: NOBODY's where a sandbox took its origin away. */
  origin: string;
  /** Where it says it is, without a query. */
  address: string;
  /** Has its content script fetch something: with the page's cookies on its own site, or as anyone. */
  fetch(request: FetchRequest, asPage: boolean, signal: AbortSignal): Promise<PageAnswer>;
}

/** What the player's host answers, as the port takes it, and always with the address it came from. */
export interface LoadResult extends PageAnswer {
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
export class NoAnswer extends Error {}

export class Loader {
  /** What the movie named with Security.loadPolicyFile. */
  readonly policyFiles = new Set<string>();
  /** The movie, once it is here. */
  movie: LoadResult | null = null;
  /** Where the movie came from: an origin, or NOBODY. */
  #movieOrigin: string = NOBODY;
  readonly #came = Promise.withResolvers<void>();
  /** Whose the movie is: its origin's, or the page's own for bytes that the page gave it. */
  #site: string | null = null;
  /** Its saves; null where none are kept: for nobody's movie, and in a page without an origin. */
  saves: MovieSaves | null = null;
  /** Where else SWFs it loaded came from: any of them may be the one that asks. */
  readonly #otherOrigins = new Set<string>();
  /** Whether the movie has data that was asked for with the user's cookies. */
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
  readonly #page: PlayersPage;
  readonly #tell: (message: ToPlayer) => void;

  constructor(at: string, page: PlayersPage, tell: (message: ToPlayer) => void) {
    this.#at = at;
    this.#page = page;
    this.#tell = tell;
    this.src = at.startsWith("blob:") ? page.address : at;
  }

  /**
   * Where the movie and the SWFs it loaded came from. The player does not tell which of them asks
   * for something, so all must be allowed it.
   */
  get askers(): string[] {
    return [this.#movieOrigin, ...this.#otherOrigins];
  }

  /** When it is known whose the movie is, or that there is none. */
  get came(): Promise<void> {
    return this.#came.promise;
  }

  /** Whether all that plays may read the page's own site, and so may ask it with the user's cookies. */
  get #asUser(): boolean {
    return this.#isOfPage(this.#movieOrigin) && !this.#isShared;
  }

  /** NOBODY's page has no site of its own. */
  #isOfPage(origin: string): boolean {
    return origin !== NOBODY && origin === this.#page.origin;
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

    const isUsersData = purpose === "data" && this.#isOfPage(at) && this.#asUser;
    const loading = this.#load(request, protocol, at, signal);
    if (isMovie) {
      loading.catch(() => this.#came.resolve());
    }

    const result = await loading;
    const { origin: from } = result;
    if (isMovie) {
      this.movie = result;
      // Else a page could have any site's saves given out that serves a text, by naming that.
      this.#movieOrigin = isSwf(result.bytes ?? []) ? from : NOBODY;
      this.#site = this.#movieOrigin === NOBODY ? null : this.#movieOrigin;
      if (protocol === "blob:") {
        result.url = this.src;
        this.#site = this.#page.origin;
      }

      if (this.#site !== null && this.#page.origin !== NOBODY) {
        const movie = { origin: this.#site, path: new URL(result.url).pathname };
        this.saves = new MovieSaves(movie, this.#tell);
      }

      this.#came.resolve();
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
      (await askWorker({ kind: "grants", origin: this.#site, to: swf.origin }).catch(() => false));
    if (!isGranted) {
      const why = `it is not of ${this.#site}, whose crossdomain.xml does not let it read that site`;
      const isApart = !this.#hasSecrets && ((await this.saves?.keepApart()) ?? true);
      // Data of the user's may have come meanwhile.
      if (!isApart || this.#hasSecrets) {
        console.warn(
          `swf2es: ${swf.url} was not loaded: ${why}, and the movie has saves or data of the user's from there`,
        );
        throw new Error("a SWF that the movie's site does not let read it");
      }

      const saves = this.saves?.isKept
        ? "its saves are kept apart from that site's"
        : "what it saves lasts only while the page is open";
      console.warn(
        `swf2es: ${swf.url}: ${why}, so from here on the movie is given no cookies, and ${saves}`,
      );
      this.#isShared = true;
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
      return this.#fromPage(request, true, signal);
    }

    if (!/^https?:$/.test(protocol)) {
      throw new Error(`${protocol} addresses are not loaded`);
    }

    // The page's own site is asked with the user's cookies.
    if (request.method !== "GET" && request.method !== "POST") {
      throw new Error(`no ${request.method} request is sent for a movie`);
    }

    return this.#route(request, this.#isOfPage(origin), signal);
  }

  async #route(request: FetchRequest, toPage: boolean, signal: AbortSignal): Promise<LoadResult> {
    // A movie of another site, as a forum's users may embed, must not read this one as the
    // signed-in user: to it the page's site is another, like any.
    const asPage = request.purpose === "movie" || this.#asUser;
    if (toPage && asPage) {
      try {
        return await this.#fromPage(request, true, signal);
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

      return this.#fromPage(request, false, signal).catch(() => Promise.reject(error));
    }
  }

  /** What the page's side answers is the page's own or nobody's, whatever it says. */
  async #fromPage(
    request: FetchRequest,
    asPage: boolean,
    signal: AbortSignal,
  ): Promise<LoadResult> {
    const { url, status, headers, bytes } = await this.#page.fetch(request, asPage, signal);
    const origin = originOf(url, headers);
    // Another site's headers by CORS lack those that tell.
    const isPages = asPage && this.#isOfPage(origin);
    return { url, status, headers, bytes, origin: isPages ? origin : NOBODY };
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
        askers: request.purpose === "movie" ? [] : this.askers,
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
