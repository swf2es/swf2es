// Loads what movies ask of other sites (cross-site.ts), relays their sockets (sockets.ts), and keeps the scripts that run among the page's own registered only while their switch is on, so
// that a page is told Flash is there only when we will play it.

import { onSettingsChanged, readSettings } from "../shared/settings";
import { serveCrossSite } from "./cross-site";
import { serveSockets } from "./sockets";

const PAGE_SCRIPTS = {
  /** Lists Flash's plug-in in navigator, for pages that look before they write a tag. */
  flash: "swf2es/plugin.js",
  /** Hands us what Ruffle is asked to play. */
  ruffle: "page/ruffle.js",
} as const;

async function register(): Promise<void> {
  const settings = await readSettings();
  const registered = new Set(
    (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.id),
  );
  for (const id of ["flash", "ruffle"] as const) {
    if (settings[id] && !registered.has(id)) {
      await chrome.scripting.registerContentScripts([
        {
          id,
          js: [PAGE_SCRIPTS[id]],
          matches: ["http://*/*", "https://*/*"],
          runAt: "document_start",
          world: "MAIN",
          allFrames: true,
        },
      ]);
    } else if (!settings[id] && registered.has(id)) {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    }
  }
}

// One at a time: two quick clicks must not both find a script unregistered.
let last = Promise.resolve();
const sync = () => {
  last = last.then(register).catch((error) => console.error("swf2es:", error));
};

chrome.runtime.onInstalled.addListener(sync);
chrome.runtime.onStartup.addListener(sync);
onSettingsChanged(sync);
serveCrossSite();
serveSockets();
