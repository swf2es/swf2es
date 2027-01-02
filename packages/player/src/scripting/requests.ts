// What scripts ask of the network that no Loader does: a URLStream's or a
// Sound's bytes, a page to open, a request nobody reads the answer of, a
// policy file. And how a URLRequest goes out, a Loader's too, and what an
// event says of one that failed.
import { avm2 } from "@swf2es/runtime";
import {
  type FetchProgress,
  type FetchPurpose,
  type FetchRequest,
  type FetchResult,
  linkWindow,
} from "../hosts.js";
import { piecesOf } from "../pieces.js";
import type { Scripting } from "../scripting.js";
import { appendQuery, resolve } from "../urls.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

const textEncoder = new TextEncoder();

/**
 * What a URLStream or a Sound hears as its response comes (requestBytes):
 * its head, with the length its headers told, 0 for none; then each piece
 * of its body, with the bytes that have come in all.
 */
export interface BytesProgress {
  open(head: Omit<FetchResult, "bytes">, total: number, url: string): void;
  data(chunk: Uint8Array, loaded: number, total: number): void;
}

/**
 * A URLStream's or a Sound's host request, delivered in a frame after the bytes arrive: a Sound's
 * is "content", a URLStream's "data". `progress`, where given, hears of the response as it
 * comes, each in a frame after, as Loader's LoaderInfo does (piecesOf), where the host tells
 * it; then `deliver` has the whole, as from a host that does not.
 */
export function requestBytes(
  s: Scripting,
  request: AsObject | string,
  signal: AbortSignal,
  deliver: (result: FetchResult, url: string) => void,
  purpose: FetchPurpose = "data",
  progress?: BytesProgress,
): void {
  const outgoing: FetchRequest = {
    ...fetchRequest(s, request, s.url),
    purpose,
    // An AIR application's URLLoader and URLStream complete with an error response's body.
    ...(s.air && purpose === "data" ? { errorBody: true } : {}),
  };
  const fetch = s.fetch;
  // Attach both handlers at once; an early rejection must not be unhandled.
  const told = progress && bytesProgress(s, progress, outgoing.url);
  const fetched = (fetch ? fetch(outgoing, signal, told?.progress) : Promise.reject()).then(
    (result) => {
      told?.end(result.bytes !== null);
      return result;
    },
    () => {
      told?.end(false);
      return { bytes: null, status: 0, headers: [] };
    },
  );
  const asked = s.uncaughtErrors.asCaller(deliver);
  const completed = fetched.then((result) => {
    s.hostEvents.defer(() => asked(result, outgoing.url));
  });
  s.hostEvents.track(completed);
}

/**
 * `progress` told in the frame after each word of the host, in pieces as
 * a Loader's (piecesOf), the SWF that asked as the caller.
 */
function bytesProgress(
  s: Scripting,
  progress: BytesProgress,
  url: string,
): { progress: FetchProgress; end(whole: boolean): void } {
  const open = s.uncaughtErrors.asCaller(progress.open);
  const data = s.uncaughtErrors.asCaller(progress.data);
  return piecesOf({
    open: (head, total) => s.hostEvents.defer(() => open(head, total, url)),
    data: (chunk, loaded, total) => s.hostEvents.defer(() => data(chunk, loaded, total)),
  });
}

/**
 * navigateToURL's page, resolved as a load's URL is; nothing where the
 * host opens none, or for an empty URL, which Ruffle's navigators ignore
 * rather than open the SWF's own directory. A browser navigates only by
 * GET or POST, so any other method goes as a GET, its data in the query,
 * as Flash's does from a browser.
 */
export function navigateTo(s: Scripting, request: AsObject, window: string | null): void {
  if (String(request.$url) === "") {
    return;
  }

  const post = String(request.$method ?? "GET").toUpperCase() === "POST";
  s.navigate?.(fetchRequest(s, request, s.url, { method: post ? "POST" : "GET" }), window);
}

