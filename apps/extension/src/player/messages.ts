// What the sandboxed player (player.ts) and the frame around it (frame.ts) say to each other, over
// the one port that the frame gives.
import type { FetchRequest } from "@swf2es/player";
import type { LoadResult } from "./loader.ts";

/** The movie's saves, as the player has them. */
export interface Given {
  saves: [key: string, bytes: Uint8Array][];
  /** How much of its site's room all other saves there take. */
  others: number;
}

export type ToPlayer =
  | { kind: "start"; attributes: Record<string, string> }
  | { kind: "smooth"; on: boolean }
  /** What a load came to; with the movie, before it starts, its saves. */
  | { kind: "loaded"; id: number; result?: LoadResult; error?: string; given?: Given }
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
  | { kind: "failed"; error: string };
