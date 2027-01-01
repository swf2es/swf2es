// A player's AVM1: the movie a main AVM1 SWF plays as, or one an AS3 Loader
// loaded (docs/avm1.md, "The player's parts"). Avm1 puts its parts together
// and is what the rest of the player, the hosts and the builtins are given.
// Each part is in a file of its own, about one thing, and is the only one
// that writes its state. What stays here is what they share: the main SWF
// and the SWF each clip is of, the sets of builtins, an activation of code,
// whether an object is off the display list, and the movie's start and end.

import type { Codegen } from "@swf2es/codegen";
import { isAs3, type Rect, type Swf } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import type { BitmapStore } from "../bitmap/bitmap.js";
import { decodeAtUse, imageDecoder } from "../bitmap/images.js";
import { JpegXrThreads } from "../bitmap/jpegxr.js";
import { symbolStore } from "../bitmap/symbol-stores.js";
import {
  BitmapObject,
  Container,
  type DisplayObject,
  MovieClip,
  parentage,
  type TextObject,
  takeScrolls,
} from "../display/display.js";
import type { Library } from "../display/timeline.js";
import { browserFileHost, type FileHost } from "../files.js";
import {
  browserClipboard,
  type ClipboardHost,
  type Drawer,
  defaultStorage,
  type FullScreenHost,
  type PlatformCapabilities,
  platformCapabilities,
  type ScreenCapabilities,
  type SharedObjectStorage,
  screenCapabilities,
} from "../hosts.js";
import type { Keyboard } from "../input/keyboard.js";
import { LocalConnections } from "../localconnection.js";
import { type AudioHost, browserAudioHost } from "../media/audio.js";
import { browserCodecs, type MediaCodecs } from "../media/codecs.js";
import {
  pacer,
  type SoundHost,
  stopMoviesSounds,
  stopTimelineSounds,
  timelineSoundsOf,
} from "../media/sounds.js";
import type { DeviceFontProvider } from "../text/device-fonts.js";
import { queryVariables } from "../urls.js";
import { type BindingHost, VariableBindings } from "./bindings.js";
import { Builtins } from "./builtins.js";
import { Callbacks } from "./callbacks.js";
import { Avm1Capture } from "./capture.js";
import { ClipNative, type Movie, nativeOf, type ShownOn, targetOf } from "./clip-native.js";
import { ScriptClips } from "./clips.js";
import { Avm1Code } from "./code.js";
import { Contents } from "./contents.js";
import { DEPTH_BIAS } from "./depths.js";
import { Events } from "./events.js";
import { ExternalCalls } from "./external.js";
import { Faces } from "./faces.js";
import { type FocusHost, FocusTracker } from "./focus.js";
import { Frames } from "./frame.js";
import type { BitmapHost } from "./globals/BitmapData.js";
import { Remoting } from "./globals/NetConnection.js";
import { Avm1Printing } from "./globals/PrintJob.js";
import type { FocusState } from "./globals/Selection.js";
import { OpenObjects } from "./globals/SharedObject.js";
import type { StageHost } from "./globals/Stage.js";
import type { SystemSettings } from "./globals/System.js";
import type { TextSettings } from "./globals/TextRenderer.js";
import { documentText } from "./globals/XML.js";
import type { Thrown } from "./globals/XMLNode.js";
import { ClipHandlers } from "./handlers.js";
import { hostOf, reachesPage } from "./host.js";
import { ImportLinks } from "./import-links.js";
import { Avm1Imports, type Gathered } from "./imports.js";
import { Avm1Input } from "./input.js";
import { Levels } from "./levels.js";
import { MovieLoads } from "./loads.js";
import { LocalMessages } from "./local-messages.js";
import { MainStage } from "./main-stage.js";
import { type MenuSpot, menuFor, type ShownMenu } from "./menu.js";
import { Avm1Net, textFor } from "./net.js";
import type { Avm1Options, Drawing } from "./options.js";
import { PlayingClips } from "./playing-clips.js";
import type { StageQuality } from "./quality.js";
import { ActionQueue } from "./queue.js";
import { Removals } from "./removals.js";
import { repeatable } from "./repeat.js";
import { Avm1Sounds } from "./sound.js";
import { Avm1Streams } from "./streams.js";
import { Avm1Swf, readRootFrames } from "./swf.js";
import { TextFields } from "./text-fields.js";
import { Timelines } from "./timelines.js";
import { defaultClock, Timers } from "./timers.js";

type Value = avm1.Value;

/** An AVM1 movie: its SWFs, its parts and what they are given. */
export class Avm1 implements Movie, FocusState, BitmapHost, BindingHost {
  readonly rt = new avm1.Runtime();
  /**
   * Its sets of builtins (builtins.ts), that of the SWFs from version 7
   * first, whose listeners the player tells first (Flash Player 32).
   */
  readonly sets: Builtins[] = [];
  private readonly host: avm1.Host;
  /** The operand stack, which every activation of a frame's actions shares. */
  readonly st: avm1.Value[] = [];
  readonly onUncaught: (error: unknown) => void;
  readonly warn: (message: string) => void;

