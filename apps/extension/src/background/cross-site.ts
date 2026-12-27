// Loads what a movie asks of other sites, by Flash's rules in place of CORS: anything may be
// shown, but data is read only where the site's crossdomain.xml grants it to the movie's site.
//
// Whoever wrote the movie or the page decides what is asked here, so every request
//  - goes without the user's cookies, credentials or address of the page;
//  - goes to public addresses only. Chrome holds each connection to that, a redirect's and a
//    name's that resolves to a local address among them (targetAddressSpace);
//  - is judged by where this worker loaded the movie from, not by what the page's process says.
import {
  allowsAccess,
  allowsHeaders,
  forbiddenHeader,
  namedPolicyFile,
  requesterOf,
  sitePolicies,
  type UrlPolicy,
  urlPolicyOf,
} from "@swf2es/player-hosts/policy";
import {
  type Asker,
  CROSS_SITE_PORT,
  type CrossSiteAnswer,
  type CrossSiteRequest,
  MAX_POLICY_FILES,
} from "../shared/cross-site.ts";
import { NOBODY, originOf } from "../shared/served.ts";
import { publicUrl, Refused } from "./addresses.ts";

const MAX_RESPONSE = 128 * 1024 * 1024;
const MAX_POLICY = 1024 * 1024;
/** How many sites' policy files are kept. */
const MAX_POLICIES = 512;
const DEADLINE = 300_000;
const POLICY_DEADLINE = 10_000;
const POLICY_KEPT = 300_000;
/** Bytes to a message; a multiple of 3, though each is decoded by itself. */
const CHUNK = 3 * 1024 * 1024;

/** Whether Chrome knows targetAddressSpace: one that does not would ignore it and reach anywhere. */
const holdsToPublic = (() => {
  try {
    new Request("https://example.com/", { targetAddressSpace: "?" } as RequestInit);
    return false;
  } catch {
    return true;
  }
})();

/** Every request this worker sends for a movie or its policy files goes through here. */
function fetchPublic(url: URL, options: RequestInit): Promise<Response> {
  if (!holdsToPublic) {
    throw new Refused("this Chrome cannot hold a request to public addresses");
  }

  return fetch(url, {
    ...options,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    targetAddressSpace: "public",
  } as RequestInit);
}

/** Gives the body to `take` as it comes, up to `max` bytes. */
async function read(response: Response, max: number, take: (bytes: Uint8Array) => void) {
  let size = 0;
  const reader = response.body?.getReader();
  for (;;) {
    const { done, value } = (await reader?.read()) ?? { done: true, value: undefined };
    if (done) {
      return;
    }

    size += value.length;
    if (size > max) {
      await reader?.cancel();
      throw new Error(`more than ${max} bytes`);
    }

    take(value);
  }
}

const policies = new Map<string, { until: number; policy: Promise<UrlPolicy | null> }>();

async function fetchPolicy(url: URL): Promise<UrlPolicy | null> {
  try {
    const response = await fetchPublic(publicUrl(url.href), {
      redirect: "error",
      signal: AbortSignal.timeout(POLICY_DEADLINE),
    });
    const parts: Uint8Array<ArrayBuffer>[] = [];
    await read(response, MAX_POLICY, (bytes) => parts.push(new Uint8Array(bytes)));
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    return urlPolicyOf(url, response.status, [...response.headers], bytes);
  } catch {
    // Not reached: none for this request, and the next asks again.
    policies.delete(url.href);
    return null;
  }
}

function policyAt(url: URL): Promise<UrlPolicy | null> {
  const now = Date.now();
  for (const [key, { until }] of policies) {
    if (until < now) {
      policies.delete(key);
    }
  }

  const kept = policies.get(url.href);
  if (kept) {
    return kept.policy;
  }

  // The oldest goes: a movie may ask for any number.
  for (const oldest of policies.keys()) {
    if (policies.size < MAX_POLICIES) {
      break;
    }

    policies.delete(oldest);
  }

  const policy = fetchPolicy(url);
  policies.set(url.href, { until: now + POLICY_KEPT, policy });
  return policy;
}

/** Throws unless SWFs from each of `origins` may do with `url` what `request` asks. */
async function judge(
  url: URL,
  origins: (string | null)[],
  request: CrossSiteRequest,
): Promise<void> {
  for (const origin of origins) {
    await judgeOne(url, origin, request);
  }
}

async function judgeOne(url: URL, origin: string | null, request: CrossSiteRequest): Promise<void> {
  if (url.origin === origin || request.purpose === "movie") {
    return;
  }

  const custom = customHeaders(request);
  if (request.purpose !== "data" && custom.length === 0) {
    return;
  }

  // One of no origin is reached by a grant to everyone alone.
  const requester = requesterOf(origin === null ? null : URL.parse(origin));
  const named = request.policyFiles
    .slice(0, MAX_POLICY_FILES)
    .map(namedPolicyFile)
    .flatMap((file) => (file?.kind === "url" ? [file.url] : []));
  const granted = await sitePolicies(url, named, policyAt);
  if (request.purpose === "data" && !allowsAccess(granted, requester, url)) {
    throw new Refused(`no policy file on ${url.origin} lets a movie from ${origin} read it`);
  }

  if (custom.length > 0 && !allowsHeaders(granted, requester, url, custom)) {
    throw new Refused(`no policy file on ${url.origin} lets a movie from ${origin} send ${custom}`);
  }
}

