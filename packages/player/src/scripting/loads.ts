// What AS3's Loaders load, and which frame each load comes in: a SWF or an
// image, of a URL the host fetches or from bytes, compiled and linked or
// decoded off the frame as it comes, and given to the frame after. No load
// waits for another's server.
// What a load is, what its LoaderInfo hears as its bytes come, and how its
// content is put in its Loader are load.ts's, load-progress.ts's and
// load-content.ts's; the loads of anything but a Loader are requests.ts's.
import { decompressSwf, definesImports, isAs3, isSwf, readSwf, type Swf } from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";
import type { Gathered } from "../avm1/imports.js";
import { findActions } from "../avm1/precompiled.js";
import { decodeImageFile, decodeImages, hasUndecoded, imageFormat } from "../bitmap/images.js";
import { jpegXrArea } from "../bitmap/jpegxr-file.js";
import type { MovieClip } from "../display/display.js";
import { type Library, readLibrary } from "../display/timeline.js";
import type { FetchResult } from "../hosts.js";
import { cutWarning, loadWarning, noAnswer, noContentIn } from "../load-warning.js";
import { warmAudioFor } from "../media/sounds.js";
import { piecesOf } from "../pieces.js";
import type { Scripting } from "../scripting.js";
import { originOf } from "../urls.js";
import { dispatchEvent } from "./events.js";
import type { ImportGraph } from "./imports.js";
import { type Load, live, newLoad } from "./load.js";
import { dropContent, placeAvm1, placeImage, placeSwf } from "./load-content.js";
import { allCame, lookAt, piecesFor, startTells, tellProgress } from "./load-progress.js";
import { NO_BYTES, NO_PARAMETERS } from "./loader-infos.js";
import { errorText, fetchRequest } from "./requests.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

/** What a SWF that imports from no other has gathered. */
const NO_IMPORTS: ImportGraph = new Map();

/** What loadBytes content of no one SWF is: an opaque origin, which no same-domain check passes. */
const UNKNOWN_OWNER = "about:blank";

/**
 * An AVM1 movie a loadBytes made, for the end of a frame: Flash makes its
 * AVM1Movie in the call and has it by the end of the frame, once its
 * images are decoded here; `failed` says why they could not be.
 */
interface Avm1Load {
  load: Load;
  swf: Swf;
  library: Library;
  movie: AsObject;
  ready: boolean;
  failed: string | null;
  /** What it imports, gathered as its images decode, which its VM takes as it is made. */
  imports: Gathered[];
}

/** A SWF's bytes decompressed, as a LoaderInfo has them, or as they are where they do not decompress. */
function unpacked(bytes: Uint8Array): Uint8Array {
  try {
    return decompressSwf(bytes);
  } catch {
    return bytes;
  }
}

export class Loads {
  /** Loads asked for and not yet completed, in the order asked. */
  private readonly loads: Load[] = [];
  /**
   * Images from bytes that a host's thread decodes (requestImage), in the
   * order asked: no frame waits for them, nor they for one another.
   */
  private readonly imageLoads: Load[] = [];
  /** The pixels of the JPEG XR images from bytes asked for since the last frame that the player decodes itself. */
  private ownPixels = 0;
  /** AVM1 movies from bytes, in the order asked, for the end of a frame. */
  private readonly avm1Loads: Avm1Load[] = [];
  /** The chain in which AS3 SWFs link, one after another, each from when all it needs of the network has come. */
  private linking: Promise<void> = Promise.resolve();
  /** A load from bytes was asked, and heldTime has not yet told of it ready. */
  private holding = false;
  /** How many loads from bytes there have been: each gets a URL of its own under the main SWF's. */
  private dynamic = 0;
  /** What the next frame does after EXIT_FRAME, before the loads' ends: the main SWF's load events. */
  readonly frameEnds: (() => void)[] = [];

  constructor(private readonly s: Scripting) {}

  /**
   * The domain a load goes into: the LoaderContext's applicationDomain, or
   * by default a new child of the domain of the code that asked, as
   * Flash's `new ApplicationDomain(ApplicationDomain.currentDomain)`.
   */
  loadDomain(applicationDomain: Value): avm2.Domain {
    const chosen: avm2.Domain | undefined = applicationDomain?.$domain;
    return chosen ?? this.s.rt.childDomain(this.s.code.codeDomain());
  }

