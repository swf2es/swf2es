/** What the popup and the settings page set. */
export interface Settings {
  /** Play the page's own Flash tags, <object> and <embed>. */
  flash: boolean;
  /** Take over the players a page's Ruffle, or the Ruffle extension, makes. */
  ruffle: boolean;
  /** Show small moves at up to twice the SWF's frame rate (@swf2es/web's `interpolate`). */
  smooth: boolean;
  /** Keep drawn bitmaps at the screen's resolution (its `bitmapResolution`). */
  sharpBitmaps: boolean;
  /** What draws into bitmaps (its `drawer`). */
  drawer: "auto" | "gpu";
  /** Keep compiled code for the next visit (player/compiled.ts). */
  cache: boolean;
  /** The sites (siteOf) whose pages are left as they are, whatever the two above say. */
  off: string[];
  /** The sites whose pages' SWFs read other sites' data without a policy file. */
  ignorePolicy: string[];
}

export const DEFAULTS: Readonly<Settings> = {
  flash: true,
  ruffle: false,
  smooth: false,
  sharpBitmaps: false,
  drawer: "auto",
  cache: true,
  off: [],
  ignorePolicy: [],
};

export async function readSettings(): Promise<Settings> {
  return chrome.storage.local.get<Settings>(DEFAULTS);
}

export async function writeSettings(changed: Partial<Settings>): Promise<void> {
  await chrome.storage.local.set(changed);
}

/** Puts a site on one of the lists, or takes it off, as stored now: another page may have changed it. */
export async function listSite(
  name: "off" | "ignorePolicy",
  site: string,
  isOn: boolean,
): Promise<void> {
  const others = (await readSettings())[name].filter((other) => other !== site);
  await writeSettings({ [name]: isOn ? [...others, site] : others });
}

export function onSettingsChanged(listener: () => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && Object.keys(DEFAULTS).some((name) => name in changes)) {
      listener();
    }
  });
}

/**
 * The site a page is of: its host's name, whatever the port and over http and https alike, as
 * Chrome's own match patterns have it. Another subdomain is another site. Null for a page we
 * never run on.
 */
export function siteOf(url: string): string | null {
  const { protocol, hostname } = URL.parse(url) ?? {};
  return hostname && /^https?:$/.test(protocol ?? "") ? hostname.replace(/\.$/, "") : null;
}
