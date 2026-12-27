// Where movies' TCP sockets go: a WebSocket relay the user names, and which games may use it.
// Kept in the extension's own IndexedDB, which content scripts do not reach: a relay's address may
// hold its password.
import { bareHost, isLocal } from "../background/addresses";

export interface RelayRule {
  /** A host, or "*.example.com" for it and all under it. */
  host: string;
  url: string;
}

export interface RelaySettings {
  /** For every game server without a rule of its own; "" for the user's own relay, if it runs. */
  url: string;
  rules: RelayRule[];
}

/** Who asks for a socket, and where to. */
export interface SocketGrant {
  /** The site the game is on. */
  page: string;
  /** Where its SWFs came from. */
  movies: string[];
  host: string;
  allowed: boolean;
}

const NONE: RelaySettings = { url: "", rules: [] };

async function store<T>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("relay", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("values");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction("values", mode);
      const request = use(transaction.objectStore("values"));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const readRelay = async (): Promise<RelaySettings> =>
  (await store("readonly", (values) => values.get("settings"))) ?? NONE;

export const writeRelay = (settings: RelaySettings) =>
  store("readwrite", (values) => values.put(settings, "settings"));

const grantKey = ({ page, movies, host }: Omit<SocketGrant, "allowed">) =>
  `grant:${JSON.stringify([page, [...movies].sort(), host])}`;
const GRANTS = IDBKeyRange.bound("grant:", "grant;", false, true);

export const readGrants = (): Promise<SocketGrant[]> =>
  store("readonly", (values) => values.getAll(GRANTS));

export const readGrant = (asked: Omit<SocketGrant, "allowed">): Promise<SocketGrant | undefined> =>
  store("readonly", (values) => values.get(grantKey(asked)));

export const writeGrant = (grant: SocketGrant) =>
  store("readwrite", (values) => values.put(grant, grantKey(grant)));

export const removeGrant = (grant: SocketGrant) =>
  store("readwrite", (values) => values.delete(grantKey(grant)));

/** What is wrong with a relay's address, or null. `every`: whether it is to serve any host. */
export function relayProblem(text: string, every: boolean): string | null {
  const url = URL.parse(text.replaceAll("{host}", "host").replaceAll("{port}", "1"));
  if (!url || !/^wss?:$/.test(url.protocol)) {
    return "A relay's address starts with wss:// or ws://";
  }

  if (/\{(host|port)\}/.test(text.split("/")[2] ?? "")) {
    return "{host} and {port} go after the relay's own address, not in it";
  }

  if (url.protocol === "ws:" && !isLocal(bareHost(url))) {
    return "ws:// is not encrypted: use wss://, except for a relay on your own network";
  }

  if (every && !(text.includes("{host}") && text.includes("{port}"))) {
    return "Put {host} and {port} where the relay wants the game server";
  }

  return null;
}

/** "*.example.com wss://..." a line; throws what is wrong with one. */
export function parseRules(text: string): RelayRule[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const [host, url, ...more] = line.split(/\s+/);
      if (!url || more.length > 0) {
        throw new Error(`"${line}": write the game server, a space, then the relay`);
      }

      const name = URL.parse(`http://${host.replace(/^\*\./, "")}/`);
      if (!name || name.port || name.pathname !== "/" || name.host.includes("*")) {
        throw new Error(`"${host}" is not a server's name`);
      }

      const problem = relayProblem(url, host.startsWith("*."));
      if (problem) {
        throw new Error(`${host}: ${problem}`);
      }

      return { host: (host.startsWith("*.") ? "*." : "") + bareHost(name), url };
    });
}

/** Where apps/relay listens. */
const OWN = "127.0.0.1:8390";

/** Whether it is what answers there. */
export async function ownRelayRuns(): Promise<boolean> {
  try {
    const options = { credentials: "omit", signal: AbortSignal.timeout(3000) } as const;
    return (await (await fetch(`http://${OWN}/`, options)).json()).relay === "swf2es";
  } catch {
    return false;
  }
}

/**
 * The relay's address for a game server. `named`: its rule names just this host. `own`: none is
 * set for it, so that it is the user's own, if that runs.
 */
export function relayFor(
  settings: RelaySettings,
  host: string,
  port: number,
): { url: string; named: boolean; own: boolean } {
  const rule =
    settings.rules.find((rule) => rule.host === host) ??
    settings.rules.find(
      ({ host: name }) =>
        name.startsWith("*.") && (host === name.slice(2) || host.endsWith(name.slice(1))),
    );
  const template = rule?.url ?? settings.url;
  return {
    url: (template || `ws://${OWN}/{host}/{port}`)
      .replaceAll("{host}", encodeURIComponent(host))
      .replaceAll("{port}", String(port)),
    named: rule?.host === host,
    own: template === "",
  };
}