/**
 * A link the user opens, by a click or from the context menu, a text
 * field's address or a ContextMenu's request: its page, as navigateToURL
 * opens one, in the window linkWindow has for its `target`. Nothing where
 * allowNetworking keeps the page from the SWF, nor for an "event:" address,
 * which a click tells the script of instead. Flash Player 32's menu takes
 * what follows "event:" as a relative address and opens that, a page that
 * is not there.
 */
export function openLink(s: Scripting, link: AsObject | string, target = ""): void {
  const url = typeof link === "string" ? link : String(link.$url);
  if (s.allowNetworking !== "all" || url === "" || url.startsWith("event:")) {
    return;
  }

  const window = linkWindow(target);
  if (typeof link === "string") {
    s.navigate?.(fetchRequest(s, link, s.url), window);
  } else {
    navigateTo(s, link, window);
  }
}

/** sendToURL's request, sent by the host's fetch and its response dropped, as Flash ignores it. */
export function sendTo(s: Scripting, request: AsObject): void {
  const fetch = s.fetch;
  if (!fetch || !s.sendToUrl) {
    return;
  }

  fetch(
    { ...fetchRequest(s, request, s.url), purpose: "send" },
    new AbortController().signal,
  ).catch(() => {});
}

/** Security.loadPolicyFile's URL, resolved as a load's is, for the host to judge requests by. */
export function policyFile(s: Scripting, url: string): void {
  s.loadPolicyFile?.(resolve(s.base ?? s.url, url));
}

/** Snapshot a URLRequest at load time, before scripts can change its data or headers. */
export function fetchRequest(
  s: Scripting,
  request: AsObject | string,
  base: string,
  options: { method?: string; requestHeaders?: boolean | "all" } = {},
): FetchRequest {
  if (typeof request === "string") {
    return { url: resolve(s.base ?? base, request), method: "GET", headers: [], body: null };
  }

  let url = String(request?.$url ?? "");
  const method = options.method ?? String(request?.$method ?? "GET");
  const get = method.toUpperCase() === "GET";
  const post = method.toUpperCase() === "POST";
  const data = request?.$data as Value;
  let body: Uint8Array | null = null;
  if (data !== null && data !== undefined) {
    if (typeof data === "object" && s.rt.traitsOf(data).name === "flash.utils::ByteArray") {
      if (!get) {
        const bytes = avm2.bytesOf(s.rt, data);
        body = bytes.buffer.slice(0, bytes.length);
      }
    } else {
      const text = s.rt.toString(data);
      if (get) {
        url = appendQuery(url, text);
      } else {
        body = textEncoder.encode(text);
      }
    }
  }

  // A POST with nothing to send goes out of Flash Player as a GET, without the request's
  // headers where its data is null; AIR posts it (measured in Flash Player 32 and adl).
  // A page to open, whose method navigateTo gives, keeps it: the host's window sends it.
  const asGet = post && !s.air && !body?.length && options.method === undefined;
  const headers: [string, string][] = [];
  if (
    ((post && !(asGet && body === null)) || options.requestHeaders === "all") &&
    options.requestHeaders !== false
  ) {
    for (const header of request?.$headers?.$a ?? []) {
      headers.push([
        s.rt.toString(s.rt.getProperty(header, s.rt.publicName("name"))),
        s.rt.toString(s.rt.getProperty(header, s.rt.publicName("value"))),
      ]);
    }
  }

  if (body && !headers.some(([name]) => name.toLowerCase() === "content-type")) {
    headers.push([
      "Content-Type",
      String(request?.$contentType ?? "application/x-www-form-urlencoded"),
    ]);
  }

  return {
    url: resolve(s.base ?? base, url),
    method: asGet ? "GET" : method,
    headers,
    body: asGet ? null : body,
  };
}

/** The text a failed stream reports, using Flash Player's message and the resolved URL. */
export function streamError(s: Scripting, url: string, local = false): string {
  const text = errorText(2032);
  return local ? text.replace(/\.$/, "") : `${text} URL: ${resolve(s.base ?? s.url, url)}`;
}

/** "Error #id: message", as Flash's IOErrorEvent texts begin, debugger or not. */
export function errorText(id: number): string {
  return `Error #${id}: ${avm2.errorMessages[id]}`;
}
