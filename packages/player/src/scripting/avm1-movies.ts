// The AVM1 movies an AS3 player's Loaders hold, each played by a VM of its
// own (avm1/avm1.ts) that shares only the message broker, the mixer, the
// stage and the host's services with AS3: made of its SWF, played a frame as
// AS3's are, and let go of once unloaded as Flash lets it go.
import { definesImports, type Swf } from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";
import { Avm1 } from "../avm1/avm1.js";
import type { StageHost } from "../avm1/globals/Stage.js";
import { getUrlNavigate } from "../avm1/host.js";
import { Avm1Imports, type Gathered } from "../avm1/imports.js";
import type { Avm1Options } from "../avm1/options.js";
import { findActions } from "../avm1/precompiled.js";
import { MovieClip } from "../display/display.js";
import { type Library, readLibrary } from "../display/timeline.js";
import { LoadedAvm1Input } from "../input/avm1.js";
import {
  pacer,
  type SoundHost,
  type StreamTimeline,
  sharedMixerOf,
  stopTimelineSounds,
  streamFrames,
  warmAudioFor,
} from "../media/sounds.js";
import type { Scripting } from "../scripting.js";
import type { StageScaleMode } from "../stage.js";
import { loadedSandbox } from "../urls.js";
import type { Load } from "./load.js";

type AsObject = avm2.AsObject;

const NO_SOUND_HOSTS: SoundHost[] = [];

/**
 * An AVM1 movie its Loader let go of, until it goes (Avm1Movies.unloaded):
 * then kept "listening" without an unload handler, or "sending" with one,
 * its connections closed, until its sends are delivered.
 */
interface UnloadedAvm1 {
  vm: Avm1;
  state: "play" | "played" | "unload" | "listening" | "sending";
}

/** The AVM1 movies of one AS3 player. */
export class Avm1Movies {
  /** Only loaded AVM1 movies enter this map; ordinary AS3 players create no AVM1 runtime. */
  private readonly playing = new Map<MovieClip, { vm: Avm1; first: Swf | null }>();
  /**
   * Movies unloaded and not yet let go of, which Flash Player 32 lets go
   * of at the frame's end, their LocalConnections' names and their sounds'
   * channels held until then. One unloaded before the frame's AVM1 has
   * played (in ENTER_FRAME, or a timer due at the frame) plays it
   * ("play"), its unload handlers never run; one unloaded after
   * ("unload"), or between frames (a mouse event, a timer shorter than a
   * frame), runs its clips' unload handlers as it goes, at the frame's end,
   * or as the next frame starts. One with an interval or a timeout to come,
   * which unloadAndStop clears first, does neither, wherever it is
   * unloaded. A movie with no unload handler anywhere in it whose
   * LocalConnections still listen or send is then kept for them
   * ("listening", Avm1.unloadFromLoader), as Flash keeps it, until neither
   * holds (keeps); one with a handler and sends still to deliver, until they
   * are ("sending", Avm1.closeForSends).
   */
  private readonly unloaded: UnloadedAvm1[] = [];
  /** Whether the frame's AVM1 has played, from then until the next frame starts. */
  private ticked = false;
  /** The stage the loaded movies' Stage reads and sets, once one is loaded. */
  private stage: StageHost | null = null;

  constructor(private readonly s: Scripting) {}

  /** An AVM1 SWF's library: its timelines play by themselves, with no AS3 objects but the root's. */
  library(swf: Swf, domain: avm2.Domain): Library {
    const library = readLibrary(swf, this.s.deviceFonts, this.s.rt.swfVersion);
    library.domain = domain;
    warmAudioFor(this.s.audio, library);
    return library;
  }

  /**
   * An AVM1 SWF's root, not yet on its first frame, as AS3 sees it: an
   * AVM1Movie, which is no InteractiveObject, so the pointer's hits on the
   * movie's artwork go to its Loader; its own VM picks its buttons (input/avm1.ts).
   */
  object(library: Library, name: string): AsObject {
    const root = new MovieClip(library.root, library);
    root.avm1Root = true;
    root.name = name;
    return this.s.constructAs(root, this.s.rt.classNamed("flash.display::AVM1Movie"));
  }

