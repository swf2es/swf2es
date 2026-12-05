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
