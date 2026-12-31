// IndexedDB asked in promises: a database opened, a request's result and a
// transaction's end.

/**
 * Database `name` of `factory`, the browser's own where none is given, at
 * `version`, which `upgrade` brings a new or an older one to; rejected if it
 * does not open within `timeout` ms, as when another tab blocks an upgrade,
 * or if the page may have none: no IndexedDB, or one that throws, as where
 * site data is blocked.
 */
export function openDatabase(
  factory: IDBFactory | undefined,
  name: string,
  version: number,
  upgrade: (db: IDBDatabase) => void,
  timeout = 2000,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let opening: IDBOpenDBRequest;
    try {
      opening = (factory ?? globalThis.indexedDB).open(name, version);
    } catch (error) {
      reject(error);
      return;
    }

    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error(`IndexedDB ${name} did not open`));
    }, timeout);
    opening.onupgradeneeded = () => upgrade(opening.result);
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

/** What `request` gives, once it has. */
export function requested<T>(request: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error);
  });
}

/** Resolves once `tx` has committed; rejects if it aborts, a quota exceeded say. */
export function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}
