// Whose movie each player has: what it may read, which saves are its and what the user is asked
// about it go by this, and not by what the page's process says.
import { NOBODY } from "../shared/served.ts";

type Sender = chrome.runtime.MessageSender;

/** What is noted of a page is kept while the browser runs, as a worker is not, or its tab is open. */
const pageKey = (sender: Sender) => `${sender.tab?.id}:${sender.documentId}`;
const keyOf = (sender: Sender, player: number) => `${pageKey(sender)}:movie:${player}`;
const refusedKey = (sender: Sender) => `${pageKey(sender)}:refused`;

/** Notes whose movie this worker loaded for a player: an origin, or NOBODY. */
export async function noteMovie(sender: Sender, player: number, origin: string): Promise<void> {
  await chrome.storage.session.set({ [keyOf(sender, player)]: origin });
}

/** Whether it has loaded one already: a player has one, whose origin all it asks later is judged by. */
export async function hasMovie(sender: Sender, player: number): Promise<boolean> {
  const key = keyOf(sender, player);
  return key in (await chrome.storage.session.get(key));
}

/**
 * The origin of a player's movie, null for nobody's. One that this worker did not load is of the
 * page's own origin, as Chrome tells it, or the page's side would have said that it is nobody's: a
 * process that lies about it gets no more than its own site's, which it has already.
 */
export async function movieOrigin(sender: Sender, player: number): Promise<string | null> {
  const key = keyOf(sender, player);
  const loaded = (await chrome.storage.session.get<Record<string, string>>(key))[key];
  const origin = loaded ?? sender.origin ?? NOBODY;
  return origin === NOBODY ? null : origin;
}

/** Notes that the user did not let a movie on a page reach a server. */
export async function noteRefusal(sender: Sender): Promise<void> {
  await chrome.storage.session.set({ [refusedKey(sender)]: true });
}

export async function wasRefused(sender: Sender): Promise<boolean> {
  const key = refusedKey(sender);
  return key in (await chrome.storage.session.get(key));
}

export function forgetClosedTabs(): void {
  chrome.tabs.onRemoved.addListener(async (tab) => {
    const keys = await chrome.storage.session.getKeys();
    await chrome.storage.session.remove(keys.filter((key) => key.startsWith(`${tab}:`)));
  });
}
