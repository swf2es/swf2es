// What an AVM1 load brings, made ready before the frame that delivers it:
// a SWF read, its library's images decoded, or an image file's pixels,
// sniffed by their bytes and not by the URL, as Ruffle's
// (https://github.com/ruffle-rs/ruffle) core/src/loader.rs
// (ContentType::sniff, movie_loader_data) has it: MIT OR Apache-2.0,
// Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
//
// AVM1 plays what it loads as AVM1, an ActionScript 3 SWF too: its
// timeline plays and none of its code runs, as Ruffle forces such a SWF
// to AVM1 (docs/avm1.md, "Loading movies").
//
// MovieLoads keeps loadMovie's and MovieClipLoader's loads from when they
// are asked until they are done with: what the clip showed unloads as the
// actions that asked end, and each arrives between frames in the order
// asked and fills its clip, telling the loader's listeners as it goes.
// loadVariables' texts it only asks for and sets.
import { ClipEvent, isSwf, type Rect, readSwf, readSwfHeader, type Swf } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import { BitmapStore } from "../bitmap/bitmap.js";
import { decodeImageFile, decodeImages, type ImageDecode, imageFormat } from "../bitmap/images.js";
import type { JpegXrThreads } from "../bitmap/jpegxr.js";
import { BitmapObject, type DisplayObject, EMPTY_TIMELINE, MovieClip } from "../display/display.js";
import {
  type BitmapPixels,
  type Library,
  readLibrary,
  type Timeline,
} from "../display/timeline.js";
import type { FetchResult } from "../hosts.js";
import { cutWarning, loadWarning, noAnswer, noContentIn } from "../load-warning.js";
import { warmAudioFor } from "../media/sounds.js";
import type { Pieces } from "../pieces.js";
import type { DeviceFontProvider } from "../text/device-fonts.js";
import { queryVariables } from "../urls.js";
import type { Avm1 } from "./avm1.js";
import { give, misses, nativeOf } from "./clip-native.js";
import { formRequest, parseForm } from "./globals/LoadVars.js";
import { ON_DATA } from "./handlers.js";
import type { Gathered } from "./imports.js";
import { loadedText, textFor, untilZero } from "./net.js";
import { atNamePath, type NamePath, namePathOf } from "./paths.js";
import { CALL, METHOD, NORMAL, Queued } from "./queue.js";
import { Avm1Swf, readRootFrames } from "./swf.js";

type Value = avm1.Value;

let windows1252: TextDecoder | undefined;

/**
 * SWF 5's text decoder, made at first use: an engine without the code
 * page fails that load, not this module.
 */
function windows1252Decoder(): TextDecoder {
  windows1252 ??= new TextDecoder("windows-1252");
  return windows1252;
}

/** What a load brought, by what its bytes are. */
type Arrival =
  /** Nothing came: the URL was not found, or the request failed. */
  | { type: "failed"; status: number }
  /** A SWF, read, its images decoded. */
  | { type: "swf"; swf: Swf; library: Library; size: number; status: number }
  /** A JPEG, PNG or GIF, decoded: null pixels for one the decoder could not read. */
  | { type: "image"; pixels: BitmapPixels | null; size: number; status: number }
  /** Bytes that are neither, which leave the clip empty, as Flash's error state. */
  | { type: "unknown"; status: number; why: string };

/** What `result`'s bytes are, read and decoded as far as a frame needs them. */
async function arrive(
  result: FetchResult,
  decode: ImageDecode | null,
  jpegXr: JpegXrThreads,
  rootVersion: number,
  deviceFonts?: DeviceFontProvider,
): Promise<Arrival> {
  const bytes = result.bytes;
  const status = result.status;
  if (bytes === null) {
    return { type: "failed", status };
  }

  const format = imageFormat(bytes);
  if (format !== null) {
    const pixels = await decodeImageFile(bytes, format, decode, jpegXr);
    return { type: "image", pixels, size: bytes.length, status };
  }

  if (!isSwf(bytes)) {
    return { type: "unknown", status, why: noContentIn(bytes) };
  }

  let swf: Swf;
  let library: Library;
  try {
    swf = readSwf(bytes);
    library = readLibrary(swf, deviceFonts, rootVersion);
  } catch (error) {
    return { type: "unknown", status, why: String(error) };
  }

  await decodeImages(library, decode);
  return { type: "swf", swf, library, size: bytes.length, status };
}

