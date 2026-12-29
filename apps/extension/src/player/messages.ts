// What the sandboxed player (player.ts) and the frame around it (frame.ts) say to each other, over
// the one port that the frame gives.
import type { CachedModule, FetchRequest } from "@swf2es/player";
import type { Settings } from "../shared/settings.ts";
import type { LoadResult } from "./loader.ts";

/** The movie's saves, as the player has them. */
export interface Given {
  saves: [key: string, bytes: Uint8Array][];
  /** How much of its site's room all other saves there take. */
  others: number;
}

/** What the settings say of a movie as it starts. */
export type Drawing = Pick<Settings, "sharpBitmaps" | "drawer">;

export type ToPlayer =
  | { kind: "start"; attributes: Record<string, string>; drawing: Drawing; isDark: boolean }
  | { kind: "smooth"; on: boolean }
  /** What a load came to; with the movie, before it starts, its saves. */
  | { kind: "loaded"; id: number; result?: LoadResult; error?: string; given?: Given }
  /** What there is of the compiled code asked for, if any. */
  | { kind: "code"; id: number; module?: CachedModule }
  /** To let go of what its site had saved, unless the movie was given any of it: "parted" follows. */
  | { kind: "part" }
  /** What is in the movie's box, in place of that. */
  | { kind: "box"; given: Given };

export type FromPlayer =
  | { kind: "load"; id: number; request: FetchRequest }
  | { kind: "abort"; id: number }
  | { kind: "policy"; url: string }
  /** A SWF's socket, which the port that comes with this is for. */
  | { kind: "socket"; host: string; port: number }
  /** Told before the movie is given the first of the saves its site had. */
  | { kind: "reads-saves" }
  | { kind: "parted" }
  | { kind: "save"; key: string; bytes: Uint8Array | null }
  /** To give compiled code, answered by "code"; and to keep some, or none where it is null. */
  | { kind: "read-code"; id: number; key: string }
  | { kind: "keep-code"; key: string; module: CachedModule | null }
  | { kind: "failed"; error: string };