  /**
   * The main SWF, the one the player plays, and each SWF by its library,
   * loaded ones among them.
   */
  main = new Avm1Swf(null, null, 0, "", 0);
  private readonly swfs = new WeakMap<Library, Avm1Swf>();
  /** The blocks of its SWFs. */
  readonly code: Avm1Code;
  private movieRoot: MovieClip | null = null;
  /** Whether this plays the main movie, not an AVM1Movie an AS3 Loader loaded, which has no `$version`. */
  private standalone = true;
  private swfVersion = 0;
  private swfLength = 0;
  /** The version of the root SWF, this movie's own or that of the AS3 one it plays in (Library.rootVersion). */
  rootVersion = 0;
  /** The rate its frames are to be played at: its SWF's own, but where a host holds another. */
  frameRate = 24;
  /** The rate of the stream that paces the player (media/sounds.ts, pacer); null while none does. */
  private pacedRate: number | null = null;
  readonly url: string;
  /** The page's flashvars for the main SWF's root. */
  private readonly parameters: Readonly<Record<string, string>>;
  /** The SWFs its movies import from, each fetched and read once. */
  readonly imports: Avm1Imports;
  /** What gives them to the movies. */
  private readonly importLinks = new ImportLinks(this);

  /** The AVM1 objects of its display list. */
  readonly faces = new Faces(this);
  readonly fields = new TextFields(this);
  /** Its levels, the main SWF's root level 0. */
  readonly levels = new Levels(this);
  /** What loads have put in its clips. */
  readonly contents = new Contents(this);
  /**
   * The SWF each shows, for swfOf alone: a pointer move asks it of every
   * clip, where the call to `contents.of` was measured.
   */
  private readonly filled: Pick<WeakMap<MovieClip, Avm1Swf>, "get"> = this.contents.shown;
  /** The clips that play. */
  readonly clips = new PlayingClips(this);
  /** What scripts make, duplicate and remove on the display list. */
  readonly scriptClips = new ScriptClips(this);
  /** What leaves the display list. */
  readonly removals = new Removals(this);
  private readonly timelines = new Timelines(this);
  /** The text fields bound to variables. */
  readonly bindings = new VariableBindings(this);
  /** The clips whose scrollRect was set since the stage last rendered, which it takes effect at. */
  readonly scrollsSet: Set<DisplayObject>;

  /** What plays its frames. */
  readonly frames = new Frames(this);
  /** Whether the module is loaded: until it is, the first frame's actions wait in the queue. */
  loaded = false;
  /** Whether the SWF has stopped for good at what Flash cannot read: nothing plays or runs after. */
  private ended = false;
  /** Nothing of it is left, its LocalConnections closed. */
  destroyed = false;
  /** What the clips queue as they enter frames and events come to them. */
  readonly events = new Events(this);
  /** Which event handlers the clips and buttons have. */
  readonly handlers = new ClipHandlers(this);
  /** What the frame, events and scripts queue, and what runs it. */
  readonly queue = new ActionQueue(this);
  /** The callbacks the player makes itself. */
  readonly callbacks = new Callbacks(this);
  /** The player's clock, the scripts' timeout and setInterval's timers. */
  readonly timers: Timers;

  /** loadMovie's and MovieClipLoader's loads, until they are done with. */
  readonly loads: MovieLoads;
  /** Whether its SWFs' images are decoded at their first use (images.ts' decodeAtUse). */
  readonly imagesAtUse: boolean;
  /** What XML, LoadVars, loadVariables and XMLSocket ask of the network, and its answers for the next frame. */
  readonly net: Avm1Net;
  /** The page's ExternalInterface, and which SWFs call it and fscommand. */
  readonly external: ExternalCalls;
  readonly localConnections: LocalConnections;
  /** What its LocalConnections send and take. */
  readonly localMessages: LocalMessages;
  /** NetConnection's connections, whose calls go at each frame's end. */
  readonly remoting = new Remoting(this);
  /** Its NetStreams. */
  readonly streams = new Avm1Streams(this);
  readonly storage: SharedObjectStorage;
  /** The SharedObjects its scripts have open. */
  readonly sharedObjects = new OpenObjects(this);
  readonly fileHost: FileHost | null;
  readonly fileLifetime = new AbortController();

