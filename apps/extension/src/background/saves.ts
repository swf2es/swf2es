// Saves (Flash's local SharedObjects) in the extension's own IndexedDB, where no page's process
// reaches: by the origin of the movie, as a browser keeps a site's own.
import { SITE_QUOTA, sizeOf } from "../shared/quota.ts";

/** Of all sites: far more than anyone plays, and what a disk can spare for sites that fill it. */
const QUOTA = 512 * 1024 * 1024;

const SAVES = "saves";
/** How much each origin has saved. */
const SIZES = "sizes";

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

let opened: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("saves", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(SAVES);
      request.result.createObjectStore(SIZES);
    };
    done(request).then(resolve, (error) => {
      opened = null;
      reject(error);
    });
  });
  return opened;
}

export async function readSaves(origin: string): Promise<[key: string, bytes: Uint8Array][]> {
  const store = (await open()).transaction(SAVES).objectStore(SAVES);
  const its = IDBKeyRange.bound([origin], [origin, []]);
  const [keys, all] = await Promise.all([done(store.getAllKeys(its)), done(store.getAll(its))]);
  return keys.map((key, i) => [(key as string[])[1], all[i]]);
}

/** Keeps a save, or removes it where `bytes` is null. Where there is no room, what is there stays. */
export async function writeSave(
  origin: string,
  key: string,
  bytes: Uint8Array | null,
): Promise<void> {
  const transaction = (await open()).transaction([SAVES, SIZES], "readwrite");
  const written = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("no room left"));
  });
  const saves = transaction.objectStore(SAVES);
  const sizes = transaction.objectStore(SIZES);
  const at = [origin, key];
  const [old, used = 0, all] = await Promise.all([
    done<Uint8Array | undefined>(saves.get(at)),
    done<number | undefined>(sizes.get(origin)),
    done<number[]>(sizes.getAll()),
  ]);
  const more = (bytes ? sizeOf(key, bytes) : 0) - (old ? sizeOf(key, old) : 0);
  const total = all.reduce((sum, size) => sum + size, 0);
  if (more > 0 && (used + more > SITE_QUOTA || total + more > QUOTA)) {
    transaction.abort();
    return written;
  }

  if (bytes) {
    saves.put(bytes, at);
  } else {
    saves.delete(at);
  }

  sizes.put(used + more, origin);
  return written;
}
