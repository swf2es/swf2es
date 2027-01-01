// <swf2es-player>: a SWF on a page as an <embed> showed one, with the
// embedding's attributes, a load() and destroy() of its own, and the
// SWF's ExternalInterface callbacks as methods on the element.
import { backgroundColor, isAs3, readSwf } from "@swf2es/format";
import { type Avm1, type Avm1Movie, avm1Controls, nativeMemory, Player } from "@swf2es/player";
import { AirApp, namesAir } from "./air.js";
import { airAppOf, airSession } from "./air-session.js";
import { offered, parseColor, quality, relativeBase, relativeUrls } from "./attributes.js";
import { codegenForPlayer, configuration, moduleCacheOptions } from "./config.js";
import { type Deferred, deferred } from "./deferred.js";
import { attribute, connected, dispatch, focus, hasAttribute, setAttribute } from "./dom.js";
import { scaleMode } from "./layout.js";
import { LoadingControl } from "./loading-control.js";
import { LOADING_SCREEN_STYLE } from "./loading-screen.js";
import { log } from "./logging.js";
import { METER_STYLE, type MeterCorner } from "./meter.js";
import { MeterControl } from "./meter-control.js";
import { removeCallbacks } from "./page-access.js";
import { type FrameListener, type Look, Playback } from "./playback.js";
import { movieControls, type ScriptedMovie } from "./scripting.js";
import { Session } from "./session.js";
import { readSource, type SwfSource } from "./source.js";
import { cssLength, TAG } from "./tags.js";
import { UNMUTE_STYLE, UnmutePrompt } from "./unmute.js";
import {
  cached,
  type MovieUrls,
  makeAvm1,
  needsAvm1,
  needsScripting,
  startScripting,
} from "./vms.js";
import { readyInTime } from "./workers.js";

/** In node, which has no DOM, the module still loads, for its other exports. */
const ElementBase = (globalThis.HTMLElement ?? class {}) as typeof HTMLElement;

// An app and a script tag can load separate copies of the package. Ask
// the registered element's copy to work with its own VM and display types.
const CONTROLS = Symbol.for("swf2es.scripting");
const AVM1_CONTROLS = Symbol.for("swf2es.avm1Scripting");

/** Control an ActionScript 1 or 2 movie using its native clip and variable names.
 * `M`, a type of the page's own for the movie, is taken at its word. */
export function scripting<M extends object = Avm1Movie>(
  element: Swf2esPlayerElement,
  vm: "avm1",
): M;
/** Control the current AS3 movie from the page after awaiting element.ready.
 * This grants the movie no additional access to the page. `M`, a type of the
 * page's own for the movie, is taken at its word. */
export function scripting<M extends object = ScriptedMovie>(element: Swf2esPlayerElement): M;
export function scripting(element: Swf2esPlayerElement, vm?: "avm1"): ScriptedMovie | Avm1Movie {
  if (vm === "avm1") {
    return element[AVM1_CONTROLS]();
  }

  return element[CONTROLS]();
}

export class Swf2esPlayerElement extends ElementBase {
  static readonly observedAttributes = [
    "src",
    "width",
    "height",
    "scale",
    "salign",
    "wmode",
    "bgcolor",
    "quality",
    "menu",
    "unmuteprompt",
    "performancemeter",
    "allowcapture",
    "loadingscreen",
  ];

  // For the tests alone, under a key no page types: whether anything hears the loop's frames,
  // the page's frame listener or the meter, which the loop then measures for.
  static {
    Object.defineProperty(Swf2esPlayerElement.prototype, Symbol.for("swf2es.frameHook"), {
      get(this: Swf2esPlayerElement): boolean {
        return !!this.#session?.playback?.onFrame;
      },
    });
  }

