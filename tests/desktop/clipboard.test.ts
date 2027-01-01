// The page's reach of the system's clipboard: only from the window's own page
// while a SWF plays, and within a click or a key, each good for one read.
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
  const state = { allowed: true, gesture: false, reads: 0 };
  bridgeClipboard(
    () => state.allowed,
    (once) => {
      const had = state.gesture;
      state.gesture &&= !once;
      return had;
    },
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
  const { state, send } = bridge();
  assert.equal(await send("clipboard:read"), null);
  state.gesture = true;
  assert.equal(await send("clipboard:read"), "system");
  assert.equal(await send("clipboard:read"), null);
  state.gesture = true;
  state.allowed = false;
  assert.equal(await send("clipboard:read"), null);
  assert.equal(state.reads, 1);
});

test("a copy is written in a gesture, which stays, and only as text", () => {
  const { state, written, send } = bridge();
  send("clipboard:write", "unasked");
  state.gesture = true;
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
