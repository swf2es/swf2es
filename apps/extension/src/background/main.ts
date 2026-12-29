// Loads what movies ask of other sites (cross-site.ts), relays their sockets (sockets.ts), keeps
// their saves (saves.ts), tells each page what of it is to be played, and keeps the scripts that run
// in pages registered only while their switch is on, and not on a site that is off, so that a page
// is told Flash is there only when we will play it.
import {
  type Answers,
  ASK_ONCE,
  type FrameQuestion,
  type Question,
  SETTINGS_CHANGED,
  type SettingsQuestion,
  type Wanted,
} from "../shared/messages.ts";
import { onSettingsChanged, readSettings, siteOf } from "../shared/settings.ts";
import { grants, serveCrossSite } from "./cross-site.ts";
import { deleteSaves, keepWithSite, makeBox, readSaves, readSizes, writeSave } from "./saves.ts";
import { isPlayersFrame, isSettingsPage } from "./senders.ts";
import { forgetClosedTabs, serveSockets } from "./sockets.ts";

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

async function answerFrame(question: FrameQuestion): Promise<Answers[FrameQuestion["kind"]]> {
  switch (question.kind) {
    case "grants":
      return grants(question.origin, question.to);
    case "saves":
      return readSaves(question.movie);
    case "save": {
      const { movie, isBox, key, bytes } = question;
      const value = bytes === null ? null : Uint8Array.fromBase64(bytes);
      return writeSave(movie, isBox, key, value).then(
        () => null,
        (error) => (error instanceof Error ? error.message : String(error)),
      );
    }
    case "keeps-site":
      await keepWithSite(question.movie);
      return null;
    case "box":
      return makeBox(question.movie, question.keys);
  }
}

async function answerSettings(
  question: SettingsQuestion,
): Promise<Answers[SettingsQuestion["kind"]]> {
  if (question.kind === "sizes") {
    return readSizes();
  }

  await deleteSaves(question.origin);
  return null;
}

// Saves one after another, as they were made, and none read before the last page's are written.
let saved: Promise<unknown> = Promise.resolve();

/** What a question comes to; null where it is not the sender's to ask. */
function answerTo(question: Question, sender: chrome.runtime.MessageSender) {
  if (question.kind === "wanted") {
    return wantedIn(sender);
  }

  // A page may have taken over the process that its content script runs in. That one could ask for
  // any site's saves by naming the site: it is never asked whose they are, but refused.
  let answering: Promise<unknown>;
  if (question.kind === "sizes" || question.kind === "delete-saves") {
    if (!isSettingsPage(sender)) {
      return null;
    }

    answering = saved.then(() => answerSettings(question));
  } else {
    if (!isPlayersFrame(sender)) {
      return null;
    }

    if (question.kind === "grants") {
      return answerFrame(question);
    }

    answering = saved.then(() => answerFrame(question));
  }

  saved = answering.catch(() => {});
  return answering;
}

chrome.runtime.onMessage.addListener((question: Question, sender, answer) => {
  const answering = answerTo(question, sender);
  answering?.then(
    (value) => answer({ value }),
    (error) => answer({ error: String(error) }),
  );
  return answering !== null;
});