/** An image's frame, in twips as a SWF's. */
function frameOf({ width, height }: { width: number; height: number }): Rect {
  return { xMin: 0, yMin: 0, xMax: 20 * width, yMax: 20 * height };
}

/**
 * Where a load goes, a movie's or loadVariables': what is at its clip's
 * path as its answer comes, the clip it was asked into or one made there
 * since (Flash Player 32).
 */
export interface Destination {
  readonly path: NamePath;
  /** Whether nothing was there once the actions that asked had run: it goes nowhere then. */
  lost: boolean;
}

/** A load of loadMovie's or MovieClipLoader's, from when it is asked until it is done with. */
interface MovieLoad {
  readonly to: Destination;
  /** The clip it fills, once `started`; before that the one it was asked into. */
  target: MovieClip;
  /** The MovieClipLoader whose listeners hear of it; null for loadMovie's. */
  loader: avm1.Avm1Object | null;
  /**
   * Its URL as the request goes, against the page's `base`, then where a
   * redirect took it once it arrives, as Flash's plug-in has it: what it
   * loaded's `_url`, its query variables and the URL every access check
   * asks about.
   */
  url: string;
  /**
   * Under way, or cancelled by an unload before it arrived; arrived and
   * loaded, its onLoadInit to come; or done, with nothing more to tell.
   */
  status: "pending" | "cancelled" | "loaded" | "done";
  /** Whether its target was emptied for it and onLoadStart told, as its answer began to come. */
  started: boolean;
  /**
   * Whether an onLoadStart listener asked its target for a member it has
   * not, a method of MovieClip's for one: its prototype stays that of what
   * it showed before, whatever comes (Flash Player 32).
   */
  settled: boolean;
  /** The bytes told of as they came: onLoadProgress' and the target's getBytesLoaded. */
  told: number;
}

/** What a load brought, its blocks compiled where it is a SWF. */
type Arrived =
  | Exclude<Arrival, { type: "swf" }>
  | (Extract<Arrival, { type: "swf" }> & { blocks: avm1.Blocks; imports: Gathered[] });

/** What a load replaced or cancelled before it was read brings: nothing it reads. */
const SKIPPED: Arrived = { type: "failed", status: 0 };

/** The longest a load waits for the one asked before it, in ms, to arrive in their order. */
const ORDER_WAIT = 2000;

/** `previous` settled, or `ms` passed, whichever comes first. */
function within(previous: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([previous, passed]).finally(() => clearTimeout(timer));
}

const samePath = (a: NamePath, b: NamePath) =>
  a.level === b.level &&
  a.names.length === b.names.length &&
  a.names.every((name, i) => name === b.names[i]);

/** What a clip unloaded, waiting for a load or in error shows: no frames, which it never enters. */
const NO_FRAMES: Timeline = { ...EMPTY_TIMELINE, frameCount: 0 };

/**
 * An image's one frame, which its clip enters: a timeline of its own, as
 * EMPTY_TIMELINE is a clip's a script made empty, whose _currentframe is 0.
 */
const IMAGE_FRAME: Timeline = { ...EMPTY_TIMELINE };

