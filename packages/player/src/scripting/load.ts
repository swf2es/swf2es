// A load a Loader asked for, from the call that asks to the frame its
// content comes in.
import type { Swf } from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";

type AsObject = avm2.AsObject;

/**
 * A load a Loader asked for. Its SWF's code is compiled and linked as
 * the bytes come, off the frame; what it then does on the display list
 * waits for a frame, as `ready`, or is the error it ended in.
 */
export interface Load {
  loader: AsObject;
  /** The Loader's count of requests when this was asked: an older one was closed or replaced, and does nothing. */
  generation: number;
  /** The URL asked for, resolved; null for a load from bytes, which told its progress in the call. */
  url: string | null;
  bytes: Uint8Array;
  status: number;
  /** Whether a redirect led to its response, which its status event tells. */
  redirected: boolean;
  /** What the content's frame does: it returns what the frame's end does, INIT and COMPLETE. */
  ready: (() => () => void) | null;
  /** The IOErrorEvent text the load ended in, as Flash words one. */
  failed: string | null;
  /** Why it failed, for the host's log (load-warning.ts). */
  why: string;
  /** Whether it failed after its bytes came, as content of no type Flash knows. */
  arrived: boolean;
  /** The application domain its code loads into, as the Loader's context chose it when asked. */
  domain: avm2.Domain;
  /** The LoaderContext's parameters, which take the place of the URL's query; null when it set none. */
  parameters: ReadonlyMap<string, string> | null;
  /** The SWF, where the call read it already (a load from bytes), or once read. */
  swf: Swf | null;
  /** Whether the host tells its response as it comes (FetchProgress), not whole at the end. */
  streamed: boolean;
  /** The bytes told so far, after OPEN; -1 before it, and for a load from bytes. */
  told: number;
  /** Whether all its bytes have come, and whether its LoaderInfo has been told what they are. */
  whole: boolean;
  known: boolean;
  /**
   * Whether its first bytes were looked at for an ActionScript 3 SWF, whose
   * domain's revival starts then (Code.reviveEarly), and those that came
   * before there were enough to.
   */
  looked: boolean;
  head: Uint8Array | null;
  /** Tells piecesOf the response has come or failed, for its last word. */
  end: ((whole: boolean) => void) | null;
  /** The instance name the call took, which a SWF's root gets as it is made (begin). */
  name: string;
}

/** A load just asked for, nothing of it come yet. */
export function newLoad(
  asked: Pick<Load, "loader" | "generation" | "url" | "domain" | "parameters" | "swf" | "name">,
): Load {
  return {
    ...asked,
    bytes: new Uint8Array(0),
    status: 0,
    redirected: false,
    ready: null,
    failed: null,
    why: "",
    arrived: false,
    streamed: false,
    told: -1,
    whole: false,
    known: false,
    looked: false,
    head: null,
    end: null,
  };
}

/** Whether `load` is still what its Loader asked for last: one closed or replaced does nothing. */
export function live(load: Load): boolean {
  return load.generation === load.loader.$generation;
}
