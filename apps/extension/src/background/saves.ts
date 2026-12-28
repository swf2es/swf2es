// Saves (Flash's local SharedObjects) in the extension's own IndexedDB, where no page's process
// reaches: by the origin of the movie, as a browser keeps a site's own, and some movies' in a box
// of their own there (player/saves.ts).
import type { Movie, Place, Saved } from "../shared/messages.ts";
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

/**
 * Each row's key: [origin, key] for a site's save; [origin, [path]] for where the saves of the
 * site's movie at that path are, a Place; [origin, [path], key] for one in the movie's box. An
 * array comes after any string, so a site's own saves are together, without its movies' boxes.
 */
type At = (string | string[])[];

/** What a row takes of its site's room. */
function takes(at: At, value: Uint8Array | Place | undefined): number {
  if (value === undefined) {
    return 0;
  }

  return typeof value === "string" ? at[1][0].length : sizeOf(at.at(-1) as string, value);
}

/** Puts a row, or removes it where `value` is null. Tells how much more that takes. */
async function put(saves: IDBObjectStore, at: At, value: Uint8Array | Place | null) {
  const old = await done<Uint8Array | Place | undefined>(saves.get(at));
  if (value === null) {
    saves.delete(at);
  } else {
    saves.put(value, at);
  }

  return takes(at, value ?? undefined) - takes(at, old);
}

/** Notes where a movie's saves are, unless that is settled. */
async function settle(saves: IDBObjectStore, { origin, path }: Movie, place: Place) {
  const at = [origin, [path]];
  return (await done(saves.get(at))) === undefined ? put(saves, at, place) : 0;
}

/**
 * Changes a site's saves by `make`, which tells how much more room it took. Where there is none,
 * all is left as it was.
 */
async function change(
  origin: string,
  make: (saves: IDBObjectStore) => Promise<number>,
): Promise<void> {
  const transaction = (await open()).transaction([SAVES, SIZES], "readwrite");
  const written = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("no room left"));
  });
  const sizes = transaction.objectStore(SIZES);
  const [used = 0, all] = await Promise.all([
    done<number | undefined>(sizes.get(origin)),
    done<number[]>(sizes.getAll()),
  ]);
  const more = await make(transaction.objectStore(SAVES));
  const total = all.reduce((sum, size) => sum + size, 0);
  if (more > 0 && (used + more > SITE_QUOTA || total + more > QUOTA)) {
    transaction.abort();
  } else {
    sizes.put(used + more, origin);
  }

  return written;
}

/** The saves that a movie is to have: those in its box, if it has one, else its site's. */
export async function readSaves({ origin, path }: Movie): Promise<Saved> {
  const transaction = (await open()).transaction([SAVES, SIZES]);
  const store = transaction.objectStore(SAVES);
  const [place = null, used = 0] = await Promise.all([
    done<Place | undefined>(store.get([origin, [path]])),
    done<number | undefined>(transaction.objectStore(SIZES).get(origin)),
  ]);
  const at: At = place === "box" ? [origin, [path]] : [origin];
  const its = IDBKeyRange.bound(at, [...at, []], true);
  const [keys, all] = await Promise.all([
    done(store.getAllKeys(its)) as Promise<At[]>,
    done<Uint8Array[]>(store.getAll(its)),
  ]);
  // With the row that is still to say where they are.
  let others = place === null ? used + path.length : used;
  const saves = keys.map((at, i): [string, string] => {
    others -= takes(at, all[i]);
    return [at.at(-1) as string, all[i].toBase64()];
  });
  return { saves, place, others };
}

/** Keeps a save, or removes it where `bytes` is null. Where there is no room, what is there stays. */
export const writeSave = (movie: Movie, isBox: boolean, key: string, bytes: Uint8Array | null) =>
  change(movie.origin, async (saves) => {
    const at = isBox ? [movie.origin, [movie.path], key] : [movie.origin, key];
    const settled = await settle(saves, movie, isBox ? "box" : "site");
    return settled + (await put(saves, at, bytes));
  });

/** Notes that a movie has saves of its site's: it is to have those from now on, and no box. */
export const keepWithSite = (movie: Movie) =>
  change(movie.origin, (saves) => settle(saves, movie, "site"));

/** Gives a movie a box, with the saves of its site's that it made itself, and reads that. */
export async function makeBox(movie: Movie, keys: string[]): Promise<Saved> {
  const { origin, path } = movie;
  await change(origin, async (saves) => {
    let more = await put(saves, [origin, [path]], "box");
    for (const key of keys) {
      const bytes = await done<Uint8Array | undefined>(saves.get([origin, key]));
      if (bytes) {
        more += await put(saves, [origin, [path], key], bytes);
        more += await put(saves, [origin, key], null);
      }
    }

    return more;
  });
  return readSaves(movie);
}
