// What the app says of itself, for a problem report above all, and the Help menu that says it: its
// version, the details Copy Version Details copies, and the repository's form
// (.github/ISSUE_TEMPLATE/bug.yml) that Report a Problem opens with them filled in. None of it
// names what plays, a path or the user.
import { readFileSync } from "node:fs";
import type { MenuItemConstructorOptions } from "electron";

const SITE = "https://swf2es.dev/";
const NEW_ISSUE = "https://github.com/swf2es/swf2es/issues/new";
const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "macOS",
  linux: "Linux",
  win32: "Windows",
};

/** The version alone, or with the commit `commit` names, as launch.ts gives a checkout's. */
export function buildLabel(version: string, commit: string | undefined): string {
  return /^[0-9a-f]{7,40}$/.test(commit ?? "") ? `${version} (${commit})` : version;
}

const { version } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { version: string };
/** The app's version, and its commit in a checkout: "0.1.66 (e33d2e3c5007)". */
export const build = buildLabel(version, process.env.SWF2ES_DESKTOP_BUILD);

/** What the app runs in: Electron's process, or a test's. */
export interface Runtime {
  platform: NodeJS.Platform;
  arch: string;
  versions: { electron?: string; chrome?: string };
  getSystemVersion(): string;
}

/** A line for Electron and Chromium, and one for the system. */
function environment(runtime: Runtime): string[] {
  const { platform, arch, versions } = runtime;
  return [
    `Electron ${versions.electron}, Chromium ${versions.chrome}`,
    `${SYSTEMS[platform] ?? platform} ${runtime.getSystemVersion()}, ${arch}`,
  ];
}

export function versionDetails(label: string, runtime: Runtime): string {
  return [`swf2es ${label}`, ...environment(runtime)].join("\n");
}

/** The form's URL, its fields named by their ids. */
export function reportUrl(label: string, runtime: Runtime): string {
  return `${NEW_ISSUE}?${new URLSearchParams({
    template: "bug.yml",
    title: "Desktop: ",
    where: "desktop app",
    version: label,
    environment: environment(runtime).join("\n"),
    // For a blank issue, which GitHub opens where the form has gone by another name since.
    body: versionDetails(label, runtime),
  })}`;
}

/**
 * The Help menu: `copy` takes the text it copies, `open` the page it opens in the user's browser.
 * Its About names the version, as the player's own menu does, and opens the site as that does; on
 * macOS the application menu has the platform's About instead.
 */
export function helpMenu(
  label: string,
  runtime: Runtime,
  copy: (text: string) => void,
  open: (url: string) => void,
): MenuItemConstructorOptions {
  return {
    role: "help",
    label: "&Help",
    submenu: [
      {
        id: "report-problem",
        label: "&Report a Problem",
        click: () => open(reportUrl(label, runtime)),
      },
      {
        id: "copy-version",
        label: "&Copy Version Details",
        click: () => copy(versionDetails(label, runtime)),
      },
      ...(runtime.platform === "darwin"
        ? []
        : [
            { type: "separator" as const },
            { id: "about", label: `&About swf2es ${label}`, click: () => open(SITE) },
          ]),
    ],
  };
}
