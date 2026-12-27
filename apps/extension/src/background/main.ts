// Loads what movies ask of other sites (cross-site.ts), relays their sockets (sockets.ts), keeps
// their saves (saves.ts), tells each page what of it is to be played, and keeps the scripts that run
// in pages registered only while their switch is on, and not on a site that is off, so that a page
// is told Flash is there only when we will play it.
import {
  type Answers,
  ASK_ONCE,
  type Question,
  SETTINGS_CHANGED,
  type Wanted,
} from "../shared/messages.ts";
import { onSettingsChanged, readSettings, siteOf } from "../shared/settings.ts";
import { grants, serveCrossSite } from "./cross-site.ts";
import { forgetClosedTabs, movieOrigin } from "./movies.ts";
import { readSaves, writeSave } from "./saves.ts";
import { serveSockets } from "./sockets.ts";

// The switches are the popup's and this worker's: not of a process that a page has taken over.
void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

/** The scripts of each switch, by their ids: its own first. */
const SCRIPTS: Record<
  keyof Wanted,
  Record<string, { js: string[]; world: "MAIN" | "ISOLATED" }>
> = {
  flash: {
    /** Lists Flash's plug-in in navigator, for pages that look before they write a tag. */
    flash: { js: ["swf2es/plugin.js"], world: "MAIN" },
  },
  ruffle: {
    /** Hands us what Ruffle is asked to play. */
    ruffle: { js: ["page/ruffle.js"], world: "MAIN" },
    /** Has the content script look for Ruffle's elements. */
    "ruffle-tags": { js: ["ruffle-tags.js"], world: "ISOLATED" },
  },
};

async function register(): Promise<void> {
  const settings = await readSettings();
  const registered = new Set(
    (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.id),
  );
  for (const name of ["flash", "ruffle"] as const) {
    const scripts = Object.entries(SCRIPTS[name]).map(([id, script]) => ({
      id,
      ...script,
      matches: ["http://*/*", "https://*/*"],
      // Judged by a frame's own address: one of another site in a page that is off has it still.
      excludeMatches: settings.off.map((site) => `*://${site}/*`),
      runAt: "document_start" as const,
      allFrames: true,
    }));
    const isRegistered = registered.has(name);
    if (settings[name] && isRegistered) {
      await chrome.scripting.updateContentScripts(scripts);
    } else if (settings[name]) {
      await chrome.scripting.registerContentScripts(scripts);
    } else if (isRegistered) {
      await chrome.scripting.unregisterContentScripts({ ids: scripts.map(({ id }) => id) });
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
onSettingsChanged(async () => {
  sync();
  for (const { id } of await chrome.tabs.query({})) {
    if (id !== undefined) {
      // A tab without a page of ours has no one to hear it.
      chrome.tabs.sendMessage(id, SETTINGS_CHANGED).catch(() => {});
    }
  }
});
serveCrossSite();
serveSockets();
forgetClosedTabs();

/**
 * What to play in a frame. It goes with the page in the address bar, whatever the frame, which may
 * be told nothing of that page, says; and one of a site that is off is left alone anywhere.
 */
async function wantedIn({ tab, url, frameId }: chrome.runtime.MessageSender): Promise<Wanted> {
  const { flash, ruffle, off } = await readSettings();
  const isOff = [tab?.url, url].map((url) => siteOf(url ?? "")).some((s) => s && off.includes(s));
  const wanted = isOff ? { flash: false, ruffle: false } : { flash, ruffle };
  // The page may have been let play before this frame of it came.
  if (!(wanted.flash && wanted.ruffle) && tab?.id !== undefined && frameId !== 0) {
    const once = await chrome.tabs.sendMessage(tab.id, ASK_ONCE, { frameId: 0 }).catch(() => false);
    return once === true ? { flash: true, ruffle: true } : wanted;
  }

  return wanted;
}

async function answerTo(
  question: Question,
  sender: chrome.runtime.MessageSender,
): Promise<Answers[Question["kind"]]> {
  switch (question.kind) {
    case "wanted":
      return wantedIn(sender);
    case "smooth":
      return (await readSettings()).smooth;
    case "grants":
      return grants(await movieOrigin(sender, question.player), question.to);
    case "saves": {
      const origin = await savesOf(sender, question.player);
      const saves = origin === null ? [] : await readSaves(origin);
      return saves.map(([key, bytes]) => [key, bytes.toBase64()]);
    }
    case "save": {
      const { player, key, bytes } = question;
      const origin = await savesOf(sender, player);
      return origin === null
        ? "nobody's SWF has saves"
        : writeSave(origin, key, bytes === null ? null : Uint8Array.fromBase64(bytes)).then(
            () => null,
            String,
          );
    }
  }
}

/** Whose saves a player's movie has. A page that is sandboxed has none for what is in it either. */
const savesOf = async (sender: chrome.runtime.MessageSender, player: number) =>
  sender.origin === "null" ? null : movieOrigin(sender, player);

// Saves one after another, as they were made, and none read before the last page's are written.
let saved: Promise<unknown> = Promise.resolve();
chrome.runtime.onMessage.addListener((question: Question, sender, answer) => {
  // From content scripts alone.
  if (!sender.tab || sender.url?.startsWith(location.origin)) {
    return false;
  }

  const isOfSaves = question.kind === "save" || question.kind === "saves";
  const answering = (isOfSaves ? saved : Promise.resolve()).then(() => answerTo(question, sender));
  if (isOfSaves) {
    saved = answering.catch(() => {});
  }

  answering.then(
    (value) => answer({ value }),
    (error) => answer({ error: String(error) }),
  );
  return true;
});
