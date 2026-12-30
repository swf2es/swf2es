// One load of the element's: what it holds from the call that asked for it
// until the next load or a destroy, and lets go of then.
import type { Codegen } from "@swf2es/codegen";
import type { AirApplication, Avm1Movie, FileSystemHost, Player, Scripting } from "@swf2es/player";
import type { WebWorkerHost } from "@swf2es/player-hosts/workers";
import type { AirApp } from "./air.js";
import type { AirFiles } from "./air-files.js";
import type { AirItems } from "./air-items.js";
import type { Playback } from "./playback.js";
import type { ScriptedMovie } from "./scripting.js";
import type { Stage3DSession } from "./stage3d.js";
import type { UncaughtReports } from "./uncaught.js";

/** What one load holds, let go of all at once when the next load or destroy comes. */
export interface Session {
  /** The compiler its code is compiled by, an AS3 SWF's or an AVM1 SWF's; null for a SWF without code. */
  codegen: Codegen | null;
  scripting: Scripting | null;
  player: Player | null;
  controls?: ScriptedMovie;
  avm1Controls?: Avm1Movie;
  playback: Playback | null;
  stage3D: Stage3DSession | null;
  /** The ExternalInterface callbacks the SWF put on the element. */
  callbacks: Set<string>;
  /** The uncaught errors told so far, so that one thrown every frame is not told every frame. */
  uncaught: UncaughtReports;
  /** Aborts the fetch of the SWF itself, as a destroy comes before it arrives. */
  abort: AbortController;
  /** The Web Workers its SWF starts, let go of with it. */
  workers: WebWorkerHost | null;
  /** Whether the browser holds its sound until the user's click or key (AudioHost's blocked). */
  audioBlocked: boolean;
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
  } | null;
}
