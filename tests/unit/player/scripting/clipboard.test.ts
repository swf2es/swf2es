// The clipboard's rules: writes in a gesture reach the host once it ends,
// a copy's are the event's to carry, and a host's failure stays its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { browserClipboard, type ClipboardHost } from "../../../../packages/player/dist/hosts.js";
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

test("a script reads only within a paste it may read, and only what the paste brings", () => {
  const clipboard = new Clipboard({ write: () => {} });
  assert.equal(clipboard.read, undefined);
  clipboard.paste({ text: "one" }, () => {
    assert.ok(clipboard.readable && clipboard.writable);
    assert.equal(clipboard.data.text, "one");
  });
  clipboard.paste(
    { text: "two" },
    () => {
      assert.ok(!clipboard.readable && clipboard.writable);
      assert.equal(clipboard.data.text, "two");
    },
    false,
  );
  // An empty clipboard has no text to give.
  clipboard.paste({ text: "" }, () => assert.equal(clipboard.get("air:text"), undefined));
  assert.ok(!clipboard.readable);
});

test("a menu's Paste reads the host's clipboard, or the SWF's own where there is no host", async () => {
  const host = {
    text: "system",
    write() {},
    async read() {
      return { text: this.text };
    },
  };
  assert.deepEqual(await new Clipboard(host).read?.(), { text: "system" });

  const alone = new Clipboard(null);
  alone.gesture(() => alone.set("air:text", "own"));
  assert.deepEqual(await alone.read?.(), { text: "own" });
});

test("a host's failures stay its own, and it may answer at once", async () => {
  const fails = () => {
    throw new Error("refused");
  };
  const clipboard = new Clipboard({ write: fails, read: fails });
  clipboard.write({ text: "one" });
  assert.equal(clipboard.data.text, "one");
  await assert.rejects(async () => clipboard.read?.(), /refused/);

  // A promise of its write's that fails is nobody's unhandled rejection.
  new Clipboard({ write: async () => fails() }).write({ text: "two" });
  await new Promise((done) => setImmediate(done));

  const read = (() => ({ text: "at once" })) as unknown as ClipboardHost["read"];
  assert.deepEqual(await new Clipboard({ write: () => {}, read }).read?.(), { text: "at once" });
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
  // The command copies alone: nothing there reads.
  assert.equal(browserClipboard()?.read, undefined);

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

  give("navigator", { clipboard: { writeText: () => {}, readText: async () => "read" } });
  assert.deepEqual(await browserClipboard()?.read?.(), { text: "read" });
});
