import assert from "node:assert/strict";
import { test } from "node:test";
import type { SecureSocketEvents } from "../../../packages/player/dist/hosts.js";
import { configure, socketHost } from "../../../packages/web/dist/config.js";

const events: SecureSocketEvents = {
  certificate() {},
  open() {},
  data() {},
  close() {},
  error() {},
};

/** What `connect` tells its events by the next microtask, as text. */
async function told(connect: (events: SecureSocketEvents) => void): Promise<string[]> {
  const seen: string[] = [];
  connect({
    ...events,
    certificate: (status) => seen.push(`certificate:${status}`),
    error: (message) => seen.push(`error:${message}`),
    close: () => seen.push("close"),
  });
  await Promise.resolve();
  return seen;
}

test("secure sockets have a relay only where secureSocketProxy names one", async () => {
  configure({
    socketProxy: [{ host: "plain.example", port: 1, proxyUrl: "wss://relay.example/" }],
  });
  // SecureSocket.isSupported reads this capability: false without the option.
  assert.equal(socketHost()?.secure, undefined);

  configure({
    socketProxy: undefined,
    secureSocketProxy: (host, port) =>
      host === "server.example" ? `ws://relay.example/${port}` : null,
  });
  const host = socketHost();
  assert.ok(host?.secure);
  // Plain sockets keep socketProxy's relays: none now.
  assert.deepEqual(await told((e) => host.connect("server.example", 443, e)), [
    "error:Error #2031: Socket Error.",
  ]);
  // Mapped, but to ws:// off the loopback; and not mapped. No WebSocket is made for either.
  for (const name of ["server.example", "other.example"]) {
    assert.deepEqual(
      await told((e) => host.secure?.connect(name, 443, e, { certificates: [], timeout: 20_000 })),
      [`error:Error #2031: Socket Error. URL: ${name}`, "close"],
    );
  }

  configure({
    secureSocketProxy: [{ host: "server.example", port: 443, proxyUrl: "wss://relay.example/" }],
  });
  assert.ok(socketHost()?.secure);
  configure({ secureSocketProxy: undefined });
  assert.equal(socketHost(), undefined);
});

test("both proxies serve their own sockets, and an embedder's sockets take the place of both", async () => {
  configure({
    socketProxy: (host) => (host === "plain.example" ? "ws://relay.invalid/plain" : undefined),
    secureSocketProxy: [{ host: "server.example", port: 443, proxyUrl: "" }],
  } as Parameters<typeof configure>[0]);
  const host = socketHost();
  assert.ok(host?.secure);
  // Unmapped for the plain proxy: an undefined answer is none, as null is.
  assert.deepEqual(await told((e) => host.connect("server.example", 443, e)), [
    "error:Error #2031: Socket Error.",
  ]);
  // An empty proxyUrl is no relay either.
  assert.deepEqual(
    await told((e) =>
      host.secure?.connect("server.example", 443, e, { certificates: [], timeout: 20_000 }),
    ),
    ["error:Error #2031: Socket Error. URL: server.example", "close"],
  );

  const own = { connect: () => ({ send() {}, close() {} }) };
  configure({ sockets: own });
  assert.equal(socketHost(), own);
  // Its own choice whether to have secure sockets: the relays give it none.
  assert.equal(socketHost()?.secure, undefined);
  configure({ sockets: undefined, socketProxy: undefined, secureSocketProxy: undefined });
});