  /** The stage it plays on, which each set's Stage tells of, once the SWF is attached. */
  private stage: StageHost | null = null;
  /** That of a movie that plays by itself, for the host to lay out. */
  mainStage: MainStage | null = null;
  /**
   * Told of each SWF or image a load brought, as it takes its clip's place:
   * its frame in twips, the SWF, null for an image, and whether the place is
   * the main one's, level 0. The player's, for a movie that plays by itself.
   */
  loadCame: ((frame: Rect, swf: Swf | null, main: boolean) => void) | null = null;
  /** What keeps the stage's quality: the AS3 player that loaded the movie, or the movie's own. */
  private readonly stageQuality: StageQuality;
  private readonly sharedStage: ShownOn | null;
  private readonly drawing: Drawing;
  /** The keys, the pointer's buttons and Key's and Mouse's listeners. */
  readonly input = new Avm1Input(this);
  /** The pointer, where the host gives one: what drags a clip, and shows or hides itself. */
  pointer: {
    startDrag(d: DisplayObject, lockCenter: boolean, bounds: number[] | null): void;
    stopDrag(): void;
    updateCursor(): void;
    focusMoved(d: DisplayObject | null, now: boolean): void;
  } | null = null;
  /** Where the pointer last was, in the stage's coordinates (avm1/pointer.ts). */
  mouseX = 0;
  mouseY = 0;
  /** The screen's pixels to a stage pixel, as the host shows the stage; `_xmouse` is in them. */
  pixelRatio = 1;
  /** A dragged clip's `_droptarget`: what is under the pointer as it was last dragged. */
  readonly dropTargets = new WeakMap<DisplayObject, DisplayObject | null>();
  /** The focus, what Tab moves it through and Selection's listeners. */
  readonly focusTracker = new FocusTracker(this);
  /** The one focus of the AS3 host that loaded the movie, which its focus moves (input/avm1.ts). */
  focusHost: FocusHost | null = null;
  readonly printing = new Avm1Printing(this);

  readonly audio: AudioHost | null;
  readonly codecs: MediaCodecs | null;
  /** What the timeline's sounds, and Sound's, play by. */
  readonly sounds: SoundHost;
  /** Sound's side: its transforms, the sounds it decodes and those that ended. */
  readonly media: Avm1Sounds;
  readonly capture: Avm1Capture;
  readonly deviceFonts?: DeviceFontProvider;
  /** Where System.setClipboard and the context menu's entries copy to, and its Paste from. */
  readonly clipboard: ClipboardHost | null;
  private readonly fullScreenHost: FullScreenHost | null;

  /** What System.capabilities and `$version` report. */
  readonly platform: PlatformCapabilities;
  readonly screen: ScreenCapabilities;
  readonly debugger: boolean;
  /** System.security.sandboxType, as the host placed the SWF. */
  readonly sandboxType: string;
  /** What scripts set for all of it, on whichever set of builtins (Flash Player 32). */
  readonly settings: SystemSettings & TextSettings = {
    useCodepage: false,
    displayMode: "crt",
    maxLevel: 4,
  };
  focusRect = true;
  soundBufferTime = 5;
  newInvalidBounds = false;

  constructor(codegen: Codegen, options: Avm1Options = {}) {
    this.onUncaught = options.onUncaught ?? ((error) => console.error(error));
    this.warn = options.warn ?? ((message) => console.warn(message));
    this.fileHost = options.fileHost === undefined ? browserFileHost() : options.fileHost;
    this.url = options.url ?? "";
    this.platform = { ...platformCapabilities(), ...options.platform };
    this.screen = screenCapabilities(options.screenCapabilities);
    this.debugger = options.debugger ?? false;
    this.sandboxType = options.sandboxType ?? "remote";
    this.parameters = options.parameters ?? {};
    this.localConnections = options.localConnections ?? new LocalConnections();
    this.stageQuality = options.quality ?? { quality: "HIGH" };
    this.sharedStage = options.shownOn ?? null;
    // A Loader may attach a movie before its host has a renderer.
    this.drawing = options.drawing ?? { drawer: null, redraws: 0 };
    this.scrollsSet = options.scrolled ?? new Set();
    this.localMessages = new LocalMessages(this, options.deferLocal ?? null);
    this.storage = options.storage ?? defaultStorage();
    this.code = new Avm1Code(this, codegen, options.moduleCache ?? null);
    this.net = new Avm1Net(
      options.fetch ?? null,
      options.socket ?? null,
      options.base ?? this.url,
      (options.sendToUrl ?? true) && reachesPage(options),
      options.allowNetworking === "none",
      options.loadPolicyFile ?? null,
    );
    this.deviceFonts = options.deviceFonts;
    this.clipboard = options.clipboard === undefined ? browserClipboard() : options.clipboard;
    this.fullScreenHost = options.fullScreen ?? null;
    this.audio = options.audio === undefined ? browserAudioHost() : options.audio;
    this.codecs = options.codecs === undefined ? browserCodecs() : options.codecs;
    const decode = imageDecoder(options);
    this.imagesAtUse = decode === decodeAtUse;
    const jpegXr = new JpegXrThreads(options.decodeJpegXr ?? null);
    this.loads = new MovieLoads(this, decode, jpegXr);
    this.capture = new Avm1Capture(this, options.capture ?? null, options.captureSession);
    this.imports = new Avm1Imports(
      (url) => this.importLinks.read(url),
      this.net.base,
      decode,
      this.capture.session,
      this.deviceFonts,
      (bytes, list) => this.code.findModule(bytes, list),
      () => this.rootVersion,
    );
    this.external = new ExternalCalls(this, options.externalInterface ?? null);
    this.media = new Avm1Sounds(this, this.audio, options.mixer ?? null);
    this.sounds = this.media.sounds;
    this.timers = new Timers(
      this,
      options.realTime === undefined ? defaultClock() : options.realTime,
      options.hostClock ?? null,
    );
    repeatable(this, options);
    if (options.scriptTimeout !== undefined) {
      this.rt.scriptTimeout = options.scriptTimeout;
    }

    this.host = hostOf(this, options);
  }

