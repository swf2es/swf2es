// AIR applications opened packed: an AIR package (`.air`), or a ZIP of an
// application's folder. A package is unpacked into a directory of its own,
// and the application runs from there as one unpacked by hand does: what
// File, app: URLs and native paths find is on the disk, in the one place.
// The directory is there while the application plays alone: the next thing
// played, a close or a quit removes it, and a start what a crash left. What
// the application keeps is in its storage directory (air.ts), by its id.
// Apart from Electron, so that node tests it (tests/desktop/air-package.test.ts).
import { mkdirSync, rmSync } from "node:fs";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readAirDescriptor, readAirPackage, readZip } from "@swf2es/format";
import { directoryName } from "./air.ts";
import { inside } from "./sandbox.ts";

/** The most a package may unpack to, which a small one may claim to: as much as a ZIP's file may be. */
const MAX_UNPACKED = 4 * 1024 ** 3;

/** A package's directory on disk, the application's, and the descriptor in it. */
export interface UnpackedAir {
  root: string;
  descriptor: string;
}

/**
 * Whether Windows would take a file name for another than it says, a
 * drive's or a file's stream (`:`), or refuse it. Elsewhere any is a name.
 */
export function unusableName(name: string, windows = process.platform === "win32"): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Windows' names have none.
  return windows && /[<>:"|?*\x00-\x1f]|[. ]$/.test(name);
}

export class AirPackages {
  private readonly root: string;
  /** The directory of the package playing; null for none. */
  private playing: string | null = null;

  /** Packages are unpacked under `root`, which holds nothing else. */
  constructor(root: string) {
    this.root = root;
  }

  /**
   * The package at `path` unpacked, for `play` or `remove`; null where it
   * was no longer `wanted` before it was done. An Error says why it cannot be.
   */
  async unpack(path: string, wanted: () => boolean = () => true): Promise<UnpackedAir | null> {
    const { xml, descriptor, files } = readAirPackage(readZip(await readFile(path)));
    let size = 0;
    for (const [name, file] of files) {
      size += file.size;
      if (name.split("/").some((segment) => unusableName(segment))) {
        throw new Error(`${name} is no file name on this system`);
      }
    }

    if (size > MAX_UNPACKED) {
      throw new Error(`it unpacks to ${size} bytes, past ${MAX_UNPACKED}`);
    }

    const root = this.claim(directoryName(readAirDescriptor(xml).id));
    try {
      for (const [name, file] of files) {
        if (!wanted()) {
          this.remove(root);
          return null;
        }

        const target = join(root, name);
        if (!inside(root, target)) {
          throw new Error(`${name} is outside the application`);
        }

        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.bytes());
        // File.modificationDate, as an unpacked application's files have it.
        await utimes(target, new Date(), new Date(file.modified));
      }
    } catch (error) {
      this.remove(root);
      throw error;
    }

    return { root, descriptor: join(root, descriptor) };
  }

  /** The package unpacked into `root` plays, or none does where null: the last one's directory goes. */
  play(root: string | null): void {
    const last = this.playing;
    this.playing = root;
    if (last !== null && last !== root) {
      this.remove(last);
    }
  }

  /** Remove a directory `unpack` made. One the system will not remove now goes with the next start. */
  remove(root: string): void {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      process.stderr.write(`swf2es: ${root} could not be removed: ${error}\n`);
    }
  }

  /** Remove every package's directory: as the app starts, what a crash left, and as it quits. */
  clear(): void {
    this.playing = null;
    this.remove(this.root);
  }

  /**
   * A new directory for the application `name`: the same from run to run,
   * for one that keeps a path into its own, but while it is there still,
   * as the application plays that a reload opens again.
   */
  private claim(name: string): string {
    mkdirSync(this.root, { recursive: true });
    for (let n = 1; ; n++) {
      const directory = join(this.root, n === 1 ? name : `${name}-${n}`);
      try {
        mkdirSync(directory);
        return directory;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      }
    }
  }
}