  #session: Session | null = null;
  #readiness = deferred();
  /** The source the element last loaded, to tell a new src from the one playing. */
  #loaded: string | null = null;
  readonly #box: HTMLDivElement;
  readonly #sizing: HTMLStyleElement;
  /** The stage's size once a SWF is read, the element's own where the page gives it none. */
  #stageSize: [number, number] | null = null;
  /** The button over the player while its sound is held, made the first time it is. */
  #prompt: UnmutePrompt | null = null;
  /** What shows over the player while a SWF loads. */
  readonly #loading: LoadingControl;
  /** The performance meter, and the page's frame listener. */
  readonly #meter: MeterControl;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    // :host's rules give way to the page's, which may size it as it likes.
    style.textContent =
      ":host { display: inline-block; position: relative; overflow: hidden; outline: none }" +
      " .box { position: absolute; inset: 0; overflow: hidden }" +
      " .box > canvas { -webkit-tap-highlight-color: transparent }" +
      UNMUTE_STYLE +
      METER_STYLE +
      LOADING_SCREEN_STYLE;
    this.#sizing = document.createElement("style");
    this.#sizing.textContent = ":host {}";
    this.#box = document.createElement("div");
    this.#box.className = "box";
    shadow.append(style, this.#sizing, this.#box);
    this.#loading = new LoadingControl(this, this.#box);
    this.#meter = new MeterControl(
      this,
      this.#box,
      () => this.#session?.playback,
      () => this.wasmMemory,
    );
    this.#size();
    // Unless its input field's textarea has the focus, which an IME's composition would lose.
    this.addEventListener("pointerdown", () => {
      if (!(shadow.activeElement instanceof HTMLTextAreaElement)) {
        focus(this);
      }
    });
    // A click or key on the element is the user's gesture too: the sound runs, held or still
    // waiting to be told as held, and the SWF has the click or key as ever. A touch's gesture
    // is its release.
    for (const type of ["pointerdown", "pointerup", "keydown"]) {
      this.addEventListener(type, (e) => this.#gesture(e), { capture: true });
    }
  }

  /** Resolves once the SWF loading, or the next one asked for, plays; rejects if it fails. */
  get ready(): Promise<void> {
    return this.#readiness.promise;
  }

  [CONTROLS](): ScriptedMovie {
    const session = this.#session;
    const player = session?.player;
    if (
      !this.#readiness.settled ||
      !session ||
      !player?.scripting ||
      player.destroyed ||
      !player.root.object
    ) {
      throw new Error("swf2es: scripting needs a loaded ActionScript 3 movie");
    }

    session.controls ??= movieControls(player.scripting, player.root);
    return session.controls;
  }

  [AVM1_CONTROLS](): Avm1Movie {
    const session = this.#session;
    const player = session?.player;
    const vm = player?.avm1;
    if (
      !this.#readiness.settled ||
      !session ||
      !player ||
      player.destroyed ||
      !vm?.loaded ||
      vm.halted ||
      !vm.root.avm1 ||
      vm.fileLifetime.signal.aborted
    ) {
      throw new Error("swf2es: scripting needs a loaded ActionScript 1 or 2 movie");
    }

    session.avm1Controls ??= avm1Controls(vm, player.stage);
    return session.avm1Controls;
  }

  /** The player playing, for a host that needs more than the element gives; null before a load and after destroy. */
  get player(): Player | null {
    return this.#session?.player ?? null;
  }

  /**
   * The WebGL context the player draws with, for a host that measures it (the demo site counts its
   * draw calls); null before a load and after destroy. A lost context comes back as the same
   * object, its extensions anew. With Stage3D configured, the SWF's first context moves the stage
   * onto a new canvas and context, which this gives from then on: read it again rather than keep it.
   */
  get gl(): WebGL2RenderingContext | null {
    return this.#session?.playback?.gl ?? null;
  }

  /**
   * Told after each animation frame what the player did in it: the SWF's
   * frames played, its frame rate, and the ms its frames and the drawing
   * took (FrameStats), for a page's performance meter. The object is the
   * same each time, overwritten by the next frame's: copy what is kept.
   * It holds for every SWF the element plays until set to null, as it
   * starts; unset, the player measures nothing. There is one: setting it
   * replaces the one before.
   */
  get frameListener(): FrameListener | null {
    return this.#meter.listener;
  }

  set frameListener(listener: FrameListener | null) {
    this.#meter.listener = typeof listener === "function" ? listener : null;
  }

