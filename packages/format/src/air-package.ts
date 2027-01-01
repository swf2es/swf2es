// An AIR application's files, as its package (`.air`) or a ZIP of its
// folder has them, or the folder itself: which of them is the descriptor,
// and each by its path under the application's directory, none above it. A
// page holds them in memory (@swf2es/web's AirApp), the desktop app unpacks
// them (apps/desktop's AirPackages).

// The platform's, as abc-surface.ts declares it.
declare class TextDecoder {
  decode(bytes: Uint8Array): string;
}

/** A file of an application's: its size in bytes, when it was last changed (ms since 1970), and its bytes. */
export interface AirFile {
  size: number;
  modified: number;
  /** Its bytes, read or inflated on each call. */
  bytes(): Uint8Array;
}

/** An application's files, by their path under its directory, "/"-separated. */
export interface AirPackage {
  /** The descriptor as written, and its own path among `files`. */
  xml: string;
  descriptor: string;
  files: Map<string, AirFile>;
}

/** Where an AIR package keeps its descriptor; its root is the application's directory. */
const PACKAGE_DESCRIPTOR = "META-INF/AIR/application.xml";

/**
 * The application whose files are `entries`, a ZIP's (readZip) or a
 * folder's: its descriptor is an AIR package's, or else the shallowest
 * `*-app.xml` or `application.xml`, whose folder is the application's
 * directory. A name that climbs above where it starts is no file of its,
 * and is left out. An Error where there is no descriptor.
 */
export function readAirPackage(entries: Iterable<AirFile & { name: string }>): AirPackage {
  const all = new Map<string, AirFile>();
  for (const entry of entries) {
    const path = airPath(entry.name);
    if (path && !entry.name.endsWith("/")) {
      all.set(path, entry);
    }
  }

  const path = all.has(PACKAGE_DESCRIPTOR) ? PACKAGE_DESCRIPTOR : descriptorIn(all.keys());
  const descriptor = path === null ? undefined : all.get(path);
  if (path === null || !descriptor) {
    throw new Error("no AIR application descriptor (META-INF/AIR/application.xml or *-app.xml)");
  }

  const root = path === PACKAGE_DESCRIPTOR ? "" : path.slice(0, path.lastIndexOf("/") + 1);
  const files = new Map<string, AirFile>();
  for (const [name, file] of all) {
    if (name.startsWith(root)) {
      files.set(name.slice(root.length), file);
    }
  }

  return {
    xml: new TextDecoder().decode(descriptor.bytes()),
    descriptor: path.slice(root.length),
    files,
  };
}

/**
 * `path`'s segments, "/"-joined, without its leading separator, "." and
 * empty segments, each ".." taking the one before it; null where one
 * climbs above the start.
 */
export function airPath(path: string): string | null {
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }

    if (segment === "..") {
      if (segments.length === 0) {
        return null;
      }

      segments.pop();
      continue;
    }

    segments.push(segment);
  }

  return segments.join("/");
}

/** The shallowest `*-app.xml` or `application.xml` among `paths`, outside META-INF; null for none. */
function descriptorIn(paths: Iterable<string>): string | null {
  let best: string | null = null;
  for (const path of paths) {
    const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    if (
      (name.endsWith("-app.xml") || name === "application.xml") &&
      !path.startsWith("META-INF/") &&
      (best === null || depth(path) < depth(best))
    ) {
      best = path;
    }
  }

  return best;
}

function depth(path: string): number {
  return path.split("/").length;
}
