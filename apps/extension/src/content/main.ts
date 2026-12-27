// Runs beside every page, where its scripts cannot reach: finds Flash, now and as the page
// changes, and puts our player in its place. It stays small: only a player's frame loads swf2es.
import { watchTags } from "@swf2es/web/tags";
import { ASK_ONCE, PLAY_ONCE } from "../shared/messages.ts";
import { onSettingsChanged, readSettings, type Settings, siteOf } from "../shared/settings.ts";
import { replace } from "./player.ts";
import { flashTag, RUFFLE_MARK, rufflePlayer } from "./tags.ts";

/** What to look for. */
type Wanted = Pick<Settings, "flash" | "ruffle">;

const isTop = window === top;
// A page's frames go with the page in the address bar, which is their outermost ancestor. One of
// another site is left alone where its own is off too.
const sites = [location.href, [...location.ancestorOrigins].at(-1) ?? ""].map(siteOf);

let wanted: Wanted = { flash: false, ruffle: false };
/** Whether the popup's Play button was pressed on this page: it holds until the page is left. */
let once = false;
let unwatch = () => {};

/** Whether `element` had something to play, and is now a player. */
function visit(element: Element): boolean {
  const attributes =
    (wanted.flash ? flashTag(element) : null) ?? (wanted.ruffle ? rufflePlayer(element) : null);
  return element.isConnected && !!attributes?.get("src") && replace(element, attributes);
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
function play(what: Wanted): boolean {
  wanted = what;
  unwatch();
  unwatch = () => {};
  if (!wanted.flash && !wanted.ruffle) {
    return false;
  }

  const found = scan(document);
  unwatch = watchTags(document, scan, [RUFFLE_MARK]);
  return found;
}

const playOnce = () => play({ flash: true, ruffle: true });

async function update(): Promise<void> {
  const { flash, ruffle, off } = await readSettings();
  const isOff = sites.some((site) => site !== null && off.includes(site));
  // The page may have been let play before this frame of it came.
  if ((isOff || !flash) && !once && !isTop && document.querySelector("object, embed")) {
    once ||= await chrome.runtime.sendMessage(ASK_ONCE);
  }

  if (once) {
    playOnce();
  } else {
    play(isOff ? { flash: false, ruffle: false } : { flash, ruffle });
  }
}

// Not before the page is read: until then an <object> may still lack its <param>s.
const isRead = () => document.readyState !== "loading";
if (isRead()) {
  void update();
} else {
  document.addEventListener("DOMContentLoaded", () => void update(), { once: true });
}

onSettingsChanged(() => {
  if (isRead()) {
    void update();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, answer) => {
  if (message === ASK_ONCE) {
    answer(once);
  } else if (message === PLAY_ONCE) {
    once = true;
    // Only a frame that has something answers, as the first answer is the page's.
    if (!isRead() || playOnce()) {
      answer(true);
    }
  }
});