  /**
   * Whether the performance meter shows over the player: fps against the
   * SWF's rate, the frames of them shown, the player's ms in a frame, draw
   * calls, the JS heap and the WebAssembly memories. Off by default. The
   * context menu's "Show stats" turns it on and keeps the viewer's choice,
   * for every element of the origin, in localStorage; setting this shows
   * or hides it for the page alone, keeping nothing. The element fires
   * `performancemeterchange` as it shows or hides.
   */
  get performanceMeter(): boolean {
    return this.#meter.shown;
  }

  set performanceMeter(on: boolean) {
    this.#meter.shown = Boolean(on);
  }

  /**
   * The corner of the player element the meter sits in, which in a
   * letterboxed or noScale player may be in the bars beside the stage:
   * "top-left", the default, "top-right", "bottom-left" or "bottom-right";
   * another value is ignored.
   * The context menu's "Move stats" moves it to the next and
   * keeps the viewer's choice; setting this moves it for the page alone,
   * keeping nothing, and fires `performancemeterchange`.
   */
  get performanceMeterCorner(): MeterCorner {
    return this.#meter.corner;
  }

  set performanceMeterCorner(corner: MeterCorner) {
    this.#meter.corner = corner;
  }

  /**
   * The bytes of the WebAssembly memories behind the player: its compiler's
   * (`codegen`, 0 for a SWF without code or before a load), and the native
   * modules' (`native`: bitmap kernels, tessellators, decoders, zlib), which
   * every player on the page shares, its Flash Workers' left out, as their
   * own threads hold them. A memory grows and never shrinks.
   */
  get wasmMemory(): { codegen: number; native: number } {
    return { codegen: this.#session?.codegen?.memoryBytes() ?? 0, native: nativeMemory() };
  }

  get src(): string {
    return attribute(this, "src") ?? "";
  }

  set src(value: string) {
    setAttribute(this, "src", value);
  }

  connectedCallback(): void {
    // Focusable, for the keys, as a plug-in's object was.
    if (!hasAttribute(this, "tabindex")) {
      setAttribute(this, "tabindex", "0");
    }

    this.#size();

    const src = attribute(this, "src");
    if (src && !this.#session) {
      void this.#load(src);
    }
  }

  disconnectedCallback(): void {
    // Moved within the page, it is back by the time this runs; taken away, it stops.
    queueMicrotask(() => {
      if (!connected(this)) {
        this.#destroy();
      }
    });
  }

  attributeChangedCallback(name: string, old: string | null, value: string | null): void {
    if (old === value) {
      return;
    }

    if (name === "src") {
      if (value && connected(this) && value !== this.#loaded) {
        void this.#load(value);
      }

      return;
    }

    if (name === "width" || name === "height") {
      this.#size();
    }

    if (name === "allowcapture" && value?.toLowerCase() === "false") {
      this.#session?.scripting?.captureLifetime.abort();
      this.#session?.player?.avm1?.capture.stop();
    }

    if (name === "quality" && this.#session?.player) {
      this.#session.player.quality = quality(value);
    }

    if (name === "menu" && this.#session?.player) {
      this.#session.player.showDefaultContextMenu = value?.toLowerCase() !== "false";
    }

    if (name === "loadingscreen") {
      this.#loading.offer(this.#session !== null && !this.#readiness.settled);
      return;
    }

    if (name === "bgcolor" || name === "wmode") {
      this.#loading.color();
    }

    if (name === "unmuteprompt") {
      this.#showPrompt();
      return;
    }

    // Taken from the viewer, the meter they turned on goes too, their choice kept for elsewhere;
    // given back, it shows again.
    if (name === "performancemeter") {
      this.#meter.applyChoice();
      return;
    }

    this.#session?.playback?.changed();
  }

  /**
   * Play `source` in place of what plays now: a URL, relative to the page,
   * the SWF's bytes, or the size and more of a blank movie (BlankMovie) for
   * the page to fill by `scripting`. Resolves once it plays, and rejects
   * with what kept it from playing, as `ready` does; a load asked for before
   * it played settles it in its place.
   *
   * Bytes loads without an explicit `base` and `blob:` URLs are treated as
   * opaque by `allowscriptaccess="sameDomain"`; only `always` (or an explicit
   * same-origin `base` for bytes) allows `ExternalInterface` and `fscommand`.
   */
  load(source: SwfSource): Promise<void> {
    return this.#load(source);
  }

  /**
   * Play `app`, an AIR application (`openAirApp`), in place of what plays
   * now, as adl runs it: its descriptor's content SWF under AIR's API and
   * its application sandbox, `args` its launch's arguments, this element
   * its window. What it writes outside its directory is kept in IndexedDB
   * by its id for the next time it plays, unless `keepFiles` is false.
   * Resolves and rejects as `load` does. Its NativeApplication's exit stops
   * it, and the element dispatches `airexit` with the code.
   */
  loadAir(
    app: AirApp,
    options: { arguments?: readonly string[]; keepFiles?: boolean } = {},
  ): Promise<void> {
    return this.#load(app, options.arguments ?? [], options.keepFiles ?? true);
  }

  #load(source: SwfSource | AirApp, args: readonly string[] = [], keep = true): Promise<void> {
    this.#release();
    if (this.#readiness.settled) {
      this.#readiness = deferred();
    }

    const ready = this.#readiness;
    const session = new Session();
    if (source instanceof AirApp) {
      this.#playAsAir(session, source, args, {
        keepFiles: keep,
        keepItems: true,
        auto: false,
      });
    }

    this.#session = session;
    this.#loaded = typeof source === "string" || source instanceof URL ? String(source) : null;
    this.#busy(true);
    this.#loading.begin();
    void this.#start(source, session, ready);
    return ready.promise;
  }

  /**
   * `source` played in `session`, `ready` settled as it plays or fails.
   * Each time something was waited for, a session over since, by the next
   * load or a destroy, is left as it is, with all it held let go of.
   */
  async #start(source: SwfSource | AirApp, session: Session, ready: Deferred): Promise<void> {
    try {
      const pageUrl = document.baseURI;
      const base = attribute(this, "base");
      const explicitBase = relativeBase(base, null, pageUrl, "movie");
      const read = readSource(
        source,
        pageUrl,
        explicitBase,
        session.abort.signal,
        (loaded, total) => {
          if (session.current()) {
            this.#progress(loaded, total);
          }
        },
      );
      // Bytes are not waited for: the element has their SWF's size as load() returns.
      const movie = read instanceof Promise ? await read : read;
      if (!session.current()) {
        return;
      }

      const { bytes, fetched, blank } = movie;
      let { url } = movie;
      const swf = readSwf(bytes);
      this.#loading.read(backgroundColor(swf));
      log(
        "debug",
        `swf2es: ${url} is ${isAs3(swf) ? "ActionScript 3" : "ActionScript 1 or 2"}, SWF ${swf.header.version}, ${bytes.length} bytes`,
      );
      const scripted = needsScripting(this, swf, blank);
      // Made now, the module cache opens its database while the compiler and
      // the libraries load: open by the first read, or, hanging, a miss.
      if (scripted) {
        moduleCacheOptions(cached(this));
      }

      // A SWF that names what only AIR has plays as an AIR application, as
      // adl would run it, rather than fail as Flash Player's plugin does.
      if (!session.air && !configuration().air && isAs3(swf) && namesAir(swf)) {
        const { app, kept } = airAppOf(movie, explicitBase);
        this.#playAsAir(session, app, [], { keepFiles: kept, keepItems: kept, auto: true });
        url = `app:/${encodeURIComponent(app.descriptor.content)}`;
      }

      const urls: MovieUrls = {
        url,
        // An AIR application's SWFs resolve theirs each against its own.
        base: session.air
          ? null
          : relativeBase(
              base,
              fetched,
              pageUrl,
              relativeUrls(attribute(this, "relativeurls"), configuration().relativeUrls),
            ),
        pageUrl,
        opaqueUrl: movie.opaqueUrl,
      };
      // What the application wrote and kept when it last played, before it plays.
      if (session.air) {
        await Promise.all([session.air.files.ready, session.air.items.ready]);
        if (!session.current()) {
          return;
        }
      }

      // An AIR application's window is the size its descriptor gives, where it gives one.
      const descriptor = session.air?.app.descriptor;
      this.#stageSize = [
        descriptor?.width ?? Math.round((swf.frameSize.xMax - swf.frameSize.xMin) / 20),
        descriptor?.height ?? Math.round((swf.frameSize.yMax - swf.frameSize.yMin) / 20),
      ];
      this.#size();
      if (scripted) {
        await startScripting(this, this.#box, session, swf, urls);
        if (!session.current()) {
          return;
        }
      }

      let avm1: Avm1 | null = null;
      if (needsAvm1(this, swf, blank)) {
        const codegen = await codegenForPlayer();
        if (!session.current()) {
          return;
        }

        session.codegen = codegen;
        avm1 = makeAvm1(this, session, codegen, urls);
      }

      const player = this.#makePlayer(session, bytes, avm1);
      const playback = await Playback.create(
        this.#box,
        player,
        session.scripting,
        () => this.#look(),
        (error) => session.report(error),
        session.stage3D,
      );
      if (!session.current()) {
        playback.destroy();
        return;
      }

      session.playback = playback;
      this.#meter.begin(playback);
      if (session.workers) {
        await readyInTime(session.workers);
      }

      // Without workers too: the page may load another as it hears of the meter.
      if (!session.current()) {
        return;
      }

      await player.start();
      if (!session.current()) {
        return;
      }

      playback.run();
      this.#loading.end();
      this.#busy(false);
      log("debug", `swf2es: ${url} plays`);
      ready.resolve();
      dispatch(this, new Event("load"));
    } catch (error) {
      if (!session.current()) {
        return;
      }

      this.#release();
      log("debug", `swf2es: ${String(error)}`);
      ready.reject(error);
      dispatch(this, new CustomEvent("error", { detail: { error } }));
    }
  }

  /** `session`'s player, with the VM its SWF has, set as the element's attributes and the page have it. */
  #makePlayer(session: Session, bytes: Uint8Array, avm1: Avm1 | null): Player {
    const { imageDecoding, build = null, openPage = null } = configuration();
    const player = new Player(bytes, session.scripting, avm1, undefined, imageDecoding);
    session.player = player;
    if (player.audio) {
      player.audio.onBlocked = (blocked) => this.#audioBlocked(session, blocked);
    }

    session.saveAsPageGoes();
    player.quality = quality(attribute(this, "quality"));
    player.showDefaultContextMenu = attribute(this, "menu")?.toLowerCase() !== "false";
    player.build = build;
    player.hostMenu = () => this.#meter.menu();
    player.openPage = openPage;
    return player;
  }

  /**
   * `session` playing `app` (airSession), this element its window. Its exit
   * stops it, and the page is told the code.
   */
  #playAsAir(
    session: Session,
    app: AirApp,
    args: readonly string[],
    options: { keepFiles: boolean; keepItems: boolean; auto: boolean },
  ): void {
    session.air = airSession(this, app, args, options, (code) => {
      // After the script that called it, which a destroy would pull from under it.
      queueMicrotask(() => {
        if (session.current()) {
          this.#destroy();
          dispatch(this, new CustomEvent("airexit", { detail: { code } }));
        }
      });
    });
  }

  /**
   * The player's box busy for assistive technology while it loads. Not the
   * element's internals, which attachInternals() gives once: a page's
   * subclass may want them. The loading screen is the box's sibling, so its
   * progressbar is not held back as a busy region's content may be.
   */
  #busy(busy: boolean): void {
    if (busy) {
      this.#box.setAttribute("aria-busy", "true");
    } else {
      this.#box.removeAttribute("aria-busy");
    }
  }

  /** The SWF's bytes so far against their total, 0 where unknown: on the loading screen and as a `progress` event. */
  #progress(loaded: number, total: number): void {
    this.#loading.progress(loaded, total);

    dispatch(this, new ProgressEvent("progress", { lengthComputable: total > 0, loaded, total }));
  }

  /**
   * The browser holds `session`'s sound until the user's click or key, or
   * no longer: the page told by `audioblocked` and `audiounblocked`, and the
   * button shown over the player meanwhile, unless the page or the element
   * says not to.
   */
  #audioBlocked(session: Session, blocked: boolean): void {
    if (!session.current() || session.audioBlocked === blocked) {
      return;
    }

    session.audioBlocked = blocked;
    this.#showPrompt();
    dispatch(this, new Event(blocked ? "audioblocked" : "audiounblocked"));
  }

  /** The unmute button shown while the sound is held, where the `unmuteprompt` attribute or the page's configuration allows it. */
  #showPrompt(): void {
    const allowed = offered(attribute(this, "unmuteprompt"), configuration().unmutePrompt);
    if (!(allowed && this.#session?.audioBlocked)) {
      this.#prompt?.hide();
      return;
    }

    this.#prompt ??= new UnmutePrompt(this.#box.parentNode as ShadowRoot, () => {
      // The focus goes from the button to the element, where the SWF's keys are, and stays
      // within it: the button hides only once the sound runs, and the SWF is not deactivated.
      focus(this);
      this.#unmute();
    });
    this.#prompt.show();
  }

  /** A click or key on the element, the user's gesture, in which the browser lets a suspended device run. */
  #gesture(event: Event): void {
    if (this.#session && !this.#prompt?.holds(event)) {
      this.#unmute();
    }
  }

  #unmute(): void {
    this.#session?.player?.audio?.resume?.();
  }

  #look(): Look {
    return {
      scale: scaleMode(attribute(this, "scale")),
      salign: attribute(this, "salign"),
      wmode: (attribute(this, "wmode") ?? "window").toLowerCase(),
      bgcolor: parseColor(attribute(this, "bgcolor")),
    };
  }

  /** The element's size: its width and height attributes, else its SWF's stage, else Flash's default stage. */
  #size(): void {
    const [w, h] = this.#stageSize ?? [550, 400];
    const width = cssLength(attribute(this, "width"));
    const height = cssLength(attribute(this, "height"));

    // A host can fit the authored rectangle independently of its embedding dimensions.
    // With no positive rectangle, var() uses the host's fallback for both axes.
    const sized = !!this.#stageSize && w > 0 && h > 0;
    const rule = this.#sizing.sheet?.cssRules[0];
    if (!rule || !("style" in rule)) {
      return;
    }

    const style = (rule as CSSStyleRule).style;
    // Apply the fallback first so CSSOM ignores invalid attribute values without
    // leaving a previous width or height behind, and cannot break out of :host {}.
    style.setProperty("width", `${w}px`);
    if (width !== null) {
      style.setProperty("width", width);
    }

    style.setProperty("height", `${h}px`);
    if (height !== null) {
      style.setProperty("height", height);
    }

    style.setProperty("--swf2es-stage-width", sized ? `${w}px` : "initial");
    style.setProperty("--swf2es-stage-height", sized ? `${h}px` : "initial");
  }

  /**
   * Stop the SWF and let go of everything it holds: its frames, sounds and
   * audio device, its open sockets and fetches, the renderer and its GL
   * context, the pointer, the keys, and its callbacks on the element. The
   * element stays, and may load another.
   */
  destroy(): void {
    this.#destroy();
  }

  #destroy(): void {
    const loading = this.#session !== null && !this.#readiness.settled;
    this.#release();
    this.#loaded = null;
    if (loading) {
      this.#readiness.reject(new Error("swf2es: destroyed before it played"));
    }
  }

  #release(): void {
    const session = this.#session;
    if (!session) {
      return;
    }

    this.#session = null;
    removeCallbacks(this, session);
    session.abort.abort();
    if (session.playback) {
      this.#meter.end();
    }

    session.release();
    this.#prompt?.hide();
    this.#loading.end();
    this.#busy(false);
    this.#box.style.background = "";
    // Its sound is held no more, gone with it: each audioblocked has its audiounblocked.
    if (session.audioBlocked) {
      session.audioBlocked = false;
      dispatch(this, new Event("audiounblocked"));
    }
  }
}

/**
 * Define the element as `name`, once; what a page or extension calls
 * before using it, if index.js has not. Whether it is defined: not where
 * there is no registry, as in node or an extension's isolated world,
 * whose `customElements` is null.
 */
export function defineElement(name = TAG): boolean {
  const registry = (globalThis as { customElements?: CustomElementRegistry | null }).customElements;
  if (typeof registry !== "object" || registry === null) {
    return false;
  }

  if (!registry.get(name)) {
    // A class of its own for each name: a registry takes a constructor once.
    registry.define(name, class extends Swf2esPlayerElement {});
  }

  return true;
}
