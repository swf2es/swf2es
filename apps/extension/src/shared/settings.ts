/** The popup's two switches. */
export interface Settings {
  /** Play the page's own Flash tags, <object> and <embed>. */
  flash: boolean;
  /** Take over the players a page's Ruffle, or the Ruffle extension, makes. */
  ruffle: boolean;
}

const DEFAULTS: Settings = { flash: true, ruffle: false };

export async function readSettings(): Promise<Settings> {
  return chrome.storage.local.get<Settings>(DEFAULTS);
}

export async function writeSettings(changed: Partial<Settings>): Promise<void> {
  await chrome.storage.local.set(changed);
}

export function onSettingsChanged(listener: () => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && Object.keys(DEFAULTS).some((name) => name in changes)) {
      listener();
    }
  });
}
