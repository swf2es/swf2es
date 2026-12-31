// The IndexedDB module cache where the page's IndexedDB does not serve: a
// database whose opening never settles, one that throws, as where site
// data is blocked, and none at all. Each is a miss, and none holds a load
// back: a player given such a cache loads the libraries in about the time
// one without a cache takes, compiling every module. With a fake database
// in memory: when it writes, what it does once its database opens late or
// is closed under it, and its size. Its work with a real database is
// checked in Chrome (tests/player/module-cache.ts).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Codegen, createCodegen } from "@swf2es/codegen";
import {
  type IndexedDbModuleCacheOptions,
  indexedDbModuleCache,
} from "@swf2es/player-hosts/indexeddb";
import type { ModuleCache } from "../../../packages/player/dist/hosts.js";
import { builtinLibrary, playerglobalLibrary } from "../../../packages/player/dist/index.js";
import { Scripting } from "../../../packages/player/dist/scripting.js";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/** IDBFactory, which node does not declare. */
type Factory = NonNullable<IndexedDbModuleCacheOptions["indexedDB"]>;

/** An IndexedDB whose opening never succeeds nor fails, as a browser's bug may leave it. */
const hanging = { open: () => ({}) } as unknown as Factory;

/** An IndexedDB that refuses, as a browser does for a page that may keep no site data. */
const refusing = {
  open: () => {
    throw new DOMException("The user denied permission to access the database.", "SecurityError");
  },
} as unknown as Factory;

const entry = { module: "m", log: "", lengths: [1, 0] as [number, number] };

/** What `promise` settled to, and after how many ms. */
async function timed<T>(promise: Promise<T>): Promise<{ ms: number; value?: T; error?: unknown }> {
  const start = performance.now();
  try {
    const value = await promise;
    return { ms: performance.now() - start, value };
  } catch (error) {
    return { ms: performance.now() - start, error };
  }
}

/** A request of the fake IndexedDB's, answered in a later task, as the browser's are. */
interface FakeRequest {
  result?: unknown;
  onsuccess?: () => void;
  onerror?: () => void;
  onupgradeneeded?: () => void;
}

/** A store of the fake's: its records by key, and when each was written. */
class FakeStore {
  readonly records = new Map<string, unknown>();
  readonly written = new Map<string, number>();

  readonly keyPath: string | undefined;

  constructor(keyPath?: string) {
    this.keyPath = keyPath;
  }
}

/** A transaction of the fake's: complete once its last request has been answered. */
class FakeTransaction {
  oncomplete?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  private pending = 0;

  private readonly stores: Map<string, FakeStore>;

  constructor(stores: Map<string, FakeStore>) {
    this.stores = stores;
  }

  objectStore(name: string) {
    const store = this.stores.get(name) as FakeStore;
    const answer = (result: () => unknown) => this.request(result);
    return {
      get: (key: string) => answer(() => store.records.get(key)),
      put: (value: Record<string, unknown>, key?: string) =>
        answer(() => {
          const k = key ?? (value[store.keyPath as string] as string);
          store.records.set(k, value);
          store.written.set(k, Date.now());
        }),
      delete: (key: string) => answer(() => store.records.delete(key)),
      clear: () => answer(() => store.records.clear()),
      getAll: () => answer(() => [...store.records.values()]),
      index: () => ({
        getAll: () =>
          answer(() =>
            [...store.records.values()].sort(
              (a, b) => (a as { used: number }).used - (b as { used: number }).used,
            ),
          ),
      }),
    };
  }

  private request(result: () => unknown): FakeRequest {
    const r: FakeRequest = {};
    this.pending++;
    setTimeout(() => {
      r.result = result();
      r.onsuccess?.();
      if (--this.pending === 0) {
        setTimeout(() => {
          if (this.pending === 0) {
            this.oncomplete?.();
          }
        }, 0);
      }
    }, 0);
    return r;
  }
}

/**
 * An IndexedDB in memory, enough for the cache: each open answered after
 * `delay` ms, a database made with an upgrade the first time. `opens`
 * counts them, and `last` is the connection last opened.
 */
