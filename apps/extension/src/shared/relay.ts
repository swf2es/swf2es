// The relay that the user runs for movies' sockets: apps/relay, on this computer.

/** Where it listens. The manifest's Content-Security-Policy names it too. */
export const RELAY = "127.0.0.1:8390";

/** What starts it, for this copy of the extension. */
export const relayCommand = () =>
  `pnpm --filter @swf2es/relay start --extension ${chrome.runtime.id}`;

export interface Relay {
  /** Whether it answers this copy: an unpacked one's id follows from its folder. */
  isOurs: boolean;
  /** What was given it with --allow: the only servers it reaches, if any, and local ones by name alone. */
  allow: string[];
  /** How many connections it has open for this copy. */
  open: number;
}

/** The relay that runs now, or null. */
export async function findRelay(): Promise<Relay | null> {
  try {
    const response = await fetch(`http://${RELAY}/`, { signal: AbortSignal.timeout(3000) });
    const { relay, extensions, allow, open } = await response.json();
    const { id } = chrome.runtime;
    return relay === "swf2es"
      ? { isOurs: extensions.includes(id), allow, open: open?.[id] ?? 0 }
      : null;
  } catch {
    // Nothing is there, or another program.
    return null;
  }
}