  /**
   * A Loader's loadBytes. Flash tells the whole of the progress at once, in
   * the call, the URL still null; the content comes in a later frame, under
   * a URL of the bytes' own.
   */
  requestLoad(
    loader: AsObject,
    bytes: Uint8Array,
    domain = this.loadDomain(null),
    parameters: ReadonlyMap<string, string> | null = null,
  ): void {
    const begun = this.begin(loader, parameters);
    if (!begun) {
      return;
    }

    const { info, generation, name } = begun;
    // The bytes' SWF is the calling SWF's, as Flash gave loadBytes content
    // the domain of the SWF that loaded it: its code is judged as that SWF's.
    info.$loaderURL = this.bytesOwner(loader);
    info.$dynamic = `${info.$loaderURL}/[[DYNAMIC]]/${++this.dynamic}`;
    info.$bytes = bytes;
    info.$total = bytes.length;
    // A listener of either event may close the Loader or load anew, which ends this load.
    tellProgress(this.s, info, 0);
    if (loader.$generation !== generation) {
      return;
    }

    if (this.s.disableAvm1Loading && startTells(bytes) === "avm1") {
      info.$bytes = unpacked(bytes);
      info.$loaded = bytes.length;
      throw this.s.rt.error("SecurityError", 2111);
    }

    tellProgress(this.s, info, bytes.length);
    if (loader.$generation !== generation) {
      return;
    }

    info.$domain = domain;
    let swf: Swf | null = null;
    try {
      swf = readSwf(bytes);
    } catch {
      // Not a SWF: refused when its turn comes, as Flash refuses it in a later frame.
    }

    const load = newLoad({ loader, generation, url: null, domain, parameters, swf, name });
    if (swf && !isAs3(swf)) {
      load.bytes = bytes;
      this.requestAvm1(load, swf);
      return;
    }

    const pixels = jpegXrArea(bytes);
    if (this.s.jpegXr.take(this.ownPixels + pixels)) {
      load.bytes = bytes;
      this.requestImage(load);
      return;
    }

    this.ownPixels += pixels;
    this.holding = true;
    this.enqueue(load, Promise.resolve({ bytes, status: 0, headers: [] }));
  }

  /** A Loader's load of a URL: the host fetches it, resolved, and the load completes in a frame after the bytes arrive. */
  requestLoadUrl(
    loader: AsObject,
    request: AsObject | string,
    domain = this.loadDomain(null),
    parameters: ReadonlyMap<string, string> | null = null,
  ): void {
    const begun = this.begin(loader, parameters);
    if (!begun) {
      return;
    }

    const { info, generation, name } = begun;
    const outgoing = {
      ...fetchRequest(this.s, request, info.$loaderURL),
      purpose: "content" as const,
    };
    const abort = new AbortController();
    loader.$abort = abort;
    const fetch = this.s.fetch;
    const load = newLoad({
      loader,
      generation,
      url: outgoing.url,
      domain,
      parameters,
      swf: null,
      name,
    });
    const told = piecesOf(piecesFor(this.s, load));
    load.end = told.end;
    this.enqueue(load, fetch ? fetch(outgoing, abort.signal, told.progress) : Promise.reject());
  }

  /** A Loader's close, and what a new load does first: a pending load does nothing when its turn comes, and its fetch is aborted. */
  closeLoad(loader: AsObject): void {
    loader.$generation = (loader.$generation ?? 0) + 1;
    loader.$abort?.abort();
    loader.$abort = null;
  }

  /** A Loader's unload: a pending load dropped, its content out of the display list, its LoaderInfo empty, the Loader kept; stopped for good if `stop`, as unloadAndStop has it, else playing on as an orphan. */
  unload(loader: AsObject, stop = false): void {
    this.closeLoad(loader);
    const content: AsObject | null = loader.$content ?? null;
    if (stop && content) {
      this.s.avm1Movies.stop(content.$display);
    }

    dropContent(this.s, loader);
    this.s.rt.forgetCaches();
    if (stop && content) {
      this.s.lifecycle.stopAll(content.$display);
    }
  }