  get version(): number {
    return this.swfVersion;
  }

  get length(): number {
    return this.swfLength;
  }

  /** Whether an AS3 Loader holds this movie, which then has no levels of its own but its root. */
  get hosted(): boolean {
    return !this.standalone;
  }

  get root(): MovieClip {
    return this.movieRoot as MovieClip;
  }

  get shownOn(): ShownOn {
    return this.sharedStage ?? { root: this.root, stage: this.root.parent };
  }

  /** The stage's quality, "LOW" to "BEST": an AS3 player's, which it shares with its loaded movies. */
  get quality(): string {
    return this.stageQuality.quality;
  }

  set quality(quality: string) {
    this.stageQuality.quality = quality;
  }

  /**
   * System.setClipboard: only while a user's event is handled, as AS3's,
   * though with no error. Flash Player 32's projector writes it whenever it
   * is asked to; its plug-in, on a page, needed the user since 10.
   */
  setClipboard(text: string): void {
    if (!this.printing.gesturing) {
      return;
    }

    // A host that throws must not take the key or press's handling with it.
    try {
      this.clipboard?.write({ text });
    } catch {
      // The system's clipboard keeps what it had.
    }
  }

  /** How often updateAfterEvent, or a key a button took, has had the stage drawn between frames. */
  get redraws(): number {
    return this.drawing.redraws;
  }

  redrawn(): void {
    this.drawing.redraws++;
  }

  /** The host's renderer for BitmapData.draw and printing. */
  get drawer(): Drawer | null {
    return this.drawing.drawer;
  }

  set drawer(value: Drawer | null) {
    this.drawing.drawer = value;
  }

  /** The builtins the main SWF has; null before it is attached. */
  get builtins(): Builtins | null {
    const { sets, main } = this;
    return sets.length === 1 ? sets[0] : (sets.find((set) => set.late === main.late) ?? null);
  }

  get realm(): avm1.Realm {
    return this.builtins?.realm ?? this.rt.realm;
  }

  /** The set of builtins of the SWFs from version 7, or of those up to 6, made as one first needs it. */
  private builtinsFor(late: boolean): Builtins {
    const made = this.sets.find((set) => set.late === late);
    if (made !== undefined) {
      return made;
    }

    const stage = this.stage as StageHost;
    if (this.sets.length === 0) {
      const first = new Builtins(this, this.rt.realm, late, this.swfVersion, stage);
      this.sets.push(first);
      return first;
    }

    // The handlers its own prototypes have are no news to the clips there are.
    const heard = avm1.hear(new avm1.HandlerNews());
    const set = new Builtins(this, new avm1.Realm(this.rt.shared), late, late ? 8 : 6, stage);
    avm1.hear(heard);
    if (late) {
      this.sets.unshift(set);
    } else {
      this.sets.push(set);
    }

    this.external.realmsChanged();
    return set;
  }

  /** The builtins the code and the clips of `swf` have. */
  builtinsOf(swf: Avm1Swf): Builtins {
    // One set is every SWF's: adopt makes the other before a SWF needs it.
    return this.sets.length === 1 ? this.sets[0] : this.builtinsFor(swf.late);
  }

  /**
   * Take the SWF's timelines, before the root enters its first frame: their
   * clips are made and play through this from now on. An AS3 Loader passes
   * false for `standalone`: its AVM1Movie has no main timeline's `$version`.
   */
  attach(
    swf: Swf,
    library: Library,
    root: MovieClip,
    size = swf.header.fileLength,
    frameRate = swf.frameRate,
    stage: StageHost | null = null,
    standalone = true,
  ): void {
    this.movieRoot = root;
    this.standalone = standalone;
    this.swfVersion = swf.header.version;
    this.rootVersion = library.rootVersion ?? swf.header.version;
    this.swfLength = swf.header.fileLength;
    this.frameRate = frameRate;
    this.levels.add(0, root);
    if (isAs3(swf) || !library.actions) {
      return;
    }

    root.avm1Root = true;
    const main = new Avm1Swf(
      library,
      library.actions,
      swf.header.version,
      this.url,
      swf.header.fileLength,
      size,
    );
    this.main = main;
    main.root = root;
    readRootFrames(swf, main);

    if (stage === null) {
      const { xMin, xMax, yMin, yMax } = swf.frameSize;
      this.mainStage = new MainStage(
        Math.round((xMax - xMin) / 20),
        Math.round((yMax - yMin) / 20),
        () => this.stageResized(),
        this.fullScreenHost,
        (fullScreen) => this.fullScreenChanged(fullScreen),
      );
    }

    this.stage = stage ?? this.mainStage;
    this.adopt(main);
    this.faces.made(root);
    const face = root.avm1;
    if (face !== null) {
      this.defineVersion(face);
      // Its parameters, as Flash defines them before the first frame's actions run.
      const parameters = new Map(queryVariables(this.url));
      for (const [name, value] of Object.entries(this.parameters)) {
        parameters.set(name, String(value));
      }

      for (const [name, value] of parameters) {
        face.define(name, textFor(value, this.swfVersion), 0);
      }
    }
  }

