// A ModuleCache in the browser's IndexedDB: the modules the compiler wrote
// for a page's SWFs, kept for its next load. A large application's module
// took 250 ms to compile and 10 ms to read back (see docs/architecture/modules.md,
// Caching modules). Anything that fails, a database that will not open, a
// quota, a store that is gone, makes a miss, and the player compiles.
import type { CachedModule, ModuleCache } from "@swf2es/player";

export interface IndexedDbModuleCacheOptions {
  /** The database's name. */
  name?: string;
  /**
   * About how many bytes the modules may take, as UTF-16; the least
   * recently used go first. One that is not a positive number is the default.
   */
  maxBytes?: number;
  /** The IndexedDB to use: the global one by default. */
  indexedDB?: IDBFactory;
  /** How long to wait for the database to open, in ms, before doing without it. */
  openTimeout?: number;
  /**
   * How long, in ms from the start of the database's opening, a get waits
   * for it: a get later than that while it is still opening is a miss, so
   * that a database whose opening hangs costs a load no more. One made
   * anew, as on a page's first visit, holds nothing: a get waits for none.
   * A put waits up to openTimeout.
   */
  readWait?: number;
  /** How long, in ms, to do without a database that did not open before trying again. */
  retryAfter?: number;
}

/** A ModuleCache that a host can close, letting go of its database. */
export interface IndexedDbModuleCache extends ModuleCache {
  /** About how many bytes the modules may take: maxBytes, or its default. */
  readonly maxBytes: number;
  /** About how many bytes the modules in it take, counted as maxBytes is. */
  size(): Promise<number>;
  /** Let go of every module. */
  clear(): Promise<void>;
  /** Close the database; a later get or put opens it again. */
  close(): void;
}

/** The modules' size where maxBytes gives none. */
const MAX_BYTES = 256 * 1024 * 1024;
/**
 * How long, in ms, after its last get or put the cache writes, where the
 * page cannot say it is idle (Safari has no requestIdleCallback): a load's
 * reads come closer together than that.
 */
const QUIET = 1000;

/** The database's version: 2 kept each module with its compile's log, 3 with their lengths too. */
const VERSION = 3;
const MODULES = "modules";
/** Each module's size and last use, apart from it, so that evicting reads no module. */
const ENTRIES = "entries";
const USED = "used";

interface Entry {
  key: string;
  bytes: number;
  used: number;
}

/**
 * A ModuleCache kept in IndexedDB, which starts opening as it is made, so
 * that a host that makes it as a load starts has it open by the load's
 * first get, and tries again on a later use if that failed. A get marks its
 * module used; a put evicts the least recently used until the modules fit
 * in `maxBytes`, and stores nothing larger than that, once the page is
 * idle, or QUIET ms after the last get or put where it cannot tell: a
 * large module's write that a load's next get waited behind took that get
 * from 4 to 45 ms.
 */