/** loadMovie's and MovieClipLoader's loads, which the movie owns. */
export class MovieLoads {
  /** The loads asked, in order, until they are done with. */
  private movieLoads: MovieLoad[] = [];
  /**
   * The last load's arrival, nothing, into each clip and by each
   * MovieClipLoader, which the next one's waits for: they arrive in the
   * order asked.
   */
  private readonly arrivals = new WeakMap<object, Promise<void>>();
  /**
   * Where the clips were that scripts asked to unload, or to load into,
   * since actionsRan last ran, in order and once for each time asked.
   */
  private unloads: { path: NamePath; load: boolean }[] = [];
  /** Where the loads asked since then go. */
  private asked: Destination[] = [];

  constructor(
    private readonly movie: Avm1,
    private readonly decodeImage: ImageDecode | null,
    private readonly jpegXr: JpegXrThreads,
  ) {}

  /**
   * loadMovie and loadMovieNum: the SWF or image at `url` into a clip, or
   * into a level, which the load makes where there is none; an empty URL
   * unloads what is there, but for a clip where the main movie is up to
   * SWF 5, which loads the URL's directory as any relative URL (Flash Player
   * 32, whatever the asking SWF's version). A movie an AS3 Loader holds has
   * no levels, and Flash Player 32 loads nothing into one there, nor into
   * its root, nor unloads it.
   */
  loadMovie(into: DisplayObject | number, url: string, form: avm1.UrlForm | null): void {
    if (this.movie.hosted && (typeof into === "number" || into === this.movie.root)) {
      return;
    }

    if (typeof into === "number") {
      const level = this.movie.levels.level(into);
      if (url !== "") {
        this.startLoad(level ?? this.movie.levels.levelToLoad(into), url, form, null);
      } else if (level !== null) {
        this.unloadMovie(level);
      }
    } else if (into instanceof MovieClip) {
      const directory = this.movie.version < 6 && this.movie.levels.levelOf(into) === null;
      if (url !== "" || directory) {
        this.startLoad(into, url, form, null);
      } else {
        this.unloadMovie(into);
      }
    }
  }

  /**
   * loadVariables and loadVariablesNum: the variables at `url` set on
   * `clip`, or on what is at its path by then, between frames, then a
   * clip's onData and its data event, as Ruffle's load_form_into_object
   * has them. A main SWF up to 5 reads the text as Windows-1252, a later
   * one as XML's and LoadVars' loads do; from 6 it asks nothing for an
   * empty URL, but into a level (Flash Player 32).
   */
  loadVariables(clip: DisplayObject, url: string, form: avm1.UrlForm | null): void {
    const { movie } = this;
    // Nothing loads into the root of a movie an AS3 Loader holds (Flash Player 32).
    if (movie.hosted && clip === movie.root) {
      return;
    }

    if (url === "" && movie.version > 5 && movie.levels.levelOf(clip) === null) {
      return;
    }

    const request =
      form === null
        ? { url, method: "GET" as const, headers: [], body: null }
        : formRequest(url, form.method, form.vars);
    const to = this.destination(clip);
    movie.net.fetch(request, (result) => {
      const into = this.find(to);
      const face = into?.avm1 ?? null;
      if (result.bytes === null || into === null || face === null) {
        return;
      }

      const v = movie.version;
      const text =
        v <= 5 && !movie.hosted
          ? textFor(windows1252Decoder().decode(untilZero(result.bytes)), v)
          : loadedText(result.bytes, v, movie.hosted);
      for (const [name, value] of parseForm(text, v)) {
        avm1.set(face, name, value, v);
      }

      if (into instanceof MovieClip) {
        if (movie.handlers.has(into, ON_DATA)) {
          movie.queue.enqueue(NORMAL, new Queued(METHOD, into, null, 0, 0, false, "onData"));
        }

        movie.events.dispatch(into, ClipEvent.data, false);
      }
    });
  }

  /**
   * MovieClipLoader.loadClip: the SWF or image at `url` into `target`,
   * `loader`'s listeners told of it; false for a target that is no clip. An
   * empty URL unloads it, which tells them nothing (Flash Player 32).
   */
  loadClip(loader: avm1.Avm1Object, target: DisplayObject, url: string): boolean {
    if (!(target instanceof MovieClip)) {
      return false;
    }

    if (url === "") {
      this.unloadMovie(target);
      return true;
    }

    this.startLoad(target, url, null, loader);
    return true;
  }

