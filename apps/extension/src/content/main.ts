// Runs beside every page, where its scripts cannot reach: finds Flash, now and as the page
// changes, and puts our player in its place. It stays small: only a player's frame loads swf2es.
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

  for (const element of root.querySelectorAll("*")) {
    if (/^(object|embed|ruffle-.*)$/.test(element.localName)) {
      visit(element);
    }
  }
}

const observer = new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    if (mutation.type === "attributes") {
      visitChanged(mutation.target as Element);
    } else {
      for (const node of mutation.addedNodes) {
        if (node instanceof Element) {
          // A <param> added late may be what names its <object>'s movie.
          visitChanged(node);
          scan(node);
        }
      }
    }
  }
});

function visitChanged(element: Element): void {
  const tag = element.localName === "param" ? element.parentElement : element;
  if (tag) {
    visit(tag);
  }
}

async function update(): Promise<void> {
  settings = await readSettings();
  observer.disconnect();
  if (settings.flash || settings.ruffle) {
    scan(document);
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "type", "data", "classid", "value", RUFFLE_MARK],
    });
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
