// The system's clipboard for the page, whose own async Clipboard API the
// window's permissions refuse: what a SWF copies, and the text a Paste
// chosen from the context menu takes. Each is asked within the user's click
// or key, as the page's player asks it, and checked here to be.
import type { Clipboard, ClipboardItem, IpcMain, IpcMainEvent, IpcMainInvokeEvent } from "electron";

type Event = IpcMainEvent | IpcMainInvokeEvent;

export interface ClipboardBridgeHost {
  ipcMain: Pick<IpcMain, "handle" | "on">;
  clipboard: Pick<Clipboard, "readText" | "write">;
  ClipboardItem: new (types: Record<string, string>) => ClipboardItem;
}

/**
 * `allowed` tells whether a message comes from the window's page while a
 * SWF plays; `gesture` when the user last clicked or pressed a key, null
 * where that was not just now. Each allows one read, and the writes of
 * what hears it, a paste's listeners among them.
 */
export function bridgeClipboard(
  allowed: (event: Event) => boolean,
  gesture: () => number | null,
  { ipcMain, clipboard, ClipboardItem }: ClipboardBridgeHost,
): void {
  let readAt: number | null = null;
  ipcMain.handle("clipboard:read", (event) => {
    const at = gesture();
    if (!allowed(event) || at === null || at === readAt) {
      return null;
    }

    readAt = at;
    return clipboard.readText();
  });
  ipcMain.on("clipboard:write", (event, text: unknown, html: unknown) => {
    if (
      typeof text === "string" &&
      (html === undefined || typeof html === "string") &&
      allowed(event) &&
      gesture() !== null
    ) {
      const types = { "text/plain": text, ...(html === undefined ? {} : { "text/html": html }) };
      // Refused, the system's clipboard keeps what it had.
      clipboard.write([new ClipboardItem(types)]).catch(() => {});
    }
  });
}