  /**
   * A load into `target` asked: the request goes now, and what it brings,
   * read and its code compiled, arrives between frames, each load in the
   * order asked, as Ruffle's test runner has them arrive; one whose answer
   * is slow to come holds those after it a while at most.
   */
  private startLoad(
    target: MovieClip,
    url: string,
    form: avm1.UrlForm | null,
    loader: avm1.Avm1Object | null,
  ): void {
    const to = this.destination(target);
    // What the clip shows unloads as an unload's does, long before the answer, but a level's
    // stays until the answer begins (Flash Player 32, whatever the SWF's version).
    if (this.movie.levels.levelOf(target) === null) {
      this.unloads.push({ path: to.path, load: true });
    }

    // A load into a clip that another is under way into replaces it, which tells nothing.
    for (const earlier of this.movieLoads) {
      if (earlier.status === "pending" && this.into(earlier, target, to.path)) {
        earlier.status = "done";
      }
    }

    const request =
      form === null
        ? { url, method: "GET" as const, headers: [], body: null }
        : formRequest(url, form.method, form.vars);
    const load: MovieLoad = {
      to,
      target,
      loader,
      url: this.movie.net.resolve(url),
      status: "pending",
      started: false,
      settled: false,
      told: 0,
    };
    this.movieLoads.push(load);
    const arrival = this.movie.net
      .request(request, "content", undefined, this.piecesFor(load))
      .then(async (result): Promise<Arrived> => {
        // One replaced or cancelled meanwhile is not read, nor its code compiled.
        if (load.status !== "pending") {
          return SKIPPED;
        }

        // What came is the final URL's: a redirect to another origin must not pass as the one asked for.
        if (result.url) {
          load.url = result.url;
        }

        const { rootVersion, deviceFonts } = this.movie;
        const a = await arrive(result, this.decodeImage, this.jpegXr, rootVersion, deviceFonts);
        if (a.type !== "swf") {
          return a;
        }

        if (load.status !== "pending") {
          return SKIPPED;
        }

        // Its sounds' device opens as it arrives, before the frame that shows it.
        warmAudioFor(this.movie.audio, a.library);
        // What it imports is in before its first frame, which may place it.
        const [blocks, imports] = await Promise.all([
          this.movie.code.compile(a.swf, a.library.actions ?? null),
          this.movie.imports.gather(a.swf, load.url),
        ]);
        return { ...a, blocks, imports };
      })
      .catch((error): Arrived => ({ type: "unknown", status: 0, why: String(error) }));
    // After the loads asked before it into the same clip or by the same loader, which
    // are kept by what they settle to, nothing, not by what they brought.
    const keys: object[] = loader === null ? [target] : [target, loader];
    const previous = Promise.all(keys.map((key) => this.arrivals.get(key)));
    const ordered = within(previous, ORDER_WAIT).then(() => arrival);
    const settled = ordered.then(() => {});
    for (const key of keys) {
      this.arrivals.set(key, settled);
    }

    this.movie.net.after(ordered, (arrived) => this.arrived(load, arrived));
  }