  /**
   * What an AVM1 SWF a Loader loads imports, at `url`: gathered by a VM's
   * Avm1Imports of its own, as its clips are its VM's alone, the bytes
   * read once with AS3's imports. Their URLs resolve where that VM's loads do.
   */
  imports(swf: Swf, url: string): Promise<Gathered[]> {
    if (!definesImports(swf)) {
      return Promise.resolve([]);
    }

    return new Avm1Imports(
      (at) => this.s.imports.read(at),
      this.s.base ?? url,
      this.s.decodeImage,
      this.s.captureSession,
      undefined,
      (bytes, list) => findActions(this.s.codegen, this.s.moduleCache, bytes, list),
      () => this.s.rt.swfVersion,
    ).gather(swf, url);
  }

  /**
   * `load`'s movie, `root`, given its VM, which plays it from now on. One
   * from bytes starts its scripts in the next frame's AVM1 (tick), one from
   * a URL as the caller says.
   */
  play(load: Load, swf: Swf, library: Library, root: MovieClip, imports: Gathered[]): Avm1 {
    const s = this.s;
    const vm = new Avm1(s.codegen, this.options(load.url, root.loaderInfo?.$loaderURL));
    vm.attach(swf, library, root, load.bytes.length, s.frameRate, this.stageHost(), false);
    vm.installImports(library, imports, root);
    this.playing.set(root, { vm, first: load.url === null ? swf : null });
    s.avm1Input ??= new LoadedAvm1Input(s);
    s.avm1Input.add(root, vm);
    return vm;
  }

  /** What a movie from `url`, null for one from bytes, is given of this player's. */
  private options(url: string | null, loaderUrl: string | null): Avm1Options {
    const s = this.s;
    return {
      print: s.rt.print,
      warnings: s.avm1Warnings,
      warn: s.warn,
      // AVM1 has no event for it: the host's alone.
      onUncaught: (error) => s.tellHost(error),
      // One from bytes has the URL of the SWF that loaded it, not its LoaderInfo's
      // [[DYNAMIC]] one: its _url, and its SharedObjects' path (Flash Player 32).
      url: url ?? loaderUrl ?? s.url,
      base: s.base ?? undefined,
      fetch: s.fetch ?? undefined,
      socket: s.socket ?? undefined,
      audio: s.audio,
      codecs: s.codecs,
      deviceFonts: s.deviceFonts,
      mixer: sharedMixerOf(s),
      captureSession: s.captureSession,
      clipboard: s.clipboard,
      quality: s,
      shownOn: s,
      drawing: s,
      scrolled: s.scrolled,
      storage: s.storage,
      fileHost: s.fileHost,
      decodeImage: s.decodeImage,
      decodeJpegXr: s.jpegXr.host,
      externalInterface: s.externalInterface ?? undefined,
      moduleCache: s.moduleCache,
      // The page's base, as its loads take it, else its own URL.
      navigate: getUrlNavigate(s.navigate, s.base ?? url ?? s.url),
      fsCommand: s.fsCommand ?? undefined,
      sendToUrl: s.sendToUrl,
      allowNetworking: s.allowNetworking,
      localConnections: s.localConnections,
      deferLocal: (deliver) => s.hostEvents.deferLocal(deliver),
      realTime: s.timers.realTime,
      hostClock: s.timers.host,
      platform: s.platform,
      screenCapabilities: s.screenCapabilities,
      debugger: s.rt.debugger,
      // As Security.sandboxType asks of a loaded SWF: one from the network is remote.
      sandboxType: loadedSandbox(s, url),
      loadPolicyFile: s.loadPolicyFile ?? undefined,
    };
  }

