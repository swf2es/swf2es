// What a Loader's LoaderInfo hears as the response to its load of a URL
// comes, OPEN and each PROGRESS, and what it knows of the bytes with the last;
// and the first bytes looked at, for what the compiler can do ahead.
import { fileAttributes, readSwf } from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";
import { imageFormat } from "../bitmap/images.js";
import type { Pieces } from "../pieces.js";
import type { Scripting } from "../scripting.js";
import { queryParameters } from "../urls.js";
import { dispatchEvent } from "./events.js";
import { type Load, live } from "./load.js";

type AsObject = avm2.AsObject;

/** PROGRESS on a LoaderInfo, which has `loaded` bytes from now on. */
export function tellProgress(s: Scripting, info: AsObject, loaded: number): void {
  info.$loaded = loaded;
  dispatchEvent(s, info, s.progressEvent(loaded, info.$total));
}

/**
 * What a Loader's LoaderInfo hears as its URL's response comes, each in
 * the frame after: OPEN with PROGRESS of none as its head comes, then
 * PROGRESS at each piece of its body (piecesOf), as Flash told it at each
 * read from the network (adl and Flash Player 32's projector, a server
 * sending a piece every 2 to 300 ms: one PROGRESS a read of up to 8 KB,
 * whatever the frame rate). The total is the length the headers told, 0
 * where they told none, and what came with the last PROGRESS.
 */
export function piecesFor(s: Scripting, load: Load): Pieces {
  return {
    open: (_head, total) => {
      load.streamed = true;
      s.hostEvents.defer(() => opened(s, load, total));
    },
    data: (chunk, loaded, total, last) => {
      lookAt(s, load, chunk, last);
      s.hostEvents.defer(() => arriving(s, load, loaded, total, last));
    },
  };
}

/**
 * All of `load`'s bytes have come: its last PROGRESS and what they are, in
 * the frame after. A host that told nothing of the response as it came has
 * it told as come at once.
 */
export function allCame(s: Scripting, load: Load): void {
  const length = load.bytes.length;
  load.whole = true;
  if (load.streamed) {
    load.end?.(true);
  } else {
    s.hostEvents.defer(() => opened(s, load, length));
    s.hostEvents.defer(() => arriving(s, load, length, length, true));
  }

  // An empty body has no last piece to tell it.
  s.hostEvents.defer(() => arrived(s, load));
}

/** A load's response began: OPEN, knowing nothing, then PROGRESS of none of the total. */
function opened(s: Scripting, load: Load, total: number): void {
  if (!live(load)) {
    return;
  }

  const info = s.loaderInfos.of(load.loader);
  load.told = 0;
  dispatchEvent(s, info, s.event("open"));
  if (!live(load)) {
    return;
  }

  info.$total = total;
  tellProgress(s, info, 0);
}

/** More of a load's bytes came, `loaded` of `total` in all: PROGRESS. */
function arriving(s: Scripting, load: Load, loaded: number, total: number, last: boolean): void {
  if (!live(load) || load.told < 0) {
    return;
  }

  const info = s.loaderInfos.of(load.loader);
  // Its URL's query comes with the bytes, as Flash tells it from the
  // second PROGRESS on, unless the context gave parameters.
  if (load.told === 0 && !load.parameters && load.url !== null) {
    info.$params = queryParameters(load.url);
  }

  // The last PROGRESS tells the bytes there are, as Flash's (the corpus's loader_events), and
  // all that came of all: where the response had all come by the frame its last read is told,
  // as it most often has, that read's; else the word piecesOf adds once it has.
  let all = total;
  if (last || (load.whole && loaded === load.bytes.length)) {
    arrived(s, load);
    all = loaded;
  }

  if (last && load.told === loaded && info.$total === loaded) {
    return;
  }

  load.told = loaded;
  info.$total = all;
  tellProgress(s, info, loaded);
}

/**
 * All of a load's bytes came: what its LoaderInfo knows of them from its
 * last PROGRESS on, before its content comes.
 */
function arrived(s: Scripting, load: Load): void {
  if (!live(load) || load.told < 0 || load.known) {
    return;
  }

  load.known = true;
  const info = s.loaderInfos.of(load.loader);
  if (!load.parameters && load.url !== null) {
    info.$params = queryParameters(load.url);
  }

  if (imageFormat(load.bytes)) {
    info.$domain = load.domain;
    info.$bytes = load.bytes;
    return;
  }

  try {
    load.swf ??= readSwf(load.bytes);
  } catch {
    // Neither image nor SWF, whose bytes stay empty: refused once its turn comes (completeLoad).
    return;
  }

  info.$domain = load.domain;
  s.loaderInfos.describe(info, load.bytes, load.swf);
}

/**
 * The bytes of a load looked at for FileAttributes, the first tag: past the
 * header and its tag header even compressed, as a kilobyte inflates to far
 * more than the 64 bytes those take at most.
 */
const LOOK_BYTES = 1024;

/**
 * A load's first bytes, a kilobyte gathered from its chunks or all of
 * them if fewer: if they begin a SWF of ActionScript 3, a domain
 * evicted from the compiler that its code will link against starts
 * reviving now, which can take a second or two, rather than when the
 * load links, behind the loads before it (Code.reviveEarly).
 */
export function lookAt(s: Scripting, load: Load, bytes: Uint8Array, last: boolean): void {
  if (load.looked || (!bytes.length && !last)) {
    return;
  }

  let head = bytes;
  if (load.head) {
    head = new Uint8Array(Math.min(load.head.length + bytes.length, LOOK_BYTES));
    head.set(load.head);
    head.set(bytes.subarray(0, head.length - load.head.length), load.head.length);
  }

  const signature = head[0];
  const swf =
    (signature === 0x46 || signature === 0x43 || signature === 0x5a) &&
    (head.length < 2 || head[1] === 0x57) &&
    (head.length < 3 || head[2] === 0x53) &&
    (head.length < 4 || head[3] >= 9);
  if (swf && head.length < LOOK_BYTES && !last) {
    // A chunk is copied, as the host may reuse its buffer.
    load.head = head === bytes ? bytes.slice() : head;
    return;
  }

  load.looked = true;
  load.head = null;
  // A SWF with no ActionScript 3, as one of only art, never needs the compiler's domain.
  if (swf && head.length >= 8 && (fileAttributes(head) & 0x08) !== 0) {
    s.code.reviveEarly(load.domain);
  }
}