  /**
   * A load begins: the one before it is dropped, pending or complete, and
   * its LoaderInfo knows nothing again, as Flash's load() does at the call
   * (Ruffle's `loader_reuse` trace), but the parameters its context gave,
   * which Flash tells from the call on. The old content's REMOVED listeners
   * may load anew themselves, and that load is then the one that counts:
   * null tells the caller so. The call takes the next instance name, which
   * a SWF's root, AS3's or AVM1's, gets when the content comes, and which
   * an image, whose Bitmap is named as it is made, or a failed load leaves
   * unused, as Flash Player 32 counts them.
   */
  private begin(
    loader: AsObject,
    parameters: ReadonlyMap<string, string> | null,
  ): { info: AsObject; generation: number; name: string } | null {
    this.closeLoad(loader);
    const generation: number = loader.$generation;
    dropContent(this.s, loader);
    if (loader.$generation !== generation) {
      return null;
    }

    const info = this.s.loaderInfos.of(loader);
    info.$loaderURL = this.s.loaderInfos.ownerUrl(loader);
    info.$params = parameters ?? NO_PARAMETERS;
    // Its bytes are an empty ByteArray from the load on, null only before any, as Flash's.
    info.$bytes = NO_BYTES;
    return { info, generation, name: `instance${++this.s.instances}` };
  }

  /**
   * Whose a loadBytes' content is: the SWF whose code called it. Where the
   * caller cannot be told, as from a timer, only while every SWF ever
   * loaded had one origin is it that origin's, its Loader's SWF's on the
   * display list, else the main SWF's, which then shares it; with several,
   * no one's, an opaque URL that no check allows: never the main SWF's
   * for a Loader nothing places, which an unloaded child may have made.
   */
  private bytesOwner(loader: AsObject): string {
    // This, requestLoad and Loader's _loadBytes are the player's frames.
    const caller = this.s.code.callerUrl(3);
    if (caller !== null) {
      return caller;
    }

    if (new Set(this.s.code.everUrls().map(originOf)).size !== 1) {
      return UNKNOWN_OWNER;
    }

    return this.s.loaderInfos.ownerUrl(loader);
  }

  private enqueue(load: Load, bytes: Promise<FetchResult>): void {
    const url = load.url;
    this.loads.push(load);
    // Settled at once, not when its turn in the chain comes: a rejection must find its handler.
    // What came is told as it comes, whatever the loads before it; a host that told nothing of
    // it as it came has it told as come at once.
    const fetched = bytes
      .then(
        (result) => result,
        (): FetchResult => ({ bytes: null, status: 0, headers: [] }),
      )
      .then((result) => {
        load.status = result.status;
        load.redirected = result.url !== undefined;
        if (result.bytes && url === null) {
          lookAt(this.s, load, result.bytes, true);
        }

        if (!result.bytes || url === null) {
          // What came of one that failed midway is told, as not all of it.
          load.end?.(false);
          return result;
        }

        load.bytes = result.bytes;
        // Where a redirect took it: the SWF is that URL's, for its LoaderInfo and its checks.
        if (result.url) {
          load.url = result.url;
        }

        allCame(this.s, load);
        return result;
      });
    this.s.hostEvents.track(
      fetched
        .then(async (result) => {
          if (!result.bytes) {
            load.failed = `${errorText(2035)} URL: ${url}`;
            load.why = noAnswer(result.status);
            return;
          }

          load.bytes = result.bytes;
          load.ready = await this.prepare(load);
        })
        .catch((error) => this.noContent(load, error)),
    );
  }