  /** Level 0 shows `swf` now, the main one, whose version and size the movie gives. */
  replaceMain(swf: Avm1Swf): void {
    this.main = swf;
    if (swf.library !== null) {
      this.swfVersion = swf.version;
      this.swfLength = swf.length;
    }

    this.external.realmsChanged();
  }

  /**
   * `$version` on a level's root, as Flash defines it on the main timeline
   * and on each SWF a load puts in a level, before its first frame's
   * actions; not on an AVM1Movie loaded by AS3.
   */
  defineVersion(face: avm1.Avm1Object): void {
    if (this.standalone) {
      face.define("$version", this.platform.version, 0);
    }
  }

  /** A SWF's timelines told to this: their clips are made and play through it from now on. */
  adopt(swf: Avm1Swf): void {
    const library = swf.library;
    if (library === null) {
      return;
    }

    this.swfs.set(library, swf);
    this.builtinsFor(swf.late);
    const { events, faces } = this;
    library.avm1 = {
      legacyHtmlFontCap: this.standalone && swf.version < 12,
      placing: faces.placing(swf),
      made: (display) => faces.made(display),
      entered: (clip, frame) => events.entered(clip, frame),
      skipped: (clip, first, last) => events.skipped(clip, first, last),
      actions: (clip, tag) => events.queueTag(clip, tag),
      occupied: (depth) => this.host.trace(`Warning: Failed to place object at depth ${depth}.`),
      rewound: (display, places, place) => faces.rewound(display, places, place),
      keeps: (display) => this.removals.keeps(display),
    };
    library.removing = (display) => this.removals.removing(display);
    const sounds = timelineSoundsOf(this.sounds);
    library.sounds = {
      ...sounds,
      removed: (display) => {
        sounds.removed(display);
        stopMoviesSounds(this.sounds, display);
      },
    };
  }

  /**
   * The SWF whose timeline `d` is in: its clip's, or the nearest clip's
   * above it; the main one's for none.
   */
  swfOf(d: DisplayObject | null): Avm1Swf {
    for (let o = d; o !== null; o = o.parent) {
      const filled = o instanceof MovieClip ? this.filled.get(o) : undefined;
      if (filled !== undefined) {
        return filled;
      }

      if (o instanceof Container && o.library !== null) {
        const swf = this.swfs.get(o.library);
        if (swf !== undefined) {
          return swf;
        }
      }
    }

    return this.main;
  }

  /**
   * The version that decides whether a clip's AS2 event methods run: the
   * SWF it shows (Ruffle's movie version), but where a load left an image,
   * the error state or nothing, which have none, the SWF that made it.
   */
  methodVersion(clip: DisplayObject): number {
    const shown = this.swfOf(clip);
    const made = nativeOf(clip)?.swf ?? null;
    return shown.library === null && made !== null ? made.version : shown.version;
  }

  /** The SWF `library` is of; undefined for one that is none of the movie's. */
  swfByLibrary(library: Library): Avm1Swf | undefined {
    return this.swfs.get(library);
  }

  /** The SWF of the code running now, by its clip; the main one's outside any. */
  currentSwf(): Avm1Swf {
    const base = this.rt.shared.current?.base as DisplayObject | undefined;
    return this.swfOf(base ?? null);
  }

  /**
   * The bytes of the SWF `d` is of that have come, and in all: its size, or
   * a load's so far, 0 where getBytesTotal gives -1 as none have.
   */
  progressOf(d: DisplayObject): [loaded: number, total: number] {
    const swf = this.swfOf(d);
    return swf.loading
      ? [swf.loading.loaded, Math.max(0, swf.loading.total)]
      : [swf.size, swf.size];
  }

  /**
   * The imports of a movie of this VM's, at `url`, fetched and given to it
   * before its first frame (installImports).
   */
  async importAssets(swf: Swf, library: Library, url: string, root: MovieClip): Promise<void> {
    this.installImports(library, await this.imports.gather(swf, url), root);
  }

  /**
   * What `library`'s SWF imports, gathered, given to it before its first
   * frame, and the #initclip of the SWFs it takes from queued on `root`,
   * its root clip (import-links.ts).
   */
  installImports(library: Library, gathered: Gathered[], root: MovieClip): void {
    this.importLinks.install(library, gathered, root);
  }

  /**
   * Prepare the SWF's lazy blocks, then run what the
   * first frame queued. An ActionScript 3 SWF's blocks are left, as Flash
   * runs none of them.
   */
  async load(swf: Swf): Promise<void> {
    const awaited = this.code.awaited(swf, this.main.list);
    if (awaited) {
      await awaited;
      if (this.destroyed) {
        return;
      }
    }

    this.startScripts(swf);
  }