  /**
   * What a load hears as its answer comes, in a frame after each word
   * (net.request): its target taken by it (begin) and onLoadStart as it
   * begins, then onLoadProgress at each piece, the target's
   * getBytesLoaded growing with it, as Flash's (adl, a server sending a
   * piece every 100 ms: onLoadStart as the answer begins, onLoadProgress
   * at each piece of 2 or 4 KB with the bytes so far and the SWF's length
   * as its header tells it, then onLoadComplete once all came, onLoadInit
   * the frame after). A compressed SWF's bytes are those of what it
   * decompresses to (Flash Player 32), told here in proportion, as it is
   * decompressed once all came. The end is not told here but as the movie
   * takes its clip (arrived): Flash reads a movie's frames as its bytes
   * come, so that a clip of all its bytes has all its frames, and a
   * preloader may count on it, while here they are read and its images
   * decoded frames later. Only the first load into its clip and by its
   * loader is told as it comes: those after it arrive in their order, told
   * all at once.
   */
  private piecesFor(load: MovieLoad): Pieces {
    // A SWF tells its length, decompressed, in its header, which Flash gives as the total,
    // whether the response told one or not.
    const header = new Uint8Array(8);
    let length = 0;
    let compressed = false;
    return {
      open: () => {
        if (this.first(load) && this.aim(load)) {
          this.begin(load);
        }
      },
      data: (chunk, loaded, total, last) => {
        const before = loaded - chunk.length;
        if (before < header.length) {
          header.set(chunk.subarray(0, header.length - before), before);
          if (loaded >= header.length && isSwf(header)) {
            const swf = readSwfHeader(header);
            length = swf.fileLength;
            compressed = swf.compression !== "none";
          }
        }

        if (last) {
          return;
        }

        const read = compressed && total > 0 ? Math.floor((loaded / total) * length) : loaded;
        this.progressed(load, read, length || total);
      },
    };
  }

  /** Where a load asked into `d` now goes. */
  private destination(d: DisplayObject): Destination {
    const to = { path: this.pathOf(d), lost: false };
    this.asked.push(to);
    return to;
  }

  /** What a load for `to` whose answer comes now goes into, null for nothing. */
  private find(to: Destination): DisplayObject | null {
    return to.lost ? null : this.at(to.path);
  }

  private pathOf(d: DisplayObject): NamePath {
    return namePathOf(d, (o) => this.movie.levels.levelOf(o));
  }

  /** What is at `path` now: a clip removed, but kept its frame for unload handlers, is passed by. */
  private at(path: NamePath): DisplayObject | null {
    return atNamePath(
      path,
      (n) => this.movie.levels.level(n),
      this.movie.version > 6,
      (child) => !nativeOf(child)?.pending,
    );
  }

  /** Whether `load` goes into `d`, whose path is `path`: that is by its path until its answer begins. */
  private into(load: MovieLoad, d: MovieClip, path: NamePath): boolean {
    return load.started ? load.target === d : samePath(load.to.path, path);
  }

  /** `load`'s answer begins: its target is found, or it is done with, no listener told. */
  private aim(load: MovieLoad): boolean {
    const d = this.find(load.to);
    if (!(d instanceof MovieClip)) {
      load.status = "done";
      return false;
    }

    load.target = d;
    return true;
  }

  /** Whether no load asked before `load` into its clip, or by its loader, is still under way. */
  private first(load: MovieLoad): boolean {
    for (const earlier of this.movieLoads) {
      if (earlier === load) {
        return true;
      }

      if (
        earlier.status === "pending" &&
        (earlier.target === load.target || (load.loader !== null && earlier.loader === load.loader))
      ) {
        return false;
      }
    }

    return false;
  }

  /**
   * More of a load's bytes came, `loaded` of `total`, 0 for a total not
   * known: the target's bytes, and onLoadProgress. All of them is not told
   * until the movie is there.
   */
  private progressed(load: MovieLoad, loaded: number, total: number): void {
    const target = load.target;
    if (!load.started || load.status !== "pending" || this.movie.removed(target)) {
      return;
    }

    if (loaded <= load.told || (total > 0 && loaded >= total)) {
      return;
    }

    const swf = this.movie.swfOf(target);
    swf.loading = { loaded, total: total || -1 };
    load.told = loaded;
    this.tell(load, "onLoadProgress", [target.avm1 ?? undefined, loaded, total]);
  }

