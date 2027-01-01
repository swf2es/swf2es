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
 * SWF plays; `gesture` whether the user has just clicked or pressed a key,
 * and with `once` takes that click or key, which allows one read and no more.
 */
export function bridgeClipboard(
  allowed: (event: Event) => boolean,
  gesture: (once: boolean) => boolean,
  { ipcMain, clipboard, ClipboardItem }: ClipboardBridgeHost,
): void {
  ipcMain.handle("clipboard:read", (event) =>
    allowed(event) && gesture(true) ? clipboard.readText() : null,
  );
  ipcMain.on("clipboard:write", (event, text: unknown, html: unknown) => {
    if (
      typeof text === "string" &&
      (html === undefined || typeof html === "string") &&
      allowed(event) &&
      gesture(false)
    ) {
      const types = { "text/plain": text, ...(html === undefined ? {} : { "text/html": html }) };
      // Refused, the system's clipboard keeps what it had.
      clipboard.write([new ClipboardItem(types)]).catch(() => {});
    }
  });
}
