// What the app remembers between runs, in settings.json under its user
// data: a playerglobal.abc the user chose, the SWFs opened last, Stage3D,
// Sharp Bitmaps and the theme as the View menu set them, and the HTTP cache
// from the File menu.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BitmapResolution, LibraryName, LibraryState } from "../shared/api.js";
import { isTheme, type Theme } from "./theme.ts";

export interface Settings {
  /**
   * Stage3D as the View menu last set it; absent until it does, which is on. Not `stage3D`, the
   * key of the opt-in this replaced: every write saved that one, its `false` along with any other
   * change, so a stored `false` there does not tell a user's choice from the old default.
   */
  stage3DChoice?: boolean;
  /** The HTTP cache as the File menu last set it; absent until it does, which is on. */
  httpCache?: boolean;
  /** The theme as the View menu last set it; absent until it does, which is the system's. */
  theme?: Theme;
  /** View › Sharp Bitmaps as last set; absent until it is, which is off. */
  sharpBitmaps?: boolean;
  fitMovie?: boolean;
  playerglobal?: string;
  /** Most recent first. */
  recent: string[];
  /**
   * The servers, "host:port", each SWF, by its real path, is always allowed to connect a socket to.
   */
  sockets: Record<string, string[]>;
}

const RECENT = 10;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

export class SettingsFile {
  private readonly path: string;
  private current: Settings;

  constructor(directory: string) {
    this.path = join(directory, "settings.json");
    this.current = this.read();
  }

  get settings(): Readonly<Settings> {
    return this.current;
  }

  /** The playerglobal.abc the user chose, where it still is; builtin.abc ships with the player. */
  libraries(): LibraryState {
    return { playerglobal: this.found(this.current.playerglobal) };
  }

  /** Whether it was saved; it holds for this run either way. */
  setLibrary(name: LibraryName, path: string): boolean {
    return this.update({ [name]: path });
  }

  /** Back to the library the app ships; whether that was saved. */
  clearLibrary(name: LibraryName): boolean {
    return this.update({ [name]: undefined });
  }

  /** Whether SWFs get a Context3D: on unless the user turned it off. */
  get stage3D(): boolean {
    return this.current.stage3DChoice ?? true;
  }

  setStage3D(enabled: boolean): boolean {
    return this.update({ stage3DChoice: enabled });
  }

  /** Whether the HTTP cache answers and keeps responses: on unless the user turned it off. */
  get httpCache(): boolean {
    return this.current.httpCache ?? true;
  }

  setHttpCache(enabled: boolean): boolean {
    return this.update({ httpCache: enabled });
  }

  get fitMovie(): boolean {
    return this.current.fitMovie === true;
  }

  setFitMovie(enabled: boolean): boolean {
    return this.update({ fitMovie: enabled });
  }

  /** Where BitmapData.draw keeps vector art: Flash's resolution unless the user chose the screen's. */
  get bitmapResolution(): BitmapResolution {
    return this.current.sharpBitmaps ? "display" : "stage";
  }

  setSharpBitmaps(enabled: boolean): boolean {
    return this.update({ sharpBitmaps: enabled });
  }

  /** The app's light or dark look: the system's unless the user chose one. */
  get theme(): Theme {
    return this.current.theme ?? "system";
  }

  setTheme(theme: Theme): boolean {
    return this.update({ theme });
  }

  /** `path` opened: first in the recent list. */
  opened(path: string): void {
    this.update({
      recent: [path, ...this.current.recent.filter((p) => p !== path)].slice(0, RECENT),
    });
  }

  /** Whether `swf` is always allowed a socket to `endpoint`, "host:port". */
  socketAllowed(swf: string, endpoint: string): boolean {
    return Object.hasOwn(this.current.sockets, swf) && this.current.sockets[swf].includes(endpoint);
  }

  /** Allow `swf` a socket to `endpoint` from now on: whether that was saved. */
  allowSocket(swf: string, endpoint: string): boolean {
    const allowed = Object.hasOwn(this.current.sockets, swf) ? this.current.sockets[swf] : [];
    return this.update({ sockets: { ...this.current.sockets, [swf]: [...allowed, endpoint] } });
  }

  clearRecent(): void {
    this.update({ recent: [] });
  }

  private found(path: string | undefined): string | null {
    return path && existsSync(path) ? path : null;
  }

  private read(): Settings {
    try {
      const read = JSON.parse(readFileSync(this.path, "utf8"));
      const text = (value: unknown) => (typeof value === "string" ? value : undefined);
      return {
        stage3DChoice: typeof read.stage3DChoice === "boolean" ? read.stage3DChoice : undefined,
        httpCache: typeof read.httpCache === "boolean" ? read.httpCache : undefined,
        theme: isTheme(read.theme) ? read.theme : undefined,
        fitMovie: typeof read.fitMovie === "boolean" ? read.fitMovie : undefined,
        sharpBitmaps: typeof read.sharpBitmaps === "boolean" ? read.sharpBitmaps : undefined,
        playerglobal: text(read.playerglobal),
        recent: strings(read.recent),
        sockets: Object.fromEntries(
          Object.entries(
            typeof read.sockets === "object" && read.sockets !== null ? read.sockets : {},
          ).map(([swf, endpoints]) => [swf, strings(endpoints)]),
        ),
      };
    } catch {
      // None yet, or unreadable: start again rather than refuse to start.
      return { recent: [], sockets: {} };
    }
  }

  /**
   * Apply `change`, and write the settings: whether they were written. A
   * user data directory that cannot be written keeps them for this run.
   */
  private update(change: Partial<Settings>): boolean {
    this.current = { ...this.current, ...change };
    // Written whole and renamed into place, so a crash never leaves half a
    // file, under a name no other write shares.
    const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(temporary, `${JSON.stringify(this.current, null, 2)}\n`);
      renameSync(temporary, this.path);
      return true;
    } catch (error) {
      console.error(`swf2es: settings not saved to ${this.path}: ${error}`);
      rmSync(temporary, { force: true });
      return false;
    }
  }
}
