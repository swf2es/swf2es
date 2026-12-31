// An AIR application as an element plays it: the element its window, and
// what it writes kept in IndexedDB for the next time; and the application a
// SWF alone is played as where it names what only AIR has.
import type { AirApplication, FileSystemHost } from "@swf2es/player";
import { AIR_DIRECTORIES, type AirApp, airAppForSwf, elementWindow } from "./air.js";
import { type AirFiles, airFiles } from "./air-files.js";
import { type AirItems, airItems } from "./air-items.js";
import type { Movie } from "./source.js";

/** What a session that plays an application holds for it. */
export interface AirSession {
  app: AirApp;
  /** Whether AIR mode came from auto-promoting a standalone SWF rather than loadAir(). */
  auto: boolean;
  application: AirApplication;
  fileSystem: FileSystemHost;
  /** What it writes, and its EncryptedLocalStore, each read back from IndexedDB once `ready`. */
  files: AirFiles;
  items: AirItems;
  /** Lets go of both once the session is done with them. */
  release(): void;
}

/**
 * `app` played in `element`, with `args` its launch's arguments, its files
 * kept in IndexedDB where `keepFiles` and its EncryptedLocalStore items
 * where `keepItems`; `exit` hears its NativeApplication's exit.
 */
export function airSession(
  element: HTMLElement,
  app: AirApp,
  args: readonly string[],
  options: { keepFiles: boolean; keepItems: boolean; auto: boolean },
  exit: (code: number) => void,
): AirSession {
  const files = airFiles(app.storageId, AIR_DIRECTORIES, options.keepFiles);
  const items = airItems(app.storageId, options.keepItems);
  return {
    app,
    auto: options.auto,
    application: app.application(elementWindow(element, app.descriptor.title), args, exit),
    fileSystem: app.fileSystem(files.files),
    files: files.files,
    items: items.items,
    release: () => {
      files.release();
      items.release();
    },
  };
}

/**
 * The application of `movie`, a SWF alone, by the URL it came from or its
 * `explicitBase`; `kept`, what it writes, where it came from a server.
 */
export function airAppOf(
  movie: Movie,
  explicitBase: string | null,
): { app: AirApp; kept: boolean } {
  const kept = isHttpUrl(movie.fetched);
  // "" where there is no http or https URL, for airAppForSwf's defaults.
  const from = [movie.fetched, explicitBase].find(isHttpUrl) ?? "";
  return { app: airAppForSwf(movie.bytes, from), kept };
}

/** Whether `value` parses as an http: or https: URL. */
function isHttpUrl(value: string | null): value is string {
  if (value === null) {
    return false;
  }

  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
