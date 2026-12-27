// The extension's own IndexedDB, where no page's process reaches: one database for each thing kept,
// opened as it is first asked for. An incognito window's are in memory, and gone with it.

export const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** Settles once all that `transaction` wrote is kept, or none of it is. */
export const written = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("no room left"));
  });

/** The database `name`, which has `stores`. */
export function database(name: string, stores: string[]): () => Promise<IDBDatabase> {
  let opened: Promise<IDBDatabase> | null = null;
  return () => {
    if (!opened) {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        for (const store of stores) {
          request.result.createObjectStore(store);
        }
      };
      opened = done(request);
      // Asked for again, it is tried again.
      opened.catch(() => {
        opened = null;
      });
    }

    return opened;
  };
}
