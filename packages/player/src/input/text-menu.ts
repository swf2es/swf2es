// The entries Flash's context menu has for text: Cut, Copy, Paste, Delete
// and Select All, over a text field or where a ContextMenu asks for them,
// and those of a link. Their names, order and when each is enabled are
// Flash Player 32's, or AIR's where the movie is an application. What they
// do to a field goes through the keyboard of its VM, as the keys' own.
import { type DisplayObject, TextObject } from "../display/display.js";
import type { ClipboardHost } from "../hosts.js";
import type { MenuItem } from "./context-menu.js";
import type { Keyboard } from "./keyboard.js";

const DELETE = 46;
const A = 65;

/** The five entries, by the name of the event a ContextMenu's clipboardMenu sends. */
export type TextEntry = "cut" | "copy" | "paste" | "clear" | "selectAll";

const ENTRIES: readonly (readonly [TextEntry, string])[] = [
  ["cut", "Cut"],
  ["copy", "Copy"],
  ["paste", "Paste"],
  ["clear", "Delete"],
  ["selectAll", "Select All"],
];

/** The five, Select All below a line in Flash Player and not in AIR. */
export function textEntries(
  air: boolean,
  enabled: Record<TextEntry, boolean>,
  choose: (entry: TextEntry) => void,
): MenuItem[] {
  return ENTRIES.map(([entry, caption]) => ({
    caption,
    enabled: enabled[entry],
    separatorBefore: entry === "selectAll" && !air,
    select: () => {
      if (enabled[entry]) {
        choose(entry);
      }
    },
  }));
}

/** What a text field's entries act by. */
export interface FieldHost {
  keyboard: Keyboard;
  clipboard: ClipboardHost | null;
  air: boolean;
  /** What has the focus while its movie plays, null once it is gone. */
  focused(): DisplayObject | null;
  /** `body` as the handling of a user's event in the field's movie. */
  run(body: () => void): void;
}

/** Whether `d` is a field the five entries show over: selectable, and with the focus, as a right press gives it. */
export const takesEntries = (d: DisplayObject | null, focus: DisplayObject | null) =>
  d instanceof TextObject && d.selectable && d === focus ? d : null;

/**
 * The five over `field`, for what it is and has selected as the menu opens:
 * a password's selection is only deleted, or typed over, as by the keys.
 * Whether the clipboard holds text is not known before Paste is chosen: a
 * host is asked for it only then.
 */
export function fieldEntries(field: TextObject, host: FieldHost): MenuItem[] {
  const { keyboard, clipboard } = host;
  const input = field.type === "input";
  const selected = () => field.selection[0] !== field.selection[1];
  const readable = selected() && !field.displayAsPassword;
  const act = (body: () => void) => {
    // A script may have moved the focus, or taken the field away, since the menu opened.
    if (host.focused() === field) {
      host.run(body);
    }
  };
  const enabled = {
    cut: input && readable,
    copy: readable,
    paste: input && clipboard?.read !== undefined,
    clear: input && selected(),
    selectAll: true,
  };

  return textEntries(host.air, enabled, (entry) => {
    switch (entry) {
      case "cut":
      case "copy":
        act(() => {
          const data = keyboard.copy(entry === "cut");
          if (data) {
            clipboard?.write(data);
          }
        });
        break;
      case "paste":
        readForPaste(clipboard, (data) => act(() => keyboard.paste(data)));
        break;
      case "clear":
        act(() => {
          if (selected()) {
            keyboard.text({ keyCode: DELETE, charCode: 0 });
          }
        });
        break;
      case "selectAll":
        act(() => keyboard.text({ keyCode: A, charCode: 0, ctrlKey: true }));
        break;
    }
  });
}

/**
 * `paste` with what `clipboard` holds, for a Paste the user has just chosen,
 * once its host has read it: a browser asks the user's leave first, and
 * where it is refused nothing is pasted.
 */
export function readForPaste(
  clipboard: ClipboardHost | null,
  paste: (data: { text: string; html?: string }) => void,
): void {
  clipboard?.read?.().then(
    (data) => {
      if (data) {
        paste(data);
      }
    },
    () => {},
  );
}

/** A link's two entries: `open` opens it, and its address goes to `clipboard`. */
export function linkEntries(
  address: string,
  clipboard: ClipboardHost | null,
  air: boolean,
  open: () => void,
): MenuItem[] {
  // Flash Player copies what follows "event:", AIR the whole.
  const text = !air && address.startsWith("event:") ? address.slice(6) : address;
  return [
    { caption: air ? "Open Link" : "Open", enabled: true, select: open },
    {
      caption: air ? "Copy Link" : "Copy link location",
      enabled: true,
      select: () => clipboard?.write({ text }),
    },
  ];
}

/** `items` with `more` after them, below a line. */
export function below(items: MenuItem[], more: MenuItem[]): MenuItem[] {
  return items.length === 0 || more.length === 0
    ? [...items, ...more]
    : [...items, { ...more[0], separatorBefore: true }, ...more.slice(1)];
}
