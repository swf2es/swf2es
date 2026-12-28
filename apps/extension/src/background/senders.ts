/** The page of the extension that stands around each player (player/frame.ts). */
const FRAME = `${location.origin}/player/frame.html`;

/**
 * Whether a player's frame asks. It alone is told of saves and other sites' files: what a page's
 * process says comes with the page's address, and so does what the page has taken over there, as
 * Chrome ends a process that names an address it cannot have. The frame's own origin does not
 * tell, as it has none in a page whose sandbox took its origin away.
 */
export const isPlayersFrame = (sender: chrome.runtime.MessageSender | undefined): boolean =>
  sender?.id === chrome.runtime.id && sender.url === FRAME;
