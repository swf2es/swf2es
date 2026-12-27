import { find } from "../shared/dom";
import { readSettings, type Settings, writeSettings } from "../shared/settings";
import { showRelay } from "./relay";

const reload = find<HTMLButtonElement>("#reload");
const settings = await readSettings();

for (const input of document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")) {
  const name = input.name as keyof Settings;
  input.checked = settings[name];
  input.addEventListener("change", async () => {
    await writeSettings({ [name]: input.checked });
    reload.hidden = false;
  });
}

reload.addEventListener("click", async () => {
  await chrome.tabs.reload();
  window.close();
});

await showRelay();
