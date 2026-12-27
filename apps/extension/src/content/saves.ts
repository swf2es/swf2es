// Saves (Flash's local SharedObjects) in chrome.storage, by the host the SWF came from, as
// Flash kept them. The player wants its answers at once and chrome.storage gives them later, so
// a host's saves are read before its SWF starts.
export type Saves = [key: string, bytes: Uint8Array][];

const prefix = (host: string) => `save:${host}|`;

export async function readSaves(host: string): Promise<Saves> {
  const start = prefix(host);
  const keys = (await chrome.storage.local.getKeys()).filter((key) => key.startsWith(start));
  const stored = await chrome.storage.local.get<Record<string, string>>(keys);
  return keys.map((key) => [key.slice(start.length), Uint8Array.fromBase64(stored[key])]);
}

/** Writes a save, or removes it where `bytes` is null. */
export async function writeSave(
  host: string,
  key: string,
  bytes: Uint8Array | null,
): Promise<void> {
  if (bytes) {
    await chrome.storage.local.set({ [prefix(host) + key]: bytes.toBase64() });
  } else {
    await chrome.storage.local.remove(prefix(host) + key);
  }
}