  /** Decode an image or link a SWF off the frame; return what the frame does with it. */
  private async prepare(load: Load): Promise<() => () => void> {
    const format = imageFormat(load.bytes);
    if (format) {
      const pixels = await decodeImageFile(load.bytes, format, this.s.decodeImage, this.s.jpegXr);
      if (!pixels) {
        throw new Error("Image decode failed");
      }

      return () => placeImage(this.s, load, pixels, `image/${format}`);
    }

    load.swf ??= readSwf(load.bytes);
    const swf = load.swf;
    if (!isAs3(swf)) {
      // An AVM1 SWF from a URL: its content comes as an AS3 SWF's does.
      const library = this.s.avm1Movies.library(swf, load.domain);
      const [, imports] = await Promise.all([
        decodeImages(library, this.s.decodeImage),
        this.s.avm1Movies.imports(swf, load.url ?? this.s.loaderInfos.ownerUrl(load.loader)),
        this.s.captureSession.prepareActions(swf, library.actions),
        // Its module, if the swf2es command compiled it, for its VM as its scripts start.
        findActions(this.s.codegen, this.s.moduleCache, swf.bytes, library.actions ?? null),
      ]);
      return () => placeAvm1(this.s, load, swf, library, imports);
    }

    // One from bytes is the SWF's that loaded it (bytesOwner), as far as its own URL goes.
    const url =
      load.url ??
      this.s.loaderInfos.of(load.loader).$loaderURL ??
      this.s.loaderInfos.ownerUrl(load.loader);
    // Before its turn, which the loads after it wait for: an import's server may never answer.
    const imports = definesImports(swf)
      ? await this.s.imports.gather(swf, load.domain, url)
      : NO_IMPORTS;
    const linked = this.linking.then(() => this.link(load, swf, url, imports));
    // Settled to nothing: the chain would keep the last SWF linked, unloaded or not.
    this.linking = linked.then(
      () => {},
      () => {},
    );
    return linked;
  }

  /** An AS3 SWF, with what it imports, linked into its load's domain; what the frame does with it. */
  private async link(
    load: Load,
    swf: Swf,
    url: string,
    imports: ImportGraph,
  ): Promise<() => () => void> {
    const library = readLibrary(swf, this.s.deviceFonts, this.s.rt.swfVersion);
    library.domain = load.domain;
    // Its sounds' device opens as it arrives, before the frame that shows it.
    warmAudioFor(this.s.audio, library);
    // Its images first: once its code is linked, a script in the domain can
    // make its symbols, whose bitmaps take the pixels there are then.
    await decodeImages(library, this.s.decodeImage);
    await this.s.imports.linkInto(library, swf, load.domain, url, imports);
    const run = await this.s.code.link(swf, load.domain, url, library);
    // Bound as soon as linked, as its classes are found in the domain from
    // here: one made before the load completes, as another SWF loaded into
    // the domain completes, is its symbol's. Not a load closed or replaced
    // meanwhile, which never completes.
    if (live(load)) {
      this.s.bind(swf, library);
    }

    return () => placeSwf(this.s, load, swf, library, run);
  }

  /**
   * Unknown or undecodable content, or code that does not link: its bytes
   * came, as its progress tells first (completeLoad).
   */
  private noContent(load: Load, error: unknown): void {
    const text = errorText(2124);
    const known = isSwf(load.bytes) || imageFormat(load.bytes) !== null;
    load.why = known ? String(error) : noContentIn(load.bytes);
    load.failed = load.url === null ? text : `${text} URL: ${load.url}`;
    load.arrived = true;
  }

  /**
   * A large JPEG XR image from bytes, decoded on a thread of the host's as
   * the movie plays on; its content comes in the frame after it is decoded.
   * Flash does so under ImageDecodingPolicy.ON_LOAD. By default it has the
   * content in the next frame, whatever its size, and decodes it, on the
   * movie's thread, as a script first reads its pixels or a frame draws it
   * (Flash Player 32: some 130 ms for 2048 by 2048). Small images
   * alone come so here, as they cost no frame its time.
   */
  private requestImage(load: Load): void {
    this.imageLoads.push(load);
    this.s.hostEvents.track(
      this.s.jpegXr.decode(load.bytes).then(
        (pixels) => {
          load.ready = () => placeImage(this.s, load, pixels, "image/jpegxr");
        },
        (error) => this.noContent(load, error),
      ),
    );
  }