  /**
   * A load's answer began: what its clip got while it waited goes, or what
   * a level showed until now, with an unload event again; it is the load's,
   * by its URL, still of no frames and of -1 bytes until some come; and
   * onLoadStart, but for one that failed (Flash Player 32 and adl, over
   * HTTP). Where all of it `arrived` already, onLoadStart finds the stage as
   * that has it (`came`). False where the load went no further: its clip was
   * removed, or a listener ended it.
   */
  private begin(load: MovieLoad, arrived: Arrived | null = null): boolean {
    const target = load.target;
    // A load gives its clip to scripts, listeners or none: references keep the path it has now.
    const face = give(target) ?? undefined;
    // The unloads asked of it between frames come first, those of others wait for the frame's end.
    const its = this.unloads.filter(({ path }) => this.at(path) === target);
    this.unloads = this.unloads.filter((asked) => !its.includes(asked));
    for (const asked of its) {
      this.unloaded(target, asked.load);
    }

    if (load.status !== "pending" || this.movie.removed(target)) {
      return false;
    }

    load.started = true;
    const { version, late } = this.movie.swfOf(target);
    if (!this.movie.contents.empty(target)) {
      return false;
    }

    const loading = new Avm1Swf(null, null, version, load.url, 0);
    loading.late = late;
    loading.loading = { loaded: 0, total: -1 };
    this.movie.contents.fill(target, loading, NO_FRAMES);
    if (arrived) {
      this.came(target, arrived);
    }

    if (arrived?.type !== "failed") {
      const native = nativeOf(target);
      const tell = () => this.tell(load, "onLoadStart", [face]);
      if (native === null) {
        tell();
      } else {
        load.settled = misses(native, tell);
      }
    }

    if (load.status !== "pending" || this.movie.removed(target)) {
      load.status = "done";
      return false;
    }

    return true;
  }

  /**
   * A load's bytes arrived, between frames: begun, where it was not as
   * they came (begin); then the SWF or image takes its place, or an empty
   * one where the bytes are neither, with onLoadProgress of all its bytes
   * and onLoadComplete, or onLoadError alone where nothing came. A clip
   * removed meanwhile takes nothing, and nothing is told; one a listener
   * removes or unloads is told no more.
   */
  private arrived(load: MovieLoad, arrived: Arrived): void {
    if (!load.started && !this.aim(load)) {
      return;
    }

    const target = load.target;
    const face = give(target) ?? undefined;
    const over = () => load.status !== "pending" || this.movie.removed(target);
    // Told, and whether the load goes on.
    const told = (name: string, args: Value[]) => {
      this.tell(load, name, args);
      return !over();
    };
    if (over()) {
      // One an unload cancelled still starts, and no more (the corpus's load_cancel_*).
      if (load.status === "cancelled" && !load.started && !this.movie.removed(target)) {
        this.tell(load, "onLoadStart", [face]);
      }

      load.status = "done";
      return;
    }

    if (load.started) {
      this.came(target, arrived);
    } else if (!this.begin(load, arrived)) {
      load.status = "done";
      return;
    }

    // Flash's error state: no frames, none loaded, no version, and -1 bytes (the corpus's
    // movieclip_state_values).
    const error = () => this.movie.contents.fill(target, this.standIn(load, -1), NO_FRAMES);
    let going = true;
    switch (arrived.type) {
      case "failed":
        error();
        load.status = "done";
        this.movie.warn(loadWarning(load.url, noAnswer(arrived.status)));
        this.tell(load, "onLoadError", [face, "URLNotFound", arrived.status]);
        return;
      case "unknown":
        error();
        this.movie.warn(loadWarning(load.url, arrived.why));
        going = told("onLoadProgress", [face, 0, 0]);
        break;
      case "image": {
        // An image is a movie of no version, its one frame the image at depth 1.
        const swf = this.standIn(load, arrived.size);
        this.movie.contents.fill(target, swf, IMAGE_FRAME);
        if (arrived.pixels !== null) {
          swf.frameSize = frameOf(arrived.pixels);
          target.placeAtDepth(new BitmapObject(BitmapStore.of(arrived.pixels)), 1);
        } else {
          this.movie.warn(loadWarning(load.url, "its image cannot be decoded"));
        }

        going = told("onLoadProgress", [face, arrived.size, arrived.size]);
        break;
      }
      case "swf": {
        const { swf: file, library, size } = arrived;
        const cut = cutWarning(load.url, file);
        if (cut !== null) {
          this.movie.warn(cut);
        }

        const length = file.header.fileLength;
        const swf = new Avm1Swf(
          library,
          library.actions ?? null,
          file.header.version,
          load.url,
          length,
          size,
        );
        swf.blocks = arrived.blocks;
        this.movie.external.ownCode(swf);
        this.movie.adopt(swf);
        readRootFrames(file, swf);
        this.movie.contents.fill(target, swf);
        if (!load.settled) {
          this.movie.contents.givePrototype(target, swf);
        }

        // Given what it imports once it has its clip, which their #initclip runs on.
        this.movie.installImports(library, arrived.imports, target);
        // A level's new root has the player's version, as the main timeline has, then the URL's
        // query as its variables, as a movie's parameters.
        if (face !== undefined) {
          if (this.movie.levels.levelOf(target) !== null) {
            this.movie.defineVersion(face);
          }

          for (const [name, value] of queryVariables(load.url)) {
            face.define(name, textFor(value, swf.version), 0);
          }
        }

        // Ruffle tells a load into level 0 twice, which none of its pieces told of.
        going =
          (target !== this.movie.root ||
            load.told > 0 ||
            told("onLoadProgress", [face, length, length])) &&
          told("onLoadProgress", [face, length, length]);
        break;
      }
    }

    if (!going) {
      load.status = "done";
      return;
    }

    load.status = "loaded";
    this.tell(load, "onLoadComplete", [face, arrived.status]);
    // No onLoadInit for one a listener removed or unloaded.
    if (this.movie.removed(target)) {
      load.status = "done";
    }
  }

