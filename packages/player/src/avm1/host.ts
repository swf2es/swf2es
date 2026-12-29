// What compiled AVM1 code asks of the player.
import type { avm1 } from "@swf2es/runtime";
import type { Navigate } from "../hosts.js";

const textEncoder = new TextEncoder();

/**
 * getURL's page: the URL as the SWF gave it, the window or frame named,
 * and with a method, the variables the SWF sends.
 */
export type Avm1Navigate = (url: string, window: string, form: avm1.UrlForm | null) => void;

/**
 * `navigate` as getURL's: the URL resolved against the SWF's, a GET's
 * variables in its query and a POST's in its body as a form's, as Ruffle's
 * object_into_request has them; an empty URL opens nothing, as Ruffle's
 * navigators ignore it.
 */
export function getUrlNavigate(navigate: Navigate | null, swfUrl: string): Avm1Navigate | null {
  if (navigate === null) {
    return null;
  }

  return (url, window, form) => {
    if (url === "") {
      return;
    }

    let resolved = url;
    try {
      resolved = new URL(url, swfUrl).href;
    } catch {
      // Against a relative SWF URL, or none: the host resolves it against its page.
    }

    const query = form === null ? "" : new URLSearchParams(form.vars).toString();
    if (form?.method === "POST") {
      const headers: [string, string][] = [["Content-Type", "application/x-www-form-urlencoded"]];
      const body = textEncoder.encode(query);
      navigate({ url: resolved, method: "POST", headers, body }, window);
    } else {
      const sent = form === null ? resolved : `${resolved}${url.includes("?") ? "&" : "?"}${query}`;
      navigate({ url: sent, method: "GET", headers: [], body: null }, window);
    }
  };
}