  /**
   * An AVM1 SWF from bytes. Flash makes its AVM1Movie in the call, named
   * then, and has it in the Loader at the end of the frame, after
   * EXIT_FRAME, before the next frame begins: the last asked first, INIT
   * and COMPLETE with each, as adl traces it (the `avm1-movie` case). A
   * SWF with images has them decoded first, which may take frames; one
   * whose images the decoder refuses ends in IOError #2124 there instead.
   */
  private requestAvm1(load: Load, swf: Swf): void {
    const library = this.s.avm1Movies.library(swf, load.domain);
    const pending: Avm1Load = {
      load,
      swf,
      library,
      movie: this.s.avm1Movies.object(library, load.name),
      ready: false,
      failed: null,
      imports: [],
    };
    this.avm1Loads.push(pending);
    const imports = definesImports(swf);
    const capture = this.s.captureSession.prepareActions(swf, library.actions);
    if (!hasUndecoded(library) && !imports && !capture) {
      pending.ready = true;
      return;
    }

    const gathered = imports
      ? this.s.avm1Movies
          .imports(swf, this.s.loaderInfos.of(load.loader).$loaderURL ?? this.s.url)
          .then((found) => {
            pending.imports = found;
          })
      : null;
    this.s.hostEvents.track(
      Promise.all([decodeImages(library, this.s.decodeImage), gathered, capture]).then(
        () => {
          pending.ready = true;
        },
        (error) => {
          pending.ready = true;
          pending.failed = String(error);
        },
      ),
    );
  }

  /**
   * What came since the last frame: the host's events, then the loads that
   * are ready given their content, in the order asked, those of images a
   * host's thread decodes last. One that is not waits alone, as Flash's
   * Loaders complete as their servers answer. What each does at the
   * frame's end is returned. Each load is on its own: one whose code
   * throws, as a loaded SWF's document class's constructor, is reported,
   * and those after it still come; none does after one that halts the
   * movie.
   */
  completeLoads(): (() => void)[] {
    const ends: (() => void)[] = [];
    this.s.hostEvents.deliver();
    this.completeReady(this.loads, ends);
    this.ownPixels = 0;
    this.completeReady(this.imageLoads, ends);
    return ends;
  }

  /** Those of `loads` that are ready or failed completed, and those closed or replaced let go of. */
  private completeReady(loads: Load[], ends: (() => void)[]): void {
    for (let i = 0; i < loads.length && !this.s.halted; ) {
      const load = loads[i];
      if (!load.ready && !load.failed && live(load)) {
        i++;
        continue;
      }

      loads.splice(i, 1);
      try {
        this.completeLoad(load, ends);
      } catch (error) {
        this.s.reportUncaught(error);
      }
    }
  }

  private completeLoad(load: Load, ends: (() => void)[]): void {
    if (!live(load)) {
      return;
    }

    if (load.ready) {
      const cut = load.swf && cutWarning(this.named(load), load.swf);
      if (cut) {
        this.s.warn(cut);
      }

      ends.push(load.ready());
      return;
    }

    this.warn(load, load.why);
    // Bytes that came and are no content were told as any are, OPEN and
    // PROGRESS, as they came; its bytes stay empty.
    const info = this.s.loaderInfos.of(load.loader);
    if (load.arrived) {
      info.$bytes = NO_BYTES;
      info.$swf = null;
      info.$domain = undefined;
    }

    if (load.url !== null) {
      dispatchEvent(this.s, info, this.s.httpStatus(load.status, load.redirected));
      if (!live(load)) {
        return;
      }
    }

    dispatchEvent(this.s, info, this.s.ioErrorEvent(load.failed ?? ""));
  }

  /**
   * A load of a URL ended by Security.disableAVM1Loading, in place of the
   * PROGRESS of the bytes that told it an AVM1 SWF: the rest is not fetched,
   * and its LoaderInfo knows the bytes and no more. Both events come whatever
   * a listener of the first does, closing the Loader or loading anew
   * included, as Flash Player 32 tells them.
   */
  refuseAvm1(load: Load): void {
    const info = this.s.loaderInfos.of(load.loader);
    if (load.whole) {
      info.$bytes = unpacked(load.bytes);
    }

    this.closeLoad(load.loader);
    this.warn(load, "it is an AVM1 SWF, and Security.disableAVM1Loading is true");
    dispatchEvent(this.s, info, this.s.httpStatus(load.status, load.redirected));
    dispatchEvent(this.s, info, this.s.securityErrorEvent(errorText(2111), 2111));
  }

