// The settings page, in a tab of its own: the popup's switches for every site and a few more, the
// sites that have one of their own, and what is kept: saves, compiled code, answers about servers.
import { openCompiled } from "../shared/compiled.ts";
import { showConnections } from "../shared/connections.ts";
import { askFirst, find, showList } from "../shared/dom.ts";
import { askWorker } from "../shared/messages.ts";
import {
  DEFAULTS,
  listSite,
  onSettingsChanged,
  readSettings,
  writeSettings,
} from "../shared/settings.ts";

const SWITCHES = ["flash", "ruffle", "smooth", "sharpBitmaps", "cache"] as const;
const input = (name: string) => find<HTMLInputElement>(`input[name=${name}]`);
const drawer = find<HTMLSelectElement>("select[name=drawer]");
const clear = find<HTMLButtonElement>("#clear");
const compiled = openCompiled();

let isSaid: ReturnType<typeof setTimeout> | undefined;
/** Tells what was done, a screen reader too, for as long as it takes to read. */
function say(done: string): void {
  const status = find("[role=status]");
  status.textContent = done;
  clearTimeout(isSaid);
  isSaid = setTimeout(() => status.replaceChildren(), 8000);
}

/** A size as people read it: 0.4 KB, 12 KB, 1.3 MB. */
function readable(bytes: number): string {
  const kilobytes = bytes / 1024;
  const [size, unit] = kilobytes < 1000 ? [kilobytes, "KB"] : [kilobytes / 1024, "MB"];
  return `${size.toLocaleString("en", { maximumFractionDigits: size < 10 ? 1 : 0 })} ${unit}`;
}

async function showSettings(): Promise<void> {
  const settings = await readSettings();
  for (const name of SWITCHES) {
    input(name).checked = settings[name];
  }

  drawer.value = settings.drawer;
  const sites = (name: "off" | "ignorePolicy") =>
    settings[name].toSorted().map((site) => ({
      text: site,
      async remove() {
        await listSite(name, site, false);
        await showSettings();
        say(`${site} was removed.`);
      },
    }));
  showList(find("#off-sites"), sites("off"), "Remove");
  showList(find("#policy-sites"), sites("ignorePolicy"), "Remove");
}

async function showSaves(): Promise<void> {
  const sizes = await askWorker({ kind: "sizes" });
  const items = sizes.map(([origin, bytes]) => ({
    text: origin,
    more: readable(bytes),
    async remove() {
      await askWorker({ kind: "delete-saves", origin });
      await showSaves();
      // The movies that are open there are not told (background/saves.ts).
      say(`The saves of ${origin} were deleted. Load its open pages again to save anew.`);
    },
  }));
  showList(find("#saves-sites"), items, "Delete", "Delete its saves?");
}

async function showSize(): Promise<void> {
  const size = await compiled.size().catch(() => 0);
  find("#size").textContent = `${readable(size)} of ${readable(compiled.maxBytes)}`;
}

for (const name of SWITCHES) {
  input(name).addEventListener("change", () => writeSettings({ [name]: input(name).checked }));
}

drawer.addEventListener("change", () =>
  writeSettings({ drawer: drawer.value === "gpu" ? "gpu" : "auto" }),
);
clear.addEventListener("click", async () => {
  await compiled.clear();
  await showSize();
  say("The compiled code was cleared.");
});
askFirst(find("#reset"), "Reset every setting?", async () => {
  await writeSettings(DEFAULTS);
  await showSettings();
  say("Every setting is as it was at first.");
});

// Another page may change what is shown here: the popup the settings, and open movies the rest.
onSettingsChanged(showSettings);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    void showSaves();
    void showSize();
  }
});

await Promise.all([showSettings(), showSaves(), showSize(), showConnections()]);
// Hidden until then, so that no switch is seen to move.
document.body.hidden = false;
