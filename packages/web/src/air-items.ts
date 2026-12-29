// An AIR application's EncryptedLocalStore in a page: its items held in
// memory and kept in the browser's IndexedDB by the application's id, read
// back before it plays again, as an installed application finds its items.
// A page has no keychain to encrypt them by: the browser keeps them as it
// keeps the origin's other data, apart from other sites'. The elements that
// play one application share its items (air-records.ts).
import type { EncryptedStoreHost } from "@swf2es/player";
import { AirRecords, type RecordStore, SharedByApplication } from "./air-records.js";

const STORE: RecordStore = {
  database: "swf2es-air-items",
  store: "items",
  key: "name",
  called: "EncryptedLocalStore",
};

/** An item as IndexedDB keeps it, with its application's id. */
interface Stored {
  name: string;
  bytes: Uint8Array;
}

/** The items of one application; `ready` once what IndexedDB kept is read. */
export class AirItems implements EncryptedStoreHost {
  readonly #items = new Map<string, Uint8Array>();
  readonly #records: AirRecords<Stored>;
  readonly ready: Promise<void>;

  /**
   * The items of the application `id`, kept in `indexedDB` where given, in
   * memory alone otherwise, read from it once `after` settles.
   */
  constructor(id: string, indexedDB: IDBFactory | null, after: Promise<void> = Promise.resolve()) {
    this.#records = new AirRecords(STORE, id, indexedDB, after, (name) => {
      const bytes = this.#items.get(name);
      return bytes && { name, bytes };
    });
    this.ready = this.#records.read().then((kept) => {
      for (const { name, bytes } of kept) {
        this.#items.set(name, bytes);
      }
    });
  }

  getItem(name: string): Uint8Array | null {
    return this.#items.get(name) ?? null;
  }

  setItem(name: string, bytes: Uint8Array): void {
    this.#items.set(name, bytes.slice());
    this.#records.changed(name);
  }

  removeItem(name: string): void {
    if (this.#items.delete(name)) {
      this.#records.changed(name);
    }
  }

  reset(): void {
    for (const name of this.#items.keys()) {
      this.#records.changed(name);
    }

    this.#items.clear();
  }

  /** Lets go of the database once what was changed is saved: resolves then. */
  close(): Promise<void> {
    return this.#records.close();
  }
}

const shared = new SharedByApplication<AirItems>();

/**
 * The items of the application `id` for an element to play it with: kept in
 * IndexedDB and shared with other elements playing it where `keep`, or in
 * memory alone, unshared, where not; `release` when the element is done with
 * them. One that plays it next waits for the last to save.
 */
export function airItems(id: string, keep = true): { items: AirItems; release(): void } {
  if (!keep) {
    return { items: new AirItems(id, null), release() {} };
  }

  const { value: items, release } = shared.take(
    id,
    (after) => new AirItems(id, globalThis.indexedDB ?? null, after),
  );
  return { items, release };
}
