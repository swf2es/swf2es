import { find } from "../shared/dom.ts";
import { PLAY_ONCE } from "../shared/messages.ts";
import { readSettings, siteOf, writeSettings } from "../shared/settings.ts";
import { showConnections } from "./connections.ts";

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
// Null for a page of the browser's or another extension's, whose address we are not told either.
const site = siteOf(tab?.url ?? "");

const input = (name: string) => find<HTMLInputElement>(`input[name=${name}]`);
const siteSwitch = input("site");
const play = find<HTMLButtonElement>("#play");
const reload = find<HTMLButtonElement>("#reload");
const status = find("[role=status]");

/** Shows the switches as they are stored. */
async function show(): Promise<void> {
  const { flash, ruffle, smooth, off, ignorePolicy } = await readSettings();
  const isOn = site !== null && !off.includes(site);
  input("flash").checked = flash;
  input("ruffle").checked = ruffle;
  input("smooth").checked = smooth;
  siteSwitch.checked = isOn;
  input("policy").checked = site !== null && ignorePolicy.includes(site);
  // What is played by itself needs no button.
  play.hidden = isOn && flash;
}

/** Stores what a click on `box` made of the switches. */
function onChange(box: HTMLInputElement, change: (on: boolean) => Promise<void>): void {
  box.addEventListener("change", async () => {
    await change(box.checked);
    await show();
    reload.hidden = site === null;
    status.textContent = "";
  });
}

for (const name of ["flash", "ruffle"] as const) {
  onChange(input(name), (on) => writeSettings({ [name]: on }));
}

// The players in open pages hear of it at once, so no page needs loading again.
input("smooth").addEventListener("change", () =>
  writeSettings({ smooth: input("smooth").checked }),
);

if (site !== null && tab?.id !== undefined) {
  const { id } = tab;
  find("#site").hidden = false;
  find("#host").textContent = site;
  /** Puts the site on a list, or takes it off, as stored now: another window's popup may have changed it. */
  const list = async (name: "off" | "ignorePolicy", isOn: boolean) => {
    const others = (await readSettings())[name].filter((other) => other !== site);
    await writeSettings({ [name]: isOn ? [...others, site] : others });
  };
  onChange(siteSwitch, (on) => list("off", !on));
  // The worker goes by it from the next request on.
  input("policy").addEventListener("change", () => list("ignorePolicy", input("policy").checked));

  play.addEventListener("click", async () => {
    const target = { tabId: id, allFrames: true };
    try {
      // For a page that looks for Flash's plug-in only now, as one of its own buttons is pressed.
      await chrome.scripting.executeScript({ target, world: "MAIN", files: ["swf2es/plugin.js"] });
      const found = await chrome.tabs.sendMessage<string, true | undefined>(id, PLAY_ONCE);
      status.textContent = found
        ? "Playing until you leave the page."
        : "No Flash found on this page.";
      play.hidden = found === true;
    } catch {
      // It was open before the extension was installed, or is one that no extension may touch.
      status.textContent = "Reload the page first, then press Play.";
      reload.hidden = false;
    }
  });

  reload.addEventListener("click", async () => {
    await chrome.tabs.reload(id);
    window.close();
  });
}

await Promise.all([show(), showConnections()]);
// Hidden until then, so that no switch is seen to move.
document.body.hidden = false;