  /** Start synchronously when an AS3 Loader delivers an AVM1 movie on the player thread. */
  startScripts(swf: Swf): void {
    // Prepared here, not by compile(), which would put a tick more between the
    // first frame and its actions than the timeline's sounds have.
    this.code.prepare(this.main, swf.bytes);

    this.loaded = true;
    if (this.halted) {
      return;
    }

    this.frames.first();
  }

  /** The rate its frames play at now: the stream's that paces them, or the stage's. */
  get playRate(): number {
    return this.pacedRate ?? this.frameRate;
  }

  /**
   * The rate of its next frame, once one's sounds have started and stopped:
   * a movie a Loader loaded has the player's, as told it.
   */
  get nextRate(): number {
    return this.media.loaded ? this.playRate : (pacer(this.sounds)?.rate ?? this.frameRate);
  }

  /** The next frame (frame.ts), at the stage's rate, or at `pacedRate` where a stream paces it. */
  tick(frameRate = this.frameRate, pacedRate: number | null = null): void {
    this.frameRate = frameRate;
    this.pacedRate = pacedRate;
    this.frames.tick();
  }

  /** The stage renders once a frame has run: the scroll rectangles set since take effect, as Flash's do. */
  render(): void {
    takeScrolls(this.scrollsSet);
  }

  /** Between frames: what the network answered is delivered, the streams go on, and the timers due by the real clock fire (frame.ts). */
  idle(): void {
    this.frames.idle();
  }

  /** Between frames: what the network has answered since is delivered (frame.ts). */
  network(): void {
    this.frames.network();
  }

  /** Between frames: the streams go on, and the timers due by the real clock fire (frame.ts). */
  lookAtTimers(): void {
    this.frames.lookAtTimers();
  }

  /** Resolves once every request the SWF has made so far has come back, for the next frame. */
  settled(): Promise<void> {
    return this.net.settled();
  }

  get halted(): boolean {
    return this.ended;
  }

  set halted(value: boolean) {
    this.ended = value;
    if (value) {
      // Player skips future ticks for a halted movie.
      this.fileLifetime.abort();
      this.capture.destroy();
      this.streams.end();
    }
  }

  /** Stopped at actions Flash cannot read, as its player stops there, which no script hears of: the host's log is told. */
  unreadable(): void {
    if (!this.halted) {
      this.halted = true;
      this.warn(
        `swf2es: ${this.url || "the SWF"} stopped at actions that Flash cannot read either`,
      );
    }
  }

  /** Stopped for good, or to be once its frame has run (fscommand's "quit"). */
  get stopped(): boolean {
    return this.halted || this.frames.stopping;
  }

  /** An activation of code on `d`, as a frame's block has: `swf`'s, by default that of the SWF `d` is in. */
  activationOf(d: DisplayObject, pool: Value[] = [], swf?: Avm1Swf): avm1.Activation | null {
    const face = d.avm1;
    if (face === null) {
      return null;
    }

    // Where there is one set of builtins, no clip is asked for its SWF.
    const { realm } = this.sets.length === 1 ? this.sets[0] : this.builtinsOf(swf ?? this.swfOf(d));
    return this.rt.activation(this.st, pool, d, face, this.host, realm);
  }

  /** An activation of code on the root, as a callback has; null before it is attached, and once the movie has halted. */
  rootActivation(): avm1.Activation | null {
    return this.movieRoot === null || this.halted ? null : this.activationOf(this.movieRoot);
  }

  /** `body` run in an activation of `d`, as `d`'s code would run (callbacks.ts). */
  inActivation(d: DisplayObject, body: (cx: avm1.Activation) => void): void {
    this.callbacks.inActivation(d, body);
  }

  /** `o[name](...args)`, a callback of the network's or another host object's (callbacks.ts): whether it ended without a throw. */
  callback(
    o: avm1.Avm1Object,
    name: string,
    args: Value[],
    accept?: (method: Value) => boolean,
  ): boolean {
    return this.callbacks.callback(o, name, args, accept);
  }

  /** `body`'s value, run as a callback is (callbacks.ts). */
  guarded(body: () => Value): Value {
    return this.callbacks.guarded(body);
  }

  resolve(value: avm1.Value, version: number): DisplayObject | null {
    const target = this.rt.shared.current?.target as DisplayObject | null | undefined;
    return targetOf(this, target ?? this.root, value, version);
  }

  /**
   * Whether `d` is off the display list, on no level, no longer a clip
   * scripts reach but by its path.
   */
  removed(d: DisplayObject): boolean {
    // An object's answer is kept until a parent changes, as references ask it at every member.
    const native = d.avm1?.display;
    if (native instanceof ClipNative && native.movie === this) {
      if (native.walked !== parentage.changes) {
        native.walked = parentage.changes;
        native.gone = this.levels.off(d);
      }

      return native.gone;
    }

    return this.levels.off(d);
  }

  faceOf(d: DisplayObject): avm1.Avm1Object | null {
    return d.avm1;
  }

  /** What timeline actions do to `clip` (timelines.ts). */
  timeline(clip: MovieClip): avm1.Timeline {
    return this.timelines.of(clip);
  }

