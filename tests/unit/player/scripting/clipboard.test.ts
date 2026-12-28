// The clipboard's rules: writes in a gesture reach the host once it ends,
// a copy's are the event's to carry, and a host's failure stays its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { browserClipboard } from "../../../../packages/player/dist/hosts.js";
import { Clipboard } from "../../../../packages/player/dist/scripting/clipboard.js";

test("a gesture's writes reach the host once the outermost ends; a copy's do not", () => {
  const written: unknown[] = [];
  const clipboard = new Clipboard({ write: (data) => written.push(data) });
  clipboard.gesture(() => {
    clipboard.gesture(() => clipboard.set("air:text", "one"));
    assert.deepEqual(written, []);
  });
  assert.deepEqual(written, [{ text: "one" }]);

  assert.deepEqual(
    clipboard.collect(() => clipboard.set("air:text", "two")),
    { text: "two" },
  );
  assert.equal(written.length, 1);
});

test("a host whose write throws leaves the gesture's result as it was", () => {
  const clipboard = new Clipboard({
    write: () => {
      throw new Error("refused");
    },
  });
  assert.equal(
    clipboard.gesture(() => {
      clipboard.set("air:text", "one");
      return 7;
    }),
    7,
  );
  assert.equal(clipboard.data.text, "one");
});

test("the browser's copy command is used where it has no Clipboard API, and not where that refuses", async (t) => {
  const events = new EventTarget();
  let copied = 0;
  const give = (name: string, value: unknown) => {
    const own = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() =>
      own ? Object.defineProperty(globalThis, name, own) : Reflect.deleteProperty(globalThis, name),
    );
  };
  const command = { fails: false };
  give("addEventListener", events.addEventListener.bind(events));
  give("removeEventListener", events.removeEventListener.bind(events));
  give("document", {
    execCommand() {
      if (command.fails) {
        throw new Error("refused");
      }

      events.dispatchEvent(
        Object.assign(new Event("copy"), { clipboardData: { setData: () => copied++ } }),
      );
    },
  });

  give("navigator", {});
  browserClipboard()?.write({ text: "over http" });
  assert.equal(copied, 1);

  // Whatever the command does, the user's own next copy is left alone.
  command.fails = true;
  assert.throws(() => browserClipboard()?.write({ text: "refused" }));
  const own = new Event("copy", { cancelable: true });
  events.dispatchEvent(own);
  assert.equal(own.defaultPrevented, false);

  command.fails = false;
  give("navigator", { clipboard: { writeText: () => Promise.reject(new Error("denied")) } });
  browserClipboard()?.write({ text: "denied by the page's Permissions-Policy" });
  await new Promise(setImmediate);
  assert.equal(copied, 1);
});
