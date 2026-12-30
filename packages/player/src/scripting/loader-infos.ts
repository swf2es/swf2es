// The LoaderInfo of each SWF and image: the main SWF's, a Loader's and the
// Stage's. What its natives tell (flash/display/LoaderInfo.ts) is kept on it
// as $ fields, which are written here and as a load goes on (loads.ts).
import { isAs3, type Swf } from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";
import { rootOf } from "../display/display.js";
import type { Scripting } from "../scripting.js";
import { queryParameters } from "../urls.js";

type AsObject = avm2.AsObject;

/** What a LoaderInfo's parameters are where nothing gave it any. */
export const NO_PARAMETERS: ReadonlyMap<string, string> = new Map();

/** What a LoaderInfo's bytes are from a load on, until all of them have come. */
export const NO_BYTES = new Uint8Array(0);

/** What the Stage's LoaderInfo reads from the main SWF's (ofStage). */
const MIRRORED = [
  "$loader",
  "$content",
  "$bytes",
  "$url",
  "$params",
  "$loaderURL",
  "$loaded",
  "$total",
];

/** The LoaderInfos of one player. */
export class LoaderInfos {
  /** The Stage's, made for the main SWF's when first asked for. */
  private stage: { main: AsObject; info: AsObject } | null = null;

  constructor(
    private readonly s: Scripting,
    /** The main SWF's flashvars, as the host gave them. */
    private readonly flashvars: Readonly<Record<string, string>>,
  ) {}

  /**
   * A LoaderInfo for `loader` (null for the main SWF's), empty until its
   * content is known: what its natives read is kept on it as $ fields.
   */
  make(loader: AsObject | null): AsObject {
    const info = this.s.rt.constructNative(this.s.rt.classNamed("flash.display::LoaderInfo"));
    info.$loader = loader;
    info.$content = null;
    info.$bytes = null;
    info.$swf = null;
    info.$typed = false;
    info.$image = null;
    info.$url = null;
    info.$params = NO_PARAMETERS;
    info.$loaderURL = loader ? this.ownerUrl(loader) : this.s.url;
    info.$loaded = 0;
    info.$total = 0;
    return info;
  }

  /** A Loader's, made when the player or a script first needs it. */
  of(loader: AsObject): AsObject {
    loader.$generation ??= 0;
    loader.$loaderInfo ??= this.make(loader);
    return loader.$loaderInfo;
  }

  /** The main SWF's, which knows it all from the start. */
  main(bytes: Uint8Array, swf: Swf): AsObject {
    const info = this.make(null);
    this.describe(info, bytes, swf);
    info.$typed = true;
    info.$loaded = bytes.length;
    info.$url = this.s.url;
    info.$params = this.mainParameters();
    return info;
  }

  /** The main SWF's loaderInfo.parameters: its URL's query, then the flashvars. */
  private mainParameters(): ReadonlyMap<string, string> {
    const parameters = queryParameters(this.s.url);
    // A host in plain JavaScript may give other values: Flash's are strings.
    for (const [name, value] of Object.entries(this.flashvars)) {
      parameters.set(name, String(value));
    }

    return parameters;
  }

  /**
   * The Stage's LoaderInfo. Flash's is another object than the main SWF's
   * (Flash Player 32's projector: `stage.loaderInfo == loaderInfo` is
   * false), which tells the main SWF's URL, parameters, bytes and root, but
   * hears none of its events, nor its uncaught errors. It is never loaded
   * itself, so what comes of a SWF's header (its size, its version) is
   * Error #2099 for good, also from an object put on the stage itself. A
   * game reads the stage's size only once that has thrown.
   */
  ofStage(main: AsObject): AsObject {
    const made = this.stage;
    if (made !== null && made.main === main) {
      return made.info;
    }

    const info = this.s.rt.constructNative(this.s.rt.classNamed("flash.display::LoaderInfo"));
    for (const name of MIRRORED) {
      Object.defineProperty(info, name, { get: () => main[name], configurable: true });
    }

    info.$swf = null;
    info.$image = null;
    info.$typed = false;
    info.$domain = this.s.mainDomain;
    this.stage = { main, info };
    return info;
  }

  /**
   * What a LoaderInfo knows once its SWF is: the bytes, the header's
   * version, frame rate and size. Its bytes are the SWF decompressed, as
   * Flash's, their total what came. The size is the frame's far corner, as
   * Flash has it for a frame that does not start at (0, 0): xMax by yMax,
   * not the stage's xMax - xMin by yMax - yMin.
   */
  describe(info: AsObject, bytes: Uint8Array, swf: Swf): void {
    info.$bytes = swf.bytes;
    info.$total = bytes.length;
    info.$swf = {
      version: swf.header.version,
      frameRate: swf.frameRate,
      width: Math.round(swf.frameSize.xMax / 20),
      height: Math.round(swf.frameSize.yMax / 20),
      as3: isAs3(swf),
    };
  }

  /** `info` with its content let go of: it knows nothing again. */
  forget(info: AsObject): void {
    info.$content = null;
    info.$bytes = null;
    info.$swf = null;
    info.$typed = false;
    info.$image = null;
    info.$domain = undefined;
    info.$url = null;
    info.$params = NO_PARAMETERS;
    info.$loaded = 0;
    info.$total = 0;
  }

  /**
   * The URL of the SWF a Loader belongs to, which its content's loaderURL
   * reports and its relative URLs resolve against: Flash's is the SWF whose
   * code made the Loader, which the runtime does not track, so it is the
   * SWF the Loader is on the display list of when it loads, else the main.
   */
  ownerUrl(loader: AsObject): string {
    return rootOf(loader.$display)?.loaderInfo?.$url ?? this.s.url;
  }
}
