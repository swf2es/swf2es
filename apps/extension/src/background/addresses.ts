import { addressClass } from "@swf2es/player-hosts/addresses";

/** Refused before anything was sent. */
export class Refused extends Error {}

/** A URL's host without an IPv6 address's brackets or a name's last dot. */
const bareHost = (url: URL) => url.hostname.replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");

/** Whether a host, as bareHost has it, is plainly this machine's or a private network's. */
export function isLocal(host: string): boolean {
  return host.includes(":") || /^[\d.]+$/.test(host)
    ? addressClass(host) !== "public"
    : !host.includes(".") ||
        /\.(localhost|local|internal|lan|home|corp|intranet|home\.arpa)$/.test(host);
}

/** The host of a socket's server as bareHost has it, given a name or an address and no more. */
export function socketHost(text: string): string {
  const url = /[\s/\\?#@%]/.test(text)
    ? null
    : URL.parse(`http://${text.includes(":") ? `[${text}]` : text}`);
  if (!url) {
    throw new Refused("not a server's name");
  }

  return bareHost(url);
}

/** The http or https URL in `text`, if it is not plainly a local one. */
export function publicUrl(text: string): URL {
  const url = URL.parse(text);
  if (!url || !/^https?:$/.test(url.protocol)) {
    throw new Refused("not an http or https address");
  }

  if (url.username || url.password) {
    throw new Refused("an address with credentials");
  }

  // Chrome judges the address a name resolves to, but behind a proxy it may not learn it.
  if (isLocal(bareHost(url))) {
    throw new Refused(`${bareHost(url)} is on a local network`);
  }

  url.hash = "";
  return url;
}