  /** The stage as a loaded movie's Stage has it: this player's, one for every movie. */
  private stageHost(): StageHost {
    if (this.stage === null) {
      const s = this.s;
      this.stage = {
        get stageWidth() {
          return s.stageWidth;
        },
        get stageHeight() {
          return s.stageHeight;
        },
        get scaleMode() {
          return s.stageScaleMode;
        },
        set scaleMode(mode: string) {
          s.setStageScaleMode(mode as StageScaleMode);
        },
        get align() {
          return s.stageAlign;
        },
        set align(align: string) {
          s.setStageAlign(align);
        },
        get showMenu() {
          return s.showDefaultContextMenu;
        },
        set showMenu(show: boolean) {
          s.showDefaultContextMenu = show;
        },
        fullScreen: s.fullScreen,
      };
    }

    return this.stage;
  }

  /** The stage resized in noScale: each loaded movie's Stage.onResize. */
  stageResized(): void {
    for (const movie of [...this.playing.values()]) {
      movie.vm.stageResized();
    }
  }

  /** The stage in full screen, or no longer: each loaded movie's Stage.onFullScreen. */
  fullScreenChanged(fullScreen: boolean): void {
    for (const movie of [...this.playing.values()]) {
      movie.vm.fullScreenChanged(fullScreen);
    }
  }

  /** A frame starts: the movies unloaded since the last one ended go. */
  beginFrame(): void {
    this.ticked = false;
    this.releaseUnloaded();
  }

  /** The frame's AVM1, after AS3's ENTER_FRAME: each movie's frame, the first of one from bytes its scripts' start. */
  tick(): void {
    this.ticked = true;
    if (this.playing.size === 0 && this.unloaded.length === 0) {
      return;
    }

    for (const [root, movie] of this.playing) {
      if (movie.first) {
        const swf = movie.first;
        movie.first = null;
        root.fresh = false;
        movie.vm.startScripts(swf);
      } else {
        movie.vm.tick(this.s.frameRate, this.s.pacedRate);
      }
    }

    for (const movie of this.unloaded) {
      if (movie.state === "play") {
        movie.state = "played";
        movie.vm.tick(this.s.frameRate, this.s.pacedRate);
      }
    }
  }

  /** Between frames: the AVM1 movies' streams and timers, which wait as AS3's do while a frame is held. */
  lookAtTimers(): void {
    if (this.s.timers.held) {
      return;
    }

    for (const movie of this.playing.values()) {
      movie.vm.lookAtTimers();
    }
  }

  /** Each movie's own loads done, as loadMovie and MovieClipLoader ask them. */
  settled(): Promise<void>[] {
    return [...this.playing.values()].map((movie) => movie.vm.settled());
  }

  /** The loaded movies' sounds, which play under this player's mixer, those unloaded in the frame among them. */
  soundHosts(): SoundHost[] {
    if (this.playing.size === 0 && this.unloaded.length === 0) {
      return NO_SOUND_HOSTS;
    }

    return [...this.playing.values(), ...this.unloaded].map((movie) => movie.vm.sounds);
  }

  /** The stream that paces the player, a movie's or `best` (media/sounds.ts, pacer). */
  pacer(best: StreamTimeline | null): StreamTimeline | null {
    for (const movie of this.playing.values()) {
      best = pacer(movie.vm.sounds, best);
    }

    return best;
  }

  /** Whole frames by which the device of a movie's stream of `rate` is ahead of its timeline, the most of any. */
  streamFrames(rate: number): number {
    let frames = 0;
    for (const movie of this.playing.values()) {
      frames = Math.max(frames, streamFrames(movie.vm.sounds, rate));
    }

    return frames;
  }

  /** The AVM1 movies' SharedObjects written, as the page may be going. */
  saveSharedObjects(): void {
    for (const movie of [...this.playing.values(), ...this.unloaded]) {
      movie.vm.saveSharedObjects();
    }
  }