  /** The SWF or the image that `arrived` takes the place of what `target` showed: the stage may be its. */
  private came(target: MovieClip, arrived: Arrived): void {
    const main = target === this.movie.root;
    if (arrived.type === "swf") {
      this.movie.loadCame?.(arrived.swf.frameSize, arrived.swf, main);
    } else if (arrived.type === "image" && arrived.pixels !== null) {
      this.movie.loadCame?.(frameOf(arrived.pixels), null, main);
    }
  }

  /** What a load that brought no SWF shows, of `length` bytes, with the builtins of what was there before it. */
  private standIn(load: MovieLoad, length: number): Avm1Swf {
    const swf = new Avm1Swf(null, null, 0, load.url, length);
    swf.late = this.movie.swfOf(load.target).late;
    return swf;
  }

  /**
   * `load`'s loader's listeners told `name`, through its broadcastMessage,
   * as a script would call it.
   */
  private tell(load: MovieLoad, name: string, args: Value[]): void {
    if (load.loader !== null && !this.movie.halted) {
      // A class of SWF 7, its broadcaster hidden below (globals/MovieClipLoader.ts).
      const version = Math.max(avm1.broadcastVersion(this.movie.version), 7);
      this.movie.callbacks.broadcast(load.loader, name, args, version);
    }
  }

  /**
   * Each load that has arrived done with: one that loaded has its
   * loader's onLoadInit queued, once the frame's actions of what it
   * loaded have run, with those their gotos queued, the latest load's
   * first (Ruffle's movie_clip_on_load); none where those have removed its
   * clip, one kept for its unload handler too, whatever they made in its
   * place (Flash Player 32).
   */
  loadsInitialized(): void {
    for (let i = this.movieLoads.length - 1; i >= 0; i--) {
      const load = this.movieLoads[i];
      if (load.status === "pending") {
        continue;
      }

      this.movieLoads.splice(i, 1);
      const { target } = load;
      const gone = this.movie.removed(target) || nativeOf(target)?.pending;
      if (load.status === "loaded" && load.loader !== null && !gone) {
        this.movie.queue.enqueue(
          NORMAL,
          new Queued(CALL, this.movie.root, null, 0, 0, false, "broadcastMessage", load.loader, [
            "onLoadInit",
            target.avm1 ?? undefined,
          ]),
        );
      }
    }
  }

