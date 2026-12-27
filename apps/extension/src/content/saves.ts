// Saves (Flash's local SharedObjects) in chrome.storage, by the host the SWF came from, as
// Flash kept them. The player wants its answers at once and chrome.storage gives them later, so
// a host's saves are read before its SWF starts.
import { SAVES_QUOTA } from "../shared/quota.ts";

export type Saves = [key: string, bytes: Uint8Array][];

const prefix = (host: string) => `save:${host}|`;

const keysOf = async (host: string) =>
  (await chrome.storage.local.getKeys()).filter((key) => key.startsWith(prefix(host)));

export async function readSaves(host: string): Promise<Saves> {
  const start = prefix(host);
  const keys = await keysOf(host);
  const stored = await chrome.storage.local.get<Record<string, string>>(keys);
  return keys.map((key) => [key.slice(start.length), Uint8Array.fromBase64(stored[key])]);
}

async function write(host: string, key: string, bytes: Uint8Array | null): Promise<void> {
  const at = prefix(host) + key;
  if (!bytes) {
    await chrome.storage.local.remove(at);
    return;
  }

  const text = bytes.toBase64();
  const others = (await keysOf(host)).filter((other) => other !== at);
  const used = await chrome.storage.local.getBytesInUse(others);
  if (used + at.length + text.length > SAVES_QUOTA) {
    throw new Error(`${host} has no room left for it`);
  }

  await chrome.storage.local.set({ [at]: text });
}

let last: Promise<unknown> = Promise.resolve();

/**
 * Writes a save, or removes it where `bytes` is null, after those asked for before it. One past
 * the site's share is refused: the frame has told the SWF so already, and this holds a frame
 * that has not.
 */
export function writeSave(host: string, key: string, bytes: Uint8Array | null): Promise<void> {
  const written = last.then(() => write(host, key, bytes));
  last = written.catch(() => {});
  return written;
}