  /** attachMovie (clips.ts). */
  attachMovie(
    parent: MovieClip,
    name: string,
    instance: string,
    depth: number,
    init: avm1.Avm1Object | null,
  ): DisplayObject | null {
    return this.scriptClips.attachMovie(parent, name, instance, depth, init);
  }

  /** createEmptyMovieClip (clips.ts). */
  createEmptyMovieClip(parent: MovieClip, instance: string, depth: number): DisplayObject | null {
    return this.scriptClips.createEmptyMovieClip(parent, instance, depth);
  }

  /** createTextField (clips.ts). */
  createTextField(
    parent: MovieClip,
    instance: string,
    depth: number,
    rect: [number, number, number, number],
  ): DisplayObject | null {
    return this.scriptClips.createTextField(parent, instance, depth, rect);
  }

  /** duplicateMovieClip and CloneSprite (clips.ts). */
  duplicate(
    d: DisplayObject,
    name: string,
    depth: number,
    init: avm1.Avm1Object | null,
  ): DisplayObject | null {
    return this.scriptClips.duplicate(d, name, depth, init);
  }

  /** removeMovieClip and RemoveSprite (clips.ts). */
  remove(d: DisplayObject, version: number): void {
    this.scriptClips.remove(d, version);
  }

  /**
   * The bitmap `name` finds from the running code (Avm1Swf.lookup), as a new
   * transparent store, as loadBitmap makes one. An import's name is no
   * bitmap's to Flash, which finds an imported SWF's bitmap only by a name
   * the importer does not import, or by one it exports it again under
   * (Flash Player 32's projector and adl).
   */
  libraryBitmap(name: string): BitmapStore | null {
    const found = this.currentSwf().lookup(name);
    const character = found?.character;
    if (found === null || found.imported || character?.type !== "bitmap") {
      return null;
    }

    return character.late || character.pixels ? symbolStore(character, true) : null;
  }

  /** attachBitmap: `store` shown in `parent` at AVM1 depth `depth` (clips.ts). */
  attachBitmap(parent: MovieClip, store: BitmapStore, depth: number, smoothing: boolean): void {
    const bitmap = new BitmapObject(store);
    bitmap.smoothing = smoothing;
    this.scriptClips.placeBitmap(parent, bitmap, (depth + DEPTH_BIAS) | 0);
  }

  /** The stage a clip is on, which flash.geom.Transform measures to. */
  stageOf(_d: DisplayObject): DisplayObject | null {
    return this.root?.parent ?? null;
  }

  textChanged(field: TextObject): void {
    this.bindings.textChanged(field);
  }

  variableChanged(field: TextObject): void {
    this.bindings.variableChanged(field);
  }

  propertyChanged(d: DisplayObject, name: string, value: avm1.Value, version: number): void {
    this.bindings.propertyChanged(d, name, value, version);
  }

  /**
   * loadMovie and loadMovieNum: the SWF or image at `url` into a clip, or
   * into a level, which the load makes where there is none; an empty URL
   * unloads what is there.
   */
  loadMovie(into: DisplayObject | number, url: string, form: avm1.UrlForm | null): void {
    this.loads.loadMovie(into, url, form);
  }

  /**
   * MovieClipLoader.loadClip: the SWF or image at `url` into `target`,
   * `loader`'s listeners told of it; false for a target that is no clip.
   */
  loadClip(loader: avm1.Avm1Object, target: DisplayObject, url: string): boolean {
    return this.loads.loadClip(loader, target, url);
  }

  /** unloadMovie: what `d` shows unloaded and it left empty (loads.ts). */
  unloadMovie(d: DisplayObject): void {
    this.loads.unloadMovie(d);
  }

  /** loadVariables and loadVariablesNum: the variables at `url` set on `clip` (loads.ts). */
  loadVariables(clip: DisplayObject, url: string, form: avm1.UrlForm | null): void {
    this.loads.loadVariables(clip, url, form);
  }

  /** LoadVars.send's page, as getURL's opens it. */
  navigate(url: string, window: string, form: avm1.UrlForm): void {
    this.host.navigate?.(url, window, form);
  }

  /** An XML document's text, which a message writes it as (globals/XML.ts). */
  xmlText(o: avm1.Avm1Object, thrown: Thrown): string | null | undefined {
    return documentText(o, this.swfVersion, thrown);
  }

  /** The stage resized in noScale: Stage's listeners hear onResize, as an AS3 stage's RESIZE goes. */
  stageResized(): void {
    this.tellStage("onResize", []);
  }

  /** The stage in full screen, or no longer: Stage's listeners hear onFullScreen, before a script that asked goes on. */
  fullScreenChanged(fullScreen: boolean): void {
    this.tellStage("onFullScreen", [fullScreen]);
  }

  /** `name` with `args` to each set's Stage's listeners, at once. */
  private tellStage(name: string, args: avm1.Value[]): void {
    if (this.halted) {
      return;
    }

    this.timers.begin();
    try {
      for (const { stageFace, broadcastVersion } of this.sets) {
        this.callbacks.unqueued(() =>
          this.callbacks.broadcast(stageFace, name, args, broadcastVersion),
        );
      }

      this.queue.run();
    } finally {
      this.timers.end();
    }
  }

