// Loads what movies ask of other sites (cross-site.ts), and keeps the scripts that run among the
// page's own registered only while their switch is on, and not on a site that is off, so that a
// page is told Flash is there only when we will play it.
import { ASK_ONCE } from "../shared/messages.ts";
import { onSettingsChanged, readSettings } from "../shared/settings.ts";
import { serveCrossSite } from "./cross-site.ts";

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
    const script: chrome.scripting.RegisteredContentScript = {
      id,
      js: [PAGE_SCRIPTS[id]],
      matches: ["http://*/*", "https://*/*"],
      // Judged by a frame's own address: one of another site in a page that is off has it still.
      excludeMatches: settings.off.map((site) => `*://${site}/*`),
      runAt: "document_start",
      world: "MAIN",
      allFrames: true,
    };
    if (settings[id] && registered.has(id)) {
      await chrome.scripting.updateContentScripts([script]);
    } else if (settings[id]) {
      await chrome.scripting.registerContentScripts([script]);
    } else if (registered.has(id)) {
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

chrome.runtime.onMessage.addListener((message, sender, answer) => {
  if (message !== ASK_ONCE || sender.tab?.id === undefined) {
    return false;
  }

  chrome.tabs
    .sendMessage(sender.tab.id, ASK_ONCE, { frameId: 0 })
    .then(answer, () => answer(false));
  return true;
});
