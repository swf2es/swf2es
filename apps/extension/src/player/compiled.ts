// The code that the compiler made of a movie's scripts, kept for its next visit. It is in the
// extension's own IndexedDB, which this frame opens itself: a module of 5 MB is read in 8 ms so, and
// in 80 by the worker, whose messages carry JSON.
//
// It is code that is run, and a SWF that found a way out of the player could have anything kept. So
// it is found by the page's origin and by where the movie, and each SWF that is in its player with
// it, came from, as this frame knows them: whatever is kept is only ever given to the same again.
import type { CachedModule, ModuleCache } from "@swf2es/player";
import { openCompiled } from "../shared/compiled.ts";
import { NOBODY } from "../shared/served.ts";
import type { Loader } from "./loader.ts";

const isModule = ({ module, log, lengths }: CachedModule) =>
  typeof module === "string" && typeof log === "string" && Array.isArray(lengths);

/** The code that a loader's SWFs, all that are there as it is asked for, have in a page of `page`. */
export function compiledFor(page: string, loader: Loader): ModuleCache {
  const code = openCompiled();
  /** Null where nothing is kept: for nobody's SWF, and in nobody's page. */
  const keyOf = ([movie, ...others]: string[], key: unknown) => {
    const from = [page, movie, ...others.sort()];
    return from.includes(NOBODY) || !/^[0-9a-f]{64}$/.test(String(key))
      ? null
      : JSON.stringify([...from, key]);
  };
  const read = async (at: string | null) => (at === null ? undefined : code.get(at));

  return {
    async get(key) {
      if (loader.movie) {
        return read(keyOf(loader.askers, key));
      }

      // The player asks for its libraries' as it starts, and had better compile them as the movie
      // loads than wait for it. So it waits only where the site that its address names has some;
      // whose the movie is, is known once it is here, as another site may have answered.
      const expected = keyOf([new URL(loader.src).origin], key);
      const module = await read(expected);
      if (!module) {
        return undefined;
      }

      await loader.came;
      const at = keyOf(loader.askers, key);
      return at === expected ? module : read(at);
    },
    async put(key, module) {
      const at = keyOf(loader.askers, key);
      if (at !== null && isModule(module)) {
        await code.put(at, module);
      }
    },
    async delete(key) {
      const at = keyOf(loader.askers, key);
      if (at !== null) {
        await code.delete(at);
      }
    },
  };
}