  /** The menu a right click on `spot` shows, null where nothing there has a menu (menu.ts). */
  menu(spot: MenuSpot, keyboard: Keyboard): ShownMenu | null {
    return menuFor(this, spot, keyboard);
  }

  startDrag(d: DisplayObject, lockCenter: boolean, bounds: number[] | null): void {
    this.pointer?.startDrag(d, lockCenter, bounds);
  }

  stopDrag(): void {
    this.pointer?.stopDrag();
  }

  dropTargetOf(d: DisplayObject): DisplayObject | null {
    return this.dropTargets.get(d) ?? null;
  }

  /** Every key let go, with no event, as the player loses focus (input.ts). */
  releaseKeys(): void {
    this.input.releaseKeys();
  }

  /** Broadcast a pointer's event (input.ts): every clip's clip actions for it, then Mouse's listeners. */
  clipEvent(event: number): void {
    this.input.clipEvent(event);
  }

  hidden(d: DisplayObject): void {
    this.focusTracker.hidden(d);
  }

  get focused(): DisplayObject | null {
    return this.focusTracker.focusedObject;
  }

  /** Focus `d`, or none, telling those it concerns at once (focus.ts); a press's focus scrolls no field. */
  focus(d: DisplayObject | null, byPointer = false): void {
    this.focusTracker.focus(d, byPointer);
  }

  /** Selection.setFocus(d) (focus.ts). */
  askFocus(d: DisplayObject): void {
    this.focusTracker.ask(d);
  }

  /** Whether a script may focus `d` (focus.ts). */
  focusable(d: DisplayObject): boolean {
    return this.focusTracker.focusable(d);
  }

  /** What has the focus Selection reads: the host's one focus, where an AS3 host loaded the movie. */
  get current(): DisplayObject | null {
    return this.focusHost !== null ? this.focusHost.current : this.focusTracker.focusedObject;
  }

  /** The path Selection gives `d`, an object of this movie's, another's or the host's. */
  focusPathOf(d: DisplayObject): string | null {
    return this.focusHost !== null ? this.focusHost.pathOf(d) : this.levels.pathOf(d);
  }

  /** Selection.setFocus(null): no focus in the movie, or, in a host, none anywhere. */
  clearFocus(): void {
    if (this.focusHost !== null) {
      this.focusHost.clear();
      return;
    }

    this.focusTracker.clear();
  }

  /**
   * Whether a clip of the movie has an unload handler: Flash Player 32 lets
   * a movie with one go whole once unloaded, and keeps one without listening.
   */
  hasUnloadHandler(): boolean {
    return this.movieRoot !== null && this.swfVersion >= 5 && this.removals.delays(this.movieRoot);
  }

  /**
   * The movie unloaded from the AS3 Loader that held it: its clips' unload
   * handlers, the children's first, run now, as Flash Player 32 runs them
   * for a movie unloaded after its frame has played.
   */
  runUnloadHandlers(): void {
    if (this.movieRoot === null || this.halted) {
      return;
    }

    this.timers.begin();
    try {
      this.removals.unload(this.movieRoot);
      this.queue.run();
    } finally {
      this.timers.end();
    }
  }

  /**
   * Unloaded with an unload handler while its sends wait: it stops, its
   * connections close, their names free from the next frame, and it stays
   * only to have its sends delivered, whose onStatus it no longer hears, as
   * Flash delivers what an onUnload sends and tells it nothing (adl and the
   * projector).
   */
  closeForSends(): void {
    this.stop();
    this.localConnections.destroy(this);
    this.localMessages.mute();
  }

  /** Its LocalConnection sends not yet delivered. */
  get localPending(): number {
    return this.localMessages.pending;
  }

  /**
   * Its Loader's content let go of: it stops as destroyed, but its
   * LocalConnections stay connected and take messages, and its code stays
   * to answer them, until it closes them or is destroyed. Flash Player 32
   * and adl keep an unloaded movie's connections so, even after
   * unloadAndStop and a collection: the name cannot be connected to again.
   */
  unloadFromLoader(): void {
    this.stop();
  }

  /** The player gone: SharedObject writes what its scripts changed, as Flash did as a SWF closed. */
  destroy(closeAudio = true): void {
    this.destroyed = true;
    // A page callback can destroy the player while its frame actions
    // are still draining. No subsequent action may enter this VM.
    this.rt.disabled = true;
    this.code.releaseAll();
    this.localConnections.destroy(this);
    this.stop();
    if (closeAudio) {
      this.audio?.close?.();
    }
  }

  private stop(): void {
    this.fileLifetime.abort();
    this.capture.destroy();
    this.streams.end();
    this.net.destroy();
    this.saveSharedObjects();
    stopTimelineSounds(this.sounds);
  }

  /** SharedObject writes what its scripts changed, as Flash did as a SWF closed: the page may be going. */
  saveSharedObjects(): void {
    // By the rules of the later set, which tells names apart that differ in case.
    this.sharedObjects.flush(this.sets[0]?.version ?? this.swfVersion);
  }
}