  /** The host's log told that `load` came to nothing, which its SWF may tell no one of. */
  private warn(load: Load, why: string): void {
    this.s.warn(loadWarning(this.named(load), why));
  }

  /** What the host's log calls `load`: its URL, or that of its bytes. */
  private named(load: Load): string {
    return load.url ?? this.s.loaderInfos.of(load.loader).$dynamic;
  }

  /** The AVM1 movies from bytes ready by the end of this frame, the last asked first. */
  deliverAvm1Loads(): void {
    for (let i = this.avm1Loads.length - 1; i >= 0; i--) {
      const pending = this.avm1Loads[i];
      if (!pending.ready) {
        continue;
      }

      this.avm1Loads.splice(i, 1);
      try {
        this.deliverAvm1(pending);
      } catch (error) {
        this.s.reportUncaught(error);
      }
    }
  }

  /**
   * An AVM1 movie from bytes as the Loader's content, then its INIT and
   * COMPLETE. It keeps its first frame through the next frame's advance,
   * as adl shows it, then plays at the stage's frame rate.
   */
  private deliverAvm1(pending: Avm1Load): void {
    const { load, swf, library, movie } = pending;
    if (!live(load)) {
      return;
    }

    if (pending.failed !== null) {
      this.warn(load, pending.failed);
      dispatchEvent(
        this.s,
        this.s.loaderInfos.of(load.loader),
        this.s.ioErrorEvent(errorText(2124)),
      );
      return;
    }

    const end = placeAvm1(this.s, load, swf, library, pending.imports, movie);
    (movie.$display as MovieClip).fresh = true;
    end();
  }

  /**
   * Resolves once every load asked for so far has its code linked or has
   * failed, so that a host stepping frames by hand sees each complete in
   * the frame after its request, as Flash's loadBytes does.
   */
  settled(): Promise<void> {
    // A loaded AVM1 movie's own loads, as loadMovie and MovieClipLoader ask them, count too.
    const movies = this.s.avm1Movies.settled();
    return Promise.all([...this.s.hostEvents.asked, ...movies]).then(() => {});
  }

  /**
   * Whether the time since the host's last call was a load from bytes':
   * one was asked since, or was still compiling at that call. Flash has a
   * loadBytes' content in the frame after the call, ENTER_FRAME's,
   * whatever the SWF's size, its code verified as it runs (the
   * `loader-bytes-frames` case; in adl 0.5 MB of ABC and 8 MB of sounds
   * still came in that frame), and content may count on it, as with a
   * timer of a second, set at the call, that reads the Loader's child. True
   * once more after the load is ready, for the call in which it came.
   */
  heldTime(): boolean {
    if (!this.holding) {
      return false;
    }

    this.holding = this.holdsFrame();
    return true;
  }

  /**
   * Whether the next frame waits for a load from bytes whose code still
   * compiles. Not for a load of a URL, which is not Flash's to time, nor
   * for one closed meanwhile, which will never come.
   */
  holdsFrame(): boolean {
    return this.loads.some(
      (load) => load.url === null && !load.ready && !load.failed && live(load),
    );
  }

  /**
   * The main SWF, all of it loaded: INIT, final PROGRESS, then COMPLETE, after its first
   * frame's scripts and EXIT_FRAME. Preloaders may subscribe in that frame's script and
   * advance only from final progress, as AIR does for a streamed URL. Where its
   * document class's constructor threw (`constructed` false), Flash sends
   * COMPLETE alone (measured in adl).
   */
  mainLoaded(info: AsObject, constructed = true): void {
    this.frameEnds.push(() => {
      if (constructed) {
        dispatchEvent(this.s, info, this.s.event("init"));
        tellProgress(this.s, info, info.$total);
      }

      dispatchEvent(this.s, info, this.s.event("complete"));
    });
  }
}
