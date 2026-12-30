// One load of the element's: what it holds from the call that asked for it
// until the next load or a destroy, and lets go of then.
import type { Codegen } from "@swf2es/codegen";
import type { AirApplication, Avm1Movie, FileSystemHost, Player, Scripting } from "@swf2es/player";
import type { WebWorkerHost } from "@swf2es/player-hosts/workers";
import type { AirApp } from "./air.js";
import type { AirFiles } from "./air-files.js";
import type { AirItems } from "./air-items.js";
import { log } from "./logging.js";
import type { Playback } from "./playback.js";
import type { ScriptedMovie } from "./scripting.js";
import type { Stage3DSession } from "./stage3d.js";
import { UncaughtReports } from "./uncaught.js";

/** What one load holds, let go of all at once when the next load or destroy comes. */
export class Session {
  /** The compiler its code is compiled by, an AS3 SWF's or an AVM1 SWF's; null for a SWF without code. */
  codegen: Codegen | null = null;
  scripting: Scripting | null = null;
  player: Player | null = null;
  controls?: ScriptedMovie;
  avm1Controls?: Avm1Movie;
  playback: Playback | null = null;
  stage3D: Stage3DSession | null = null;
  /** The ExternalInterface callbacks the SWF put on the element. */
  readonly callbacks = new Set<string>();
  /** The uncaught errors told so far, so that one thrown every frame is not told every frame. */
  readonly #uncaught = new UncaughtReports();
  /**
   * Aborted first of all as it ends: the fetch of the SWF itself, where a
   * destroy comes before it arrives, and what it listens to of the page.
   */
  readonly abort = new AbortController();
  /** The Web Workers its SWF starts, let go of with it. */
  workers: WebWorkerHost | null = null;
  /** Whether the browser holds its sound until the user's click or key (AudioHost's blocked). */
  audioBlocked = false;
  /** The AIR application it plays (`loadAir`), its hosts made for this element; null for a SWF. */
  air: {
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
  } | null = null;

  /** Whether it is the one its element plays, which the next load and a destroy end. */
  current(): boolean {
    return !this.abort.signal.aborted;
  }

  /** An error the SWF's code threw and nothing caught: told, as Flash's debugger told it, and played on. */
  report(error: unknown): void {
    let text: string;
    try {
      text = this.scripting ? this.scripting.rt.toString(error as never) : String(error);
    } catch {
      text = String(error);
    }

    // The debugger player's stack trace; a minified module's methods have no names for one.
    const rt = this.scripting?.rt;
    const trace = rt?.debugger ? rt.traceOf(error as never) : [];
    const line =
      trace.length > 0
        ? this.#uncaught.line(text, null, trace.join("\n"), trace.length)
        : this.#uncaught.line(
            text,
            rt?.detailOf(error as never) ?? null,
            rt?.stackOf(error as never) ?? null,
          );
    if (line !== null) {
      log("error", line);
    }
  }

  /** Stop what plays and let go of it all, once aborted. */
  release(): void {
    this.playback?.destroy();
    this.stage3D?.destroy();
    this.player?.destroy();
    this.scripting?.destroy();
    // Its scripting let it go already, if it had any: a release counts once.
    this.workers?.release?.();
    this.air?.release();
  }
}