function fakeIndexedDb(delay = 0) {
  const stores = new Map<string, FakeStore>();
  const fake = {
    opens: 0,
    stores,
    last: null as null | { onclose?: () => void; onversionchange?: () => void },
    open: () => {
      fake.opens++;
      const request: FakeRequest = {};
      const db = {
        objectStoreNames: [] as string[],
        createObjectStore: (name: string, options?: { keyPath: string }) => {
          stores.set(name, new FakeStore(options?.keyPath));
          return { createIndex() {} };
        },
        deleteObjectStore: (name: string) => stores.delete(name),
        transaction: () => new FakeTransaction(stores),
        close() {},
        onclose: undefined as undefined | (() => void),
        onversionchange: undefined as undefined | (() => void),
      };
      setTimeout(() => {
        request.result = db;
        if (stores.size === 0) {
          request.onupgradeneeded?.();
        }

        fake.last = db;
        request.onsuccess?.();
      }, delay);
      return request;
    },
  };
  return fake;
}

const asFactory = (fake: ReturnType<typeof fakeIndexedDb>) => fake as unknown as Factory;

test("a database that opens after readWait serves the gets that come once it has", async () => {
  // Filled on a visit before.
  const fake = fakeIndexedDb();
  const before = indexedDbModuleCache({ indexedDB: asFactory(fake) });
  await before.put("a", entry);
  before.close();

  const slow = fakeIndexedDb(150);
  for (const [name, store] of fake.stores) {
    slow.stores.set(name, store);
  }

  const cache = indexedDbModuleCache({ indexedDB: asFactory(slow), readWait: 20 });
  assert.equal(await cache.get("a"), undefined, "a get before it opened was not a miss");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await cache.get("a"))?.module, "m", "a get once it opened missed");
  assert.equal(slow.opens, 1);
  cache.close();
});

test("a connection the browser closes is opened again at the next get", async () => {
  const fake = fakeIndexedDb();
  const cache = indexedDbModuleCache({ indexedDB: asFactory(fake) });
  await cache.put("a", entry);
  assert.equal(fake.opens, 1);
  // As Safari closes a page's in the background, or as site data is cleared.
  fake.last?.onclose?.();
  assert.equal((await cache.get("a"))?.module, "m");
  assert.equal(fake.opens, 2);
  cache.close();
});