export function indexedDbModuleCache(
  options: IndexedDbModuleCacheOptions = {},
): IndexedDbModuleCache {
  const {
    name = "swf2es-modules",
    openTimeout = 2000,
    readWait = 50,
    retryAfter = 30_000,
  } = options;
  // NaN, 0 or less would evict every other module at each put.
  const maxBytes =
    options.maxBytes !== undefined && options.maxBytes > 0 ? options.maxBytes : MAX_BYTES;
  // When the last get or put came, for idle where the page cannot tell.
  let used = 0;
  let opened: Promise<IDBDatabase> | null = null;
  // The database once `opened` has it, for the gets after readWait.
  let ready: IDBDatabase | null = null;
  // The database, or null if it is still opening readWait ms on, or is
  // new, as on a page's first visit, and so holds nothing to wait for.
  let readable: Promise<IDBDatabase | null> = Promise.resolve(null);
  // When a database that did not open may be tried again.
  let retryAt = 0;
  const database = () => {
    if (opened === null || (retryAt !== 0 && Date.now() >= retryAt)) {
      retryAt = 0;
      ready = null;
      let made = () => {};
      const empty = new Promise<null>((resolve) => {
        made = () => resolve(null);
      });
      const attempt = open(options.indexedDB, name, openTimeout, made);
      opened = attempt;
      readable = Promise.race([
        attempt,
        empty,
        new Promise<null>((resolve) => setTimeout(resolve, readWait, null)),
      ]);
      // A get or a put hears of a failure; nothing else need.
      readable.catch(() => {});
      attempt.then(
        (db) => {
          if (opened === attempt) {
            ready = db;
          }

          // Let go, and opened again next time, unless this was let go of
          // already for another.
          const gone = () => {
            if (opened === attempt) {
              opened = null;
              ready = null;
            }
          };
          // Another tab opening a later version.
          db.onversionchange = () => {
            db.close();
            gone();
          };
          // Closed by the browser, as Safari may close a page's in the
          // background, or as the site's data is cleared: else every get
          // and put would fail on it for as long as the page lives.
          db.onclose = gone;
        },
        () => {
          if (opened === attempt) {
            retryAt = Date.now() + retryAfter;
          }
        },
      );
    }

    return opened;
  };
  database().catch(() => {});

  return {
    maxBytes,
    async get(key) {
      used = Date.now();
      database();
      const db = ready ?? (await readable);
      if (db === null) {
        return undefined;
      }

      const stored = await request<unknown>(db.transaction(MODULES).objectStore(MODULES).get(key));
      const module = stored as CachedModule | undefined;
      if (
        typeof module?.module !== "string" ||
        typeof module.log !== "string" ||
        !Array.isArray(module.lengths)
      ) {
        return undefined;
      }

      // Marked used apart, in a store no get reads, and not waited for: a
      // mark that fails leaves the module as read and its last use as it was.
      try {
        const entries = db.transaction(ENTRIES, "readwrite").objectStore(ENTRIES);
        request<Entry | undefined>(entries.get(key)).then(
          (entry) => {
            if (entry) {
              entries.put({ ...entry, used: Date.now() });
            }
          },
          () => {},
        );
      } catch {
        // No transaction: its last use stays as it was.
      }

      return {
        module: module.module,
        log: module.log,
        lengths: [...module.lengths] as [number, number],
      };
    },
    async put(key, module) {
      const bytes = (module.module.length + module.log.length) * 2;
      if (bytes > maxBytes) {
        return;
      }

      used = Date.now();
      const db = await database();
      await idle(() => used);
      const tx = db.transaction([MODULES, ENTRIES], "readwrite");
      const modules = tx.objectStore(MODULES);
      const entries = tx.objectStore(ENTRIES);
      modules.put({ module: module.module, log: module.log, lengths: module.lengths }, key);
      entries.put({ key, bytes, used: Date.now() } as Entry);
      // Oldest first, the one just put among them.
      const all = await request<Entry[]>(entries.index(USED).getAll());
      let total = 0;
      for (const entry of all) {
        total += entry.bytes;
      }

      for (const entry of all) {
        if (total <= maxBytes) {
          break;
        }

        if (entry.key !== key) {
          modules.delete(entry.key);
          entries.delete(entry.key);
          total -= entry.bytes;
        }
      }

      await done(tx);
    },
    async delete(key) {
      const tx = (await database()).transaction([MODULES, ENTRIES], "readwrite");
      tx.objectStore(MODULES).delete(key);
      tx.objectStore(ENTRIES).delete(key);
      await done(tx);
    },
    async size() {
      const entries = (await database()).transaction(ENTRIES).objectStore(ENTRIES);
      const all = await request<Entry[]>(entries.getAll());
      return all.reduce((total, { bytes }) => total + bytes, 0);
    },
    async clear() {
      const tx = (await database()).transaction([MODULES, ENTRIES], "readwrite");
      tx.objectStore(MODULES).clear();
      tx.objectStore(ENTRIES).clear();
      await done(tx);
    },
    close() {
      const was = opened;
      opened = null;
      ready = null;
      was?.then((db) => db.close()).catch(() => {});
    },
  };
}

/**
 * Resolves when the page is next idle, or within a second; where it has no
 * requestIdleCallback, once QUIET ms have passed since `used()`, the last
 * get or put.
 */
function idle(used: () => number): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => resolve(), { timeout: 1000 });
      return;
    }

    const wait = () => {
      const left = used() + QUIET - Date.now();
      if (left <= 0) {
        resolve();
      } else {
        setTimeout(wait, left);
      }
    };
    wait();
  });
}

/**
 * The database, made if new, which `made` is told of before it opens;
 * rejected if it does not open within `timeout` ms, as when another tab
 * blocks an upgrade, or if the page may have none: no IndexedDB, or one
 * that throws, as where site data is blocked.
 */
function open(
  given: IDBFactory | undefined,
  name: string,
  timeout: number,
  made: () => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let opening: IDBOpenDBRequest;
    try {
      opening = (given ?? globalThis.indexedDB).open(name, VERSION);
    } catch (error) {
      reject(error);
      return;
    }

    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error(`IndexedDB ${name} did not open`));
    }, timeout);
    opening.onupgradeneeded = () => {
      // An older version's modules are another format's: dropped.
      const db = opening.result;
      for (const store of [...db.objectStoreNames]) {
        db.deleteObjectStore(store);
      }

      db.createObjectStore(MODULES);
      db.createObjectStore(ENTRIES, { keyPath: "key" }).createIndex(USED, USED);
      made();
    };
    opening.onsuccess = () => {
      clearTimeout(timer);
      // Given up on already, it is closed.
      if (late) {
        opening.result.close();
      } else {
        resolve(opening.result);
      }
    };
    opening.onerror = () => {
      clearTimeout(timer);
      reject(opening.error);
    };
  });
}

function request<T>(r: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result as T);
    r.onerror = () => reject(r.error);
  });
}

/** Resolves once `tx` has committed; rejects if it aborts, a quota exceeded say. */
function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}
