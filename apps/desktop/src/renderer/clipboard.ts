// The player's clipboard through the shell, which reads it with no prompt,
// but only in the click or key that chose Paste (main/clipboard.ts).
import type { ClipboardHost } from "@swf2es/player";
import type { DesktopClipboard } from "../shared/api.js";

export const shellClipboard = (shell: DesktopClipboard): ClipboardHost => ({
  write: ({ text, html }) => shell.write(text, html),
  read: async () => {
    const text = await shell.read();
    return text === null ? null : { text };
  },
});
