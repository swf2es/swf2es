// What an AIR application in a page keeps in the browser's IndexedDB: its
// files (air-files.ts) and its EncryptedLocalStore's items (air-items.ts),
// each a database of its own of one store, whose records are an
// application's by its id. Whoever has the records holds them in memory:
// they are read back once, as the application starts, and written as they
// change, the changes of a turn together. The elements that play one
// application at once share them.
import { committed, openDatabase, requested } from "@swf2es/player-hosts/indexeddb";
import { log } from "./logging.js";

const VERSION = 1;
const BY_ID = "id";

/** A database of applications' records. */
export interface RecordStore {
  /** The database's name. */
  database: string;
  /** Its one store's. */
  store: string;
  /** The field of a record that tells it from the application's others. */
  key: string;
  /** What the log calls the records. */
  called: string;
}

/** One application's records in a RecordStore, each a `T`, its key in it. */
export class AirRecords<T extends object> {
  readonly #in: RecordStore;
  readonly #id: string;
  /** The record of a key as it is now, undefined for one that is gone. */
  readonly #record: (key: string) => T | undefined;
  /** The keys changed since IndexedDB last had them. */
  readonly #dirty = new Set<string>();
  readonly #database: Promise<IDBDatabase | null>;
  /** The last save, which the next one follows. */
  #saving: Promise<void> = Promise.resolve();
  #scheduled = false;

  /**
   * The records of the application `id`, in `indexedDB` where given, and
   * nowhere otherwise, its database opened once `after` settles; `record`
   * gives a key's as it is to be written.
   */
  constructor(
    where: RecordStore,
    id: string,
    indexedDB: IDBFactory | null,
    after: Promise<void>,
    record: (key: string) => T | undefined,
  ) {
    this.#in = where;
    this.#id = id;
    this.#record = record;
    // One that does not open, as where another tab holds an older version open, is done without.
    this.#database = indexedDB
      ? after.then(() => open(indexedDB, where)).catch(() => null)
      : Promise.resolve(null);
  }

  /** What IndexedDB kept; nothing where it cannot be read. */
  async read(): Promise<T[]> {
    const db = await this.#database;
    if (!db) {
      return [];
    }

    try {
      const index = db.transaction(this.#in.store).objectStore(this.#in.store).index(BY_ID);
      return await requested<T[]>(index.getAll(this.#id));
    } catch {
      return [];
    }
  }

  /** Marks the record of `key` for IndexedDB, which gets the changes of a turn together. */
  changed(key: string): void {
    this.#dirty.add(key);
    if (this.#scheduled) {
      return;
    }

    this.#scheduled = true;
    setTimeout(() => {
      this.#scheduled = false;
      const keys = [...this.#dirty];
      this.#dirty.clear();
      this.#saving = this.#saving.then(() => this.#save(keys));
    }, 0);
  }

  /** Lets go of the database once what was changed is saved: resolves then. */
  close(): Promise<void> {
    // After the turn's changes join the saves.
    return new Promise<void>((resolve) => setTimeout(resolve, 0))
      .then(() => this.#saving)
      .then(() => this.#database)
      .then((db) => db?.close());
  }

  async #save(keys: string[]): Promise<void> {
    const db = await this.#database;
    if (!db) {
      return;
    }

    try {
      const tx = db.transaction(this.#in.store, "readwrite");
      const store = tx.objectStore(this.#in.store);
      for (const key of keys) {
        const record = this.#record(key);
        if (record) {
          store.put({ [BY_ID]: this.#id, ...record });
        } else {
          store.delete([this.#id, key]);
        }
      }

      await committed(tx);
    } catch (e) {
      // A quota, say: the records are still in memory while the page plays.
      log("warn", `swf2es: the AIR application's ${this.#in.called} could not be kept: ${e}`);
    }
  }
}

function open(factory: IDBFactory, { database, store, key }: RecordStore): Promise<IDBDatabase> {
  return openDatabase(factory, database, VERSION, (db) => {
    db.createObjectStore(store, { keyPath: [BY_ID, key] }).createIndex(BY_ID, BY_ID);
  });
}

/** What elements share of the applications they play, by application id: a `T` for each. */
export class SharedByApplication<T extends { close(): Promise<void> }> {
  /** Those in use, with how many elements use each. */
  readonly #used = new Map<string, { value: T; users: number }>();
  /** The last let go of, until what it changed is saved. */
  readonly #closing = new Map<string, Promise<void>>();

  /**
   * The one of the application `id` for an element to use: the one in use,
   * or one `make` makes, to wait for the last to save. `release` when the
   * element is done with it.
   */
  take(id: string, make: (after?: Promise<void>) => T): { value: T; release(): void } {
    let entry = this.#used.get(id);
    if (!entry) {
      entry = { value: make(this.#closing.get(id)), users: 0 };
      this.#used.set(id, entry);
    }

    entry.users++;
    const held = entry;
    let released = false;
    return {
      value: held.value,
      release: () => {
        if (released) {
          return;
        }

        released = true;
        held.users--;
        if (held.users === 0 && this.#used.get(id) === held) {
          this.#used.delete(id);
          const closed = held.value.close();
          this.#closing.set(id, closed);
          void closed.then(() => {
            if (this.#closing.get(id) === closed) {
              this.#closing.delete(id);
            }
          });
        }
      },
    };
  }
}
