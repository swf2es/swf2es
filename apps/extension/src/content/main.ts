// Runs beside every page, where its scripts cannot reach: finds Flash, now and as the page
// changes, and puts our player in its place. It stays small: only a player's frame loads swf2es.
import { watchTags } from "@swf2es/web/tags";
import { onSettingsChanged, readSettings, type Settings } from "../shared/settings.ts";
import { replace } from "./player.ts";
import { flashTag, RUFFLE_MARK, rufflePlayer } from "./tags.ts";

let settings: Settings = { flash: false, ruffle: false };

function visit(element: Element): void {
  const attributes =
    (settings.flash ? flashTag(element) : null) ?? (settings.ruffle ? rufflePlayer(element) : null);
  if (element.isConnected && attributes?.get("src")) {
    replace(element, attributes);
  }
}

function scan(root: ParentNode): void {
  if (root instanceof Element) {
    visit(root);
  }

  // Ruffle's names may end in a number, which no selector finds.
  for (const element of root.querySelectorAll(settings.ruffle ? "*" : "object, embed")) {
    visit(element);
  }
}

let unwatch = () => {};

async function update(): Promise<void> {
  settings = await readSettings();
  unwatch();
  if (settings.flash || settings.ruffle) {
    scan(document);
    unwatch = watchTags(document, scan, [RUFFLE_MARK]);
  }
}

// Not before the page is read: until then an <object> may still lack its <param>s.
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void update(), { once: true });
} else {
  void update();
}

onSettingsChanged(() => {
  if (document.readyState !== "loading") {
    void update();
  }
});