test("a list's entry for this machine serves whichever name a SWF calls it", () => {
  const opened: string[] = [];
  const real = globalThis.WebSocket;
  globalThis.WebSocket = class {
    constructor(url: string) {
      opened.push(url);
    }
    addEventListener() {}
  } as unknown as typeof WebSocket;
  const warnings: string[] = [];
  try {
    configure({
      socketProxy: [
        { host: "127.0.0.1", port: 1, proxyUrl: "ws://relay.invalid/ip" },
        { host: "localhost", port: 2, proxyUrl: "ws://relay.invalid/name" },
        { host: "127.0.0.1", port: 3, proxyUrl: "ws://relay.invalid/other" },
        { host: "localhost", port: 3, proxyUrl: "ws://relay.invalid/exact" },
        { host: "game.example", port: 4, proxyUrl: "ws://relay.invalid/game" },
      ],
    });
    const host = socketHost((message) => warnings.push(message));
    host?.connect("localhost", 1, events);
    host?.connect("127.0.0.1", 2, events);
    // Its own entry before another name's, wherever it stands in the list.
    host?.connect("localhost", 3, events);
    host?.connect("Game.example", 4, events);
    assert.deepEqual(opened.splice(0), [
      "ws://relay.invalid/ip",
      "ws://relay.invalid/name",
      "ws://relay.invalid/exact",
      "ws://relay.invalid/game",
    ]);
    assert.deepEqual(warnings, []);

    // Another port, or another machine, is not this one's.
    host?.connect("localhost", 4, events);
    host?.connect("other.example", 1, events);
    assert.deepEqual(opened, []);
    assert.deepEqual(warnings, [
      "swf2es: socketProxy has no entry for localhost:4, so the SWF cannot connect to it",
      "swf2es: socketProxy has no entry for other.example:1, so the SWF cannot connect to it",
    ]);
  } finally {
    globalThis.WebSocket = real;
    configure({ socketProxy: undefined });
  }
});

/** A fresh copy of config.js, whose module cache is made once a page. */
async function freshConfig(
  copy: string,
): Promise<typeof import("../../../packages/web/dist/config.js")> {
  const url = new URL("../../../packages/web/dist/config.js", import.meta.url);
  url.search = copy;
  return import(url.href);
}

test("the module cache is on by default in 64 MiB, and takes the size it is given", async () => {
  const global = globalThis as { indexedDB?: unknown };
  // One that never opens: only the size it is made with is asked.
  global.indexedDB = { open: () => ({}) };
  try {
    const sizes: (number | undefined | false)[] = [];
    for (const [copy, cache] of [
      ["default", undefined],
      ["true", true],
      ["sized", { maxBytes: 300 * 1024 * 1024 }],
      ["nan", { maxBytes: Number.NaN }],
      ["zero", { maxBytes: 0 }],
      ["off", false],
    ] as const) {
      const config = await freshConfig(copy);
      config.configure({ cache });
      const made = config.moduleCacheOptions(true).moduleCache as { maxBytes: number } | undefined;
      sizes.push(made === undefined ? false : made.maxBytes);
    }

    const mib = 1024 * 1024;
    assert.deepEqual(sizes, [64 * mib, 64 * mib, 300 * mib, 64 * mib, 64 * mib, false]);

    // None where the page has no IndexedDB.
    delete global.indexedDB;
    assert.equal((await freshConfig("none")).moduleCacheOptions(true).moduleCache, undefined);
  } finally {
    delete global.indexedDB;
  }
});

test("a cache of the embedder's own is used as it is, without IndexedDB too", async () => {
  const config = await freshConfig("own-cache");
  const cache = { get: async () => undefined, put: async () => {}, delete: async () => {} };
  config.configure({ cache });
  assert.equal("indexedDB" in globalThis, false);
  assert.equal(config.moduleCacheOptions(true).moduleCache, cache);
  assert.equal(config.moduleCacheOptions(false).moduleCache, undefined);
  config.configure({ cache: false });
  assert.equal(config.moduleCacheOptions(true).moduleCache, undefined);
});

test("a player whose element opts out gets no cache, and opens no database for it", async () => {
  const global = globalThis as { indexedDB?: unknown };
  let opens = 0;
  global.indexedDB = {
    open: () => {
      opens++;
      return {};
    },
  };
  try {
    const config = await freshConfig("opted-out");
    assert.equal(config.moduleCacheOptions(false).moduleCache, undefined);
    assert.equal(opens, 0);

    // The page's other players share one cache, which the opted-out one never saw.
    const shared = config.moduleCacheOptions(true).moduleCache;
    assert.ok(shared);
    assert.equal(config.moduleCacheOptions(true).moduleCache, shared);
    assert.equal(config.moduleCacheOptions(false).moduleCache, undefined);
    assert.equal(opens, 1);

    // The page's false holds whatever the element says.
    const off = await freshConfig("page-off");
    off.configure({ cache: false });
    assert.equal(off.moduleCacheOptions(true).moduleCache, undefined);
    assert.equal(opens, 1);
  } finally {
    delete global.indexedDB;
  }
});
