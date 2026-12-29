type Sender = chrome.runtime.MessageSender | undefined;

/** Whether it is the extension's page at `path` that asks. */
const isPage = (sender: Sender, path: string) =>
  sender?.id === chrome.runtime.id && sender.url === `${location.origin}/${path}`;

/**
 * Whether the page of the extension that stands around a player (player/frame.ts) asks. It alone is
 * told of saves and other sites' files: what a page's process says comes with the page's address,
 * and so does what the page has taken over there, as Chrome ends a process that names an address it
 * cannot have. The frame's own origin does not tell, as it has none in a page whose sandbox took its
 * origin away.
 */
export const isPlayersFrame = (sender: Sender): boolean => isPage(sender, "player/frame.html");

/** No page of the web can show it, nor have it in a frame: it is not web_accessible. */
export const isSettingsPage = (sender: Sender): boolean => isPage(sender, "settings/index.html");
