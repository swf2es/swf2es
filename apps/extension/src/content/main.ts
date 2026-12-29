// Runs beside every page, where its scripts cannot reach: finds Flash, now and as the page
// changes, and puts our player in its place. It stays small: only a player's frame loads swf2es.
import { watchTags } from "@swf2es/web/tags";
import {
  ASK_ONCE,
  askWorker,
  PLAY_ONCE,
  SETTINGS_CHANGED,
  type Wanted,
} from "../shared/messages.ts";
import { replace } from "./player.ts";
import { flashTag, RUFFLE_MARK, rufflePlayer } from "./tags.ts";

/** What to look for. The switches say, and those the worker tells once there is something to play. */
let wanted: Wanted = { flash: true, ruffle: false };
let isAsked = false;
let isTold = false;
/** Whether the popup's Play button was pressed on this page: it holds until the page is left. */
let once = false;
let unwatch = () => {};

/** Whether `element` had something to play, and is now a player or may soon be. */
function visit(element: Element): boolean {
  const attributes =
    (wanted.flash ? flashTag(element) : null) ?? (wanted.ruffle ? rufflePlayer(element) : null);
  if (!element.isConnected || !attributes?.get("src")) {
    return false;
  }

  if (isTold) {
    return replace(element, attributes);
  }

  if (!isAsked) {
    isAsked = true;
    update();
  }

  return true;
}

/** Whether anything under `root` was. */
function scan(root: ParentNode): boolean {
  let found = root instanceof Element && visit(root);
  // Ruffle's names may end in a number, which no selector finds.
  for (const element of root.querySelectorAll(wanted.ruffle ? "*" : "object, embed")) {
    found = visit(element) || found;
  }

  return found;
}

/** Plays what is here and what comes. */
function play(): boolean {
  unwatch();
  unwatch = () => {};
  if (once) {
    isTold = true;
    wanted = { flash: true, ruffle: true };
  }

  if (!wanted.flash && !wanted.ruffle) {
    return false;
  }

  const found = scan(document);
  unwatch = watchTags(document, scan, [RUFFLE_MARK]);
  return found;
}

/** Goes by the switches as they are now. */
function update(): void {
  askWorker({ kind: "wanted" }).then(
    (told) => {
      wanted = told;
      isTold = true;
      play();
    },
    // The extension was taken away or updated: another is with the next page.
    () => unwatch(),
  );
}

// Not before the page is read, as until then an <object> may still lack its <param>s; nor before
// it is shown, where Chrome loaded it ahead, beside a page that is not its own.
const isRead = () =>
  document.readyState !== "loading" &&
  !(document as Document & { prerendering?: boolean }).prerendering;
const start = () => {
  if (isRead() && !isTold) {
    wanted.ruffle = "swf2esRuffle" in globalThis;
    play();
  }
};
start();
document.addEventListener("DOMContentLoaded", start);
document.addEventListener("prerenderingchange", start);

chrome.runtime.onMessage.addListener((message, _sender, answer) => {
  if (message === ASK_ONCE) {
    answer(once);
  } else if (message === SETTINGS_CHANGED && isRead()) {
    update();
  } else if (message === PLAY_ONCE) {
    once = true;
    // Only a frame that has something answers, as the first answer is the page's.
    if (!isRead() || play()) {
      answer(true);
    }
  }
});
