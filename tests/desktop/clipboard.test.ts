// The page's reach of the system's clipboard: only from the window's own page
// while a SWF plays, and within a click or a key, each good for one read
// and what is written after it.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bridgeClipboard,
  type ClipboardBridgeHost,
} from "../../apps/desktop/src/main/clipboard.ts";

type Event = Parameters<Parameters<typeof bridgeClipboard>[0]>[0];

function bridge() {
  const handlers = new Map<string, (event: Event, ...args: unknown[]) => unknown>();
  const on = (name: string, handler: (event: Event, ...args: unknown[]) => unknown) => {
    handlers.set(name, handler);
  };
  const written: unknown[] = [];
  /** `gesture`: when the user last clicked, null where that is not just now. */
  const state = { allowed: true, gesture: null as number | null, reads: 0 };
  bridgeClipboard(
    () => state.allowed,
    () => state.gesture,
    {
      ipcMain: { handle: on, on } as unknown as ClipboardBridgeHost["ipcMain"],
      clipboard: {
        readText: async () => {
          state.reads++;
          return "system";
        },
        write: async ([item]) => {
          written.push(item);
        },
      },
      ClipboardItem: class {
        constructor(types: Record<string, string>) {
          Object.assign(this, types);
        }
      } as unknown as ClipboardBridgeHost["ClipboardItem"],
    },
  );
  const send = (name: string, ...args: unknown[]) => handlers.get(name)?.({} as Event, ...args);
  return { state, written, send };
}

test("the clipboard is read once for a click or a key, and never without one", async () => {
  const { state, written, send } = bridge();
  assert.equal(await send("clipboard:read"), null);
  state.gesture = 1;
  assert.equal(await send("clipboard:read"), "system");
  assert.equal(await send("clipboard:read"), null);
  // What a paste's listeners write is in the same click.
  send("clipboard:write", "heard");
  assert.equal(written.length, 1);
  state.gesture = 2;
  state.allowed = false;
  assert.equal(await send("clipboard:read"), null);
  state.allowed = true;
  assert.equal(await send("clipboard:read"), "system");
  assert.equal(state.reads, 2);
});

test("a copy is written in a gesture, which stays, and only as text", () => {
  const { state, written, send } = bridge();
  send("clipboard:write", "unasked");
  state.gesture = 1;
  send("clipboard:write", "one");
  send("clipboard:write", "two", "<b>two</b>");
  send("clipboard:write", 3);
  send("clipboard:write", "four", 4);
  state.allowed = false;
  send("clipboard:write", "five");
  assert.deepEqual(
    written.map((item) => ({ ...(item as object) })),
    [{ "text/plain": "one" }, { "text/plain": "two", "text/html": "<b>two</b>" }],
  );
});