test("without requestIdleCallback, a put is written once a second has passed without a get", async () => {
  assert.equal(
    typeof (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback,
    "undefined",
  );
  const fake = fakeIndexedDb();
  const cache = indexedDbModuleCache({ indexedDB: asFactory(fake) });
  const start = Date.now();
  const put = cache.put("a", entry);
  // A load's reads, one every 300 ms for 900 ms.
  let lastGet = 0;
  for (let i = 0; i < 4; i++) {
    await cache.get(`other${i}`);
    lastGet = Date.now();
    await new Promise((r) => setTimeout(r, 300));
  }

  await put;
  const written = fake.stores.get("modules")?.written.get("a") as number;
  assert.ok(written - lastGet >= 950, `written ${written - lastGet} ms after the last get`);
  assert.ok(written - start < 3000, `written ${written - start} ms after the put`);
  cache.close();
});

test("maxBytes that is not a positive number is the default", () => {
  assert.equal(indexedDbModuleCache({ indexedDB: hanging, maxBytes: 1234 }).maxBytes, 1234);
  for (const maxBytes of [undefined, 0, -1, Number.NaN]) {
    assert.equal(
      indexedDbModuleCache({ indexedDB: hanging, maxBytes }).maxBytes,
      256 * 1024 * 1024,
      String(maxBytes),
    );
  }
});

test("a cache tells what its modules take, and lets go of them all", async () => {
  const cache = indexedDbModuleCache({ indexedDB: asFactory(fakeIndexedDb()) });
  assert.equal(await cache.size(), 0);
  await cache.put("a", { module: "12345", log: "67", lengths: [5, 2] });
  await cache.put("b", entry);
  assert.equal(await cache.size(), 16);
  await cache.clear();
  assert.equal(await cache.size(), 0);
  assert.equal(await cache.get("a"), undefined);
});

test("a database whose opening hangs is a miss after readWait, and a put gives up at openTimeout", async () => {
  const cache = indexedDbModuleCache({ indexedDB: hanging, readWait: 50, openTimeout: 300 });
  const first = await timed(cache.get("a"));
  assert.equal(first.error, undefined);
  assert.equal(first.value, undefined);
  assert.ok(first.ms < 250, `the first get took ${first.ms} ms`);
  // readWait counts from the opening's start: a later get waits no more.
  const second = await timed(cache.get("b"));
  assert.equal(second.value, undefined);
  assert.ok(second.ms < 20, `a later get took ${second.ms} ms`);

  const put = await timed(cache.put("a", entry));
  assert.ok(put.error instanceof Error, "the put did not fail");
  assert.ok(put.ms < 1000, `the put took ${put.ms} ms`);
  cache.close();
});

test("a get that an open database never answers is a miss after answerWait", async () => {
  // As behind another tab's write that never ends.
  const silent = {
    open: () => {
      const store = { get: () => ({}) };
      const db = { transaction: () => ({ objectStore: () => store }), close() {} };
      const request: { result: unknown; onsuccess?: () => void } = { result: db };
      setTimeout(() => request.onsuccess?.(), 5);
      return request;
    },
  } as unknown as Factory;
  const cache = indexedDbModuleCache({ indexedDB: silent, answerWait: 100 });
  const got = await timed(cache.get("a"));
  assert.equal(got.error, undefined);
  assert.equal(got.value, undefined);
  assert.ok(got.ms >= 95 && got.ms < 1000, `the get took ${got.ms} ms`);
  cache.close();
});

test("a database being made anew is a miss at once, before it opens", async () => {
  // Made, its upgrade run, and then slow to open: a first visit's has nothing to read.
  const making = {
    open: () => {
      const store = { createIndex() {} };
      const db = { objectStoreNames: [], createObjectStore: () => store };
      const request: { result: unknown; onupgradeneeded?: () => void } = { result: db };
      setTimeout(() => request.onupgradeneeded?.(), 5);
      return request;
    },
  } as unknown as Factory;
  const cache = indexedDbModuleCache({ indexedDB: making, readWait: 5000, openTimeout: 200 });
  const got = await timed(cache.get("a"));
  assert.equal(got.error, undefined);
  assert.equal(got.value, undefined);
  assert.ok(got.ms < 100, `the get took ${got.ms} ms`);
  // Its put waits for the opening, which fails here.
  assert.ok((await timed(cache.put("a", entry))).error instanceof Error);
  cache.close();
});

test("an IndexedDB that throws, or none, is a miss at once", async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  assert.equal(had, undefined, "node has an IndexedDB of its own now");
  for (const [name, factory] of [
    ["refusing", refusing],
    ["missing", undefined],
  ] as const) {
    const cache = indexedDbModuleCache({ indexedDB: factory });
    for (const key of ["a", "b"]) {
      const got = await timed(cache.get(key));
      assert.ok(got.error !== undefined || got.value === undefined, `${name}: a hit`);
      assert.ok(got.ms < 50, `${name}: a get took ${got.ms} ms`);
    }

    const put = await timed(cache.put("a", entry));
    assert.ok(put.error !== undefined, `${name}: the put did not fail`);
    assert.ok(put.ms < 50, `${name}: the put took ${put.ms} ms`);
    cache.close();
  }
});

/** A compiler stamped with an identity, so that the player asks its cache, which counts its compiles. */
async function counted(): Promise<{ codegen: Codegen; compiled: () => number }> {
  const made = await createCodegen(wasm);
  const codegen: Codegen = Object.create(made, { identity: { value: "test-identity" } });
  let count = 0;
  for (const name of ["compileModule", "compileModuleLogged"] as const) {
    const compile = made[name].bind(made) as (hashes: string[], index: number) => never;
    codegen[name] = (hashes: string[], index: number) => {
      count++;
      return compile(hashes, index);
    };
  }

  return { codegen, compiled: () => count };
}

/** How long the libraries took to load with `cache`, and how many modules compiled. */
async function loadLibraries(cache: ModuleCache | null) {
  const { codegen, compiled } = await counted();
  const s = new Scripting(codegen, { print: () => {}, moduleCache: cache });
  const start = performance.now();
  await s.loadLibraries([builtinLibrary, playerglobalLibrary]);
  return { ms: performance.now() - start, compiled: compiled() };
}

test("a player whose cache cannot open loads in normal time, compiling", async () => {
  // Warm, so that neither run below pays for the first.
  await loadLibraries(null);
  const plain = await loadLibraries(null);
  assert.equal(plain.compiled, 2);
  for (const [name, factory] of [
    ["hanging", hanging],
    ["refusing", refusing],
    ["missing", undefined],
  ] as const) {
    // The default openTimeout, 2 s, which the gets once waited for.
    const cache = indexedDbModuleCache({ indexedDB: factory });
    const loaded = await loadLibraries(cache);
    assert.equal(loaded.compiled, plain.compiled, name);
    assert.ok(
      loaded.ms < plain.ms + 500,
      `${name}: ${Math.round(loaded.ms)} ms against ${Math.round(plain.ms)} without a cache`,
    );
    cache.close();
  }
});