const customHeaders = (request: CrossSiteRequest) =>
  request.headers.map(([name]) => name.toLowerCase()).filter((name) => name !== "content-type");

/** Where this worker loaded each player's movie from, kept while the browser runs: a worker does not. */
const movieKey = (sender: chrome.runtime.MessageSender, player: number) =>
  `movie:${sender.tab?.id}:${sender.documentId}:${player}`;

async function movieOrigin(
  sender: chrome.runtime.MessageSender,
  request: Asker,
): Promise<string | null> {
  if (request.movieOrigin === null) {
    return null;
  }

  const key = movieKey(sender, request.player);
  const loaded = (await chrome.storage.session.get<Record<string, string>>(key))[key];
  // A movie the page's process loaded elsewhere by itself is of no origin we know.
  const origin = loaded ?? (request.movieOrigin === sender.origin ? sender.origin : NOBODY);
  return origin === NOBODY ? null : origin;
}

async function serve(
  request: CrossSiteRequest,
  sender: chrome.runtime.MessageSender,
  signal: AbortSignal,
  answer: (answer: CrossSiteAnswer) => void,
  /** Told as the request goes out. */
  sending: () => void,
): Promise<void> {
  const url = publicUrl(request.url);
  if (request.method !== "GET" && request.method !== "POST") {
    throw new Refused(`no ${request.method} request is sent for a movie`);
  }

  const forbidden = request.headers.find(([name]) => forbiddenHeader(name));
  if (forbidden) {
    throw new Refused(`a movie may not send the header ${forbidden[0]}`);
  }

  const isMovie = request.purpose === "movie";
  const key = movieKey(sender, request.player);
  if (isMovie) {
    // A player has one movie, whose origin all it asks later is judged by.
    const plain = request.method === "GET" && request.headers.length === 0;
    if (!plain || key in (await chrome.storage.session.get(key))) {
      throw new Refused("not a request for a player's movie");
    }
  }

  const origins = isMovie ? [] : [await movieOrigin(sender, request), ...request.otherOrigins];
  await judge(url, origins, request);
  signal.throwIfAborted();
  sending();
  const response = await fetchPublic(url, {
    method: request.method,
    headers: request.headers,
    body: request.method === "POST" && request.body ? Uint8Array.fromBase64(request.body) : null,
    // A header was granted by this site, not by one it sends us on to.
    redirect: customHeaders(request).length > 0 ? "error" : "follow",
    signal,
  });
  let from: URL;
  try {
    // What a redirect led to is read only as if asked for itself.
    from = publicUrl(response.url);
    if (from.origin !== url.origin) {
      await judge(from, origins, request);
    }
  } catch (error) {
    await response.body?.cancel();
    throw error;
  }

  if (isMovie) {
    const headers = [...response.headers];
    await chrome.storage.session.set({ [key]: originOf(response.url, headers) });
  }

  const wanted = response.ok && request.purpose !== "send";
  if (wanted) {
    await read(response, MAX_RESPONSE, (bytes) => {
      for (let at = 0; at < bytes.length; at += CHUNK) {
        answer({ kind: "chunk", bytes: bytes.subarray(at, at + CHUNK).toBase64() });
      }
    });
  } else {
    await response.body?.cancel();
  }

  answer({
    kind: "end",
    url: response.url,
    status: response.status,
    headers: [...response.headers],
    read: wanted,
  });
}

export function serveCrossSite(): void {
  chrome.runtime.onConnect.addListener((port) => {
    const { sender } = port;
    if (port.name !== CROSS_SITE_PORT) {
      return;
    }

    if (sender?.id !== chrome.runtime.id || !sender.tab) {
      port.disconnect();
      return;
    }

    const closed = new AbortController();
    port.onDisconnect.addListener(() => closed.abort());
    const answer = (message: CrossSiteAnswer) => {
      if (!closed.signal.aborted) {
        port.postMessage(message);
      }
    };
    let asked = false;
    port.onMessage.addListener(async (request: CrossSiteRequest) => {
      if (asked) {
        return;
      }

      asked = true;
      const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(DEADLINE)]);
      // Chrome stops a worker 30 s after its last event or call, a slow server's answer or not.
      const awake = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
      let sent = false;
      try {
        await serve(request, sender, signal, answer, () => {
          sent = true;
        });
      } catch (error) {
        const message = error instanceof Refused ? error.message : String(error);
        answer({ kind: "error", error: message, sent });
      } finally {
        clearInterval(awake);
      }
    });
  });

  chrome.tabs.onRemoved.addListener(async (tab) => {
    const keys = await chrome.storage.session.getKeys();
    await chrome.storage.session.remove(keys.filter((key) => key.startsWith(`movie:${tab}:`)));
  });
}
