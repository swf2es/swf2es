// The relay that the user runs for movies' sockets: apps/relay, on this computer.

/** Where it listens. The manifest's Content-Security-Policy names it too. */
export const RELAY = "127.0.0.1:8390";

/** What starts it, for this copy of the extension. */
export const relayCommand = () =>
  `pnpm --filter @swf2es/relay start --extension ${chrome.runtime.id}`;

export interface Relay {
  /** Whether it answers this copy: an unpacked one's id follows from its folder. */
  isOurs: boolean;
  /** The names given it with --allow, the only ones on the local network it reaches. */
  allow: string[];
}

/** The relay that runs now, or null. */
export async function findRelay(): Promise<Relay | null> {
  try {
    const response = await fetch(`http://${RELAY}/`, { signal: AbortSignal.timeout(3000) });
    const { relay, extensions, allow } = await response.json();
    return relay === "swf2es" ? { isOurs: extensions.includes(chrome.runtime.id), allow } : null;
  } catch {
    // Nothing is there, or another program.
    return null;
  }
}
