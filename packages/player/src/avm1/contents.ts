// What a load shows in a clip of an AVM1 movie: the clip emptied of what it
// showed, given the SWF's timeline or an image's frame, and its load event
// sent as the next frame comes (docs/avm1.md, "Loading movies"). Which load
// comes when is loads.ts's.
import { ClipEvent } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import { EMPTY_TIMELINE, type MovieClip, TRANSFORM } from "../display/display.js";
import { stopMoviesSounds } from "../media/sounds.js";
import type { Avm1 } from "./avm1.js";
import { NO_SCROLL, nativeOf } from "./clip-native.js";
import type { Avm1Swf } from "./swf.js";

/** What loads have put in a movie's clips. */
export class Contents {
  /** What each clip a load filled shows, the SWF whose root it plays: written here alone. */
  readonly shown = new WeakMap<MovieClip, Avm1Swf>();
  /** The clips loads filled since the last frame, whose first frame comes with the next. */
  private readonly filled: MovieClip[] = [];

  constructor(private readonly movie: Avm1) {}

  /** What a load has `clip` show; undefined where none has filled it. */
  of(clip: MovieClip): Avm1Swf | undefined {
    return this.shown.get(clip);
  }

  /**
   * `target` made to show `swf`, as Flash keeps a clip a load fills: what
   * it showed taken off, references to it kept by their paths, and its
   * timeline the SWF's root's, before its first frame, which it enters as
   * the next frame plays; one without a library shows nothing. It is the
   * newest clip then, whose events come before the others', emptied by an
   * unload too, but a level's keeps its place among them (Flash Player 32).
   * What a script makes in it is of `library`'s SWF.
   */
  fill(
    target: MovieClip,
    swf: Avm1Swf,
    frames = EMPTY_TIMELINE,
    library = swf.library ?? target.library,
  ): void {
    const { movie } = this;
    // What it showed goes: a loaded movie's sounds with it. An arrival fills the clip twice,
    // empty first, and the empty movie, or a clip never loaded into, has no sounds of its own.
    if (this.shown.get(target)?.library) {
      stopMoviesSounds(movie.sounds, target);
    }

    movie.capture.removed(target);
    movie.streams.removed(target);
    for (const child of target.children) {
      movie.removals.markPaths(child);
      target.library.sounds?.removed(child);
    }

    movie.rt.shared.removals++;
    target.replaceTimeline(swf.library?.root ?? frames, library);

    if (target === movie.root) {
      movie.replaceMain(swf);
    }

    this.shown.set(target, swf);
    swf.root = target;
    movie.events.newEntry(target);
    const native = nativeOf(target);
    if (native !== null) {
      native.loaded = false;
      native.unloaded = false;
      native.pending = false;
    }

    if (target.totalFrames > 0) {
      this.filled.push(target);
    }

    movie.clips.renew(target);
  }

  /**
   * `target` unloaded, before it shows another movie or none: its
   * children's unload events and its own run, and then all scripts gave it
   * goes, whatever its attributes, its registered class too, as Flash
   * Player 32 empties a clip: a function saved from what it showed finds
   * nothing on it. False where an unload event removed it.
   */
  empty(target: MovieClip): boolean {
    const { movie } = this;
    movie.removals.unload(target);
    movie.queue.run();
    if (movie.removed(target)) {
      return false;
    }

    const face = target.avm1;
    if (face !== null) {
      for (const p of face.ownProperties()) {
        face.remove(p);
      }

      face.handlers = 0;
      if (face.display !== null) {
        face.display.remembered = 0;
      }

      const proto = movie.builtinsOf(movie.swfOf(target)).clipPrototype();
      face.define("__proto__", proto, avm1.DONT_ENUM | avm1.DONT_DELETE);
      const watchers = face.watchers;
      if (watchers !== null) {
        watchers.length = 0;
        watchers.changed?.(null);
      }
    }

    this.clearEffects(target);
    return true;
  }

  /**
   * `target`'s object given the prototype of the clips of `swf`, which a
   * load has filled it with, in place of the one it got as it was emptied
   * (Flash Player 32), where the two sets of builtins differ and no script
   * has given it another since.
   */
  givePrototype(target: MovieClip, swf: Avm1Swf): void {
    const { movie } = this;
    const face = target.avm1;
    if (face === null || movie.sets.length === 1) {
      return;
    }

    const given = face.exact("__proto__")?.value;
    if (movie.sets.some((set) => set.late !== swf.late && set.clipPrototype() === given)) {
      const proto = movie.builtinsOf(swf).clipPrototype();
      face.define("__proto__", proto, avm1.DONT_ENUM | avm1.DONT_DELETE);
      face.watchers?.changed?.(null);
    }
  }

  /**
   * What `target` was drawn with taken off, whether a script or its place
   * gave it, as Flash Player 32 and adl empty a clip for a load, before its
   * onLoadStart, or for an unload; one hidden shows again, and one that was
   * masked or a mask is neither. Its place and colour stay, and so do its
   * filters and cacheAsBitmap where the SWF it is placed in is of version 9
   * or later, but no level's. What a script gives it from then on outlives
   * the load.
   */
  private clearEffects(target: MovieClip): void {
    target.scrollRect = null;
    if (target.scroll !== null) {
      target.scroll = null;
      target.invalidate(TRANSFORM);
    }

    target.setBlendMode("normal");
    target.unmask();
    if (!target.visible) {
      target.setVisible(true);
    }

    // A level is placed in no SWF.
    const parent = this.movie.levels.levelOf(target) !== null ? null : target.parent;
    if (parent === null || this.movie.swfOf(parent).version < 9) {
      target.filters = [];
      target.setCachedAsBitmap(false);
    }

    const native = nativeOf(target);
    if (native !== null) {
      native.scrollRect = NO_SCROLL;
      native.focusRect = null;
    }
  }

  /**
   * The load events of the clips that loads filled since the last frame, in
   * the order they came, before any clip's enterFrame (Flash Player 32).
   */
  dispatchLoads(): void {
    const { movie } = this;
    for (const clip of this.filled) {
      const native = nativeOf(clip);
      if (
        native !== null &&
        !native.loaded &&
        clip.totalFrames > 0 &&
        clip !== movie.root &&
        !movie.removed(clip)
      ) {
        native.loaded = true;
        movie.events.dispatch(clip, ClipEvent.load);
      }
    }

    this.filled.length = 0;
  }
}