  /** unloadAndStop of `root`, before its unload: its sounds and timers stop at once, before the frame it may still play. */
  stop(root: MovieClip): void {
    const movie = this.playing.get(root);
    if (movie) {
      stopTimelineSounds(movie.vm.sounds);
      movie.vm.streams.end();
      movie.vm.rt.shared.timers.clear();
    }
  }

  /** A nested AVM1 movie can outlive the Loader subtree that unloadAndStop stops. */
  stopCapture(root: MovieClip): void {
    this.playing.get(root)?.vm.capture.destroy();
  }

  /** `root`'s Loader lets go of it: it plays on or runs its unload handlers as `unloaded` says, and goes. */
  unload(root: MovieClip): void {
    const movie = this.playing.get(root);
    if (!movie) {
      return;
    }

    this.playing.delete(root);
    // A final script turn may still run, even if the player never advances again.
    movie.vm.capture.destroy();
    // One with an interval or a timeout to come plays no more frames.
    const timers = movie.vm.rt.shared.timers;
    this.unloaded.push({
      vm: movie.vm,
      state: movie.first !== null || timers.size > 0 ? "played" : this.ticked ? "unload" : "play",
    });
    timers.clear();
    this.s.avm1Input?.unloading(root);
    if (this.s.avm1Input?.remove(root)) {
      this.s.avm1Input = null;
    }
  }

  /**
   * The frame over: the movies unloaded in it go, or, listening, are kept
   * stopped; those kept go once nothing keeps them.
   */
  releaseUnloaded(): void {
    if (this.unloaded.length === 0) {
      return;
    }

    const batch = this.unloaded.splice(0);
    let next = 0;
    try {
      while (next < batch.length && !this.s.destroyed) {
        this.release(batch[next++]);
      }
    } finally {
      // What a throw, or a handler that had the host destroy the player, left: gone now.
      for (const movie of batch.slice(next)) {
        movie.vm.destroy(false);
      }
    }
  }

  /**
   * An unloaded movie at the frame's end. One with an unload handler (as it
   * is now, its last frame played) runs it and goes, though not before its
   * sends are delivered, as Flash delivers one its onUnload makes (adl, the
   * projector); one without is kept while it listens or sends.
   */
  private release(movie: UnloadedAvm1): void {
    const vm = movie.vm;
    if (movie.state === "listening" || movie.state === "sending") {
      if (this.keeps(vm)) {
        this.unloaded.push(movie);
      } else {
        vm.destroy(false);
      }

      return;
    }

    const handled = vm.hasUnloadHandler();
    try {
      if (handled && movie.state === "unload") {
        vm.runUnloadHandlers();
      }
    } catch (error) {
      // As the movie's own errors go: AVM1 has no event for them.
      this.s.tellHost(error);
    }

    if (this.s.destroyed || !this.keeps(vm) || (handled && vm.localPending === 0)) {
      vm.destroy(false);
      return;
    }

    if (handled) {
      movie.state = "sending";
      vm.closeForSends();
    } else {
      movie.state = "listening";
      vm.unloadFromLoader();
    }

    this.unloaded.push(movie);
  }

  /**
   * Whether an unloaded movie is kept: while it listens or has a send to
   * deliver, as Flash keeps it; never once its script stopped it for good.
   */
  private keeps(vm: Avm1): boolean {
    return !vm.stopped && (vm.localPending > 0 || this.s.localConnections.listening(vm));
  }

  /** The AVM1 movies stopped with the movie that loaded them (Scripting.halt). */
  halt(): void {
    for (const movie of [...this.playing.values(), ...this.unloaded]) {
      movie.vm.halted = true;
    }
  }

  /** All of them let go of with the player, the unloaded ones too. */
  destroy(): void {
    for (const movie of [...this.playing.values(), ...this.unloaded.splice(0)]) {
      movie.vm.destroy(false);
    }

    this.playing.clear();
    this.s.avm1Input = null;
  }
}