  /**
   * unloadMovie: what `d` shows unloaded as the frame's actions end, or for
   * one a timer, a key or a listener asks for between frames, as the next
   * frame's do or the pointer's next button event's, if that is first
   * (Flash Player 32): the code after it still finds all there. What goes
   * then is what is at `d`'s path of now, `d` or another, and a load into it
   * whose answer began by then (`unloaded`): what came of it until then is
   * told, all of it where it came at once, onLoadInit too. One still waiting
   * for its answer goes on, but a file's answer begins as it is asked for:
   * that load tells of its start as it arrives, and no more (Flash Player 32
   * from HTTP and from a file).
   */
  unloadMovie(d: DisplayObject): void {
    if (!(d instanceof MovieClip)) {
      return;
    }

    const path = this.pathOf(d);
    for (const load of this.movieLoads) {
      if (
        load.status === "pending" &&
        !load.started &&
        !/^https?:/i.test(load.url) &&
        this.into(load, d, path)
      ) {
        load.status = "cancelled";
      }
    }

    this.unloads.push({ path, load: false });
  }

  /**
   * A frame's actions have run, or a button event's: a load they asked is
   * lost where nothing is at its clip's path by now, and the clips now
   * where they asked to unload one, or to load into one, are emptied, in
   * order.
   */
  actionsRan(): void {
    for (const to of this.asked) {
      to.lost = this.at(to.path) === null;
    }

    this.asked.length = 0;
    if (this.unloads.length === 0) {
      return;
    }

    // One that their unload events ask for waits for the next frame.
    const asked = this.unloads;
    this.unloads = [];
    for (const { path, load } of asked) {
      const d = this.at(path);
      if (d instanceof MovieClip) {
        this.unloaded(d, load);
      }
    }
  }

  /**
   * `d` unloaded: its children's unload events, then its own, which still
   * find all there, and then it left empty, as an empty movie of its
   * parent's SWF. Its builtins, and those of what a script makes in it, are
   * its parent's SWF's, but for `load`, one unloaded for a load into it,
   * those of what it showed until the load fills it (Flash Player 32).
   */
  private unloaded(d: MovieClip, load: boolean): void {
    // A movie an AS3 Loader holds keeps its root, as Flash Player 32 keeps it.
    if (this.movie.removed(d) || (this.movie.hosted && d === this.movie.root)) {
      return;
    }

    for (const load of this.movieLoads) {
      if (load.status === "pending" && load.started && load.target === d) {
        load.status = "done";
      }
    }

    const parent = this.movie.levels.levelOf(d) !== null ? null : d.parent;
    const swf = parent === null ? this.movie.swfOf(d) : this.movie.swfOf(parent);
    const unloading = this.movie.swfOf(d);
    if (!this.movie.contents.empty(d)) {
      return;
    }

    // The movie it played goes with it, and what codegen keeps of it: compiling its units again
    // copies it in again.
    if (unloading.root === d) {
      this.movie.code.release(unloading);
    }

    const emptied = new Avm1Swf(null, null, swf.version, parent === null ? "" : swf.url, 0);
    emptied.late = load ? unloading.late : swf.late;
    // Its parent's names still name what attachMovie places in it.
    if (parent !== null) {
      emptied.movie = swf;
    }

    this.movie.contents.fill(
      d,
      emptied,
      NO_FRAMES,
      load ? undefined : (parent?.library ?? undefined),
    );
    this.movie.contents.givePrototype(d, emptied);
  }
}
