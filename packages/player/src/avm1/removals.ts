// What leaves the display list of an AVM1 movie: the unload events of the
// clips, the ones with a handler for it kept until it has run, and the
// paths that references to what is gone go by from then on (docs/avm1.md,
// "Clips and paths" and "Clip events and buttons").
import { ClipEvent } from "@swf2es/format";
import {
  ButtonObject,
  Container,
  type DisplayObject,
  MovieClip,
  parentage,
} from "../display/display.js";
import type { Avm1 } from "./avm1.js";
import { nativeOf } from "./clip-native.js";
import { ON_UNLOAD } from "./handlers.js";
import { under } from "./paths.js";

/** The display objects leaving a movie, and those kept for their unload handlers. */
export class Removals {
  /** The clips removed with an unload handler, kept until the next frame. */
  private readonly pending: DisplayObject[] = [];

  constructor(private readonly movie: Avm1) {}

  /** How many are kept now. */
  get kept(): number {
    return this.pending.length;
  }

  /** A display object about to leave the display list: its unload, and where it and what is in it are. */
  removing(d: DisplayObject): void {
    const focused = this.movie.focusTracker.focusedObject;
    if (focused !== null && (focused === d || under(focused, d))) {
      this.movie.focus(null);
    }

    this.markPaths(d);
    this.unload(d);
  }

  /** `d` and what is in it unloaded, the children first, each clip's unload dispatched once. */
  unload(d: DisplayObject): void {
    const { movie } = this;
    // Code running on a clip in it returns after the call that removed it.
    movie.rt.shared.removals++;
    movie.bindings.unloaded(d);
    movie.streams.unloaded(d);
    if (d instanceof MovieClip && (d === movie.root || movie.contents.of(d) !== undefined)) {
      movie.capture.unload(movie.swfOf(d));
    }

    if (d instanceof Container && d.children.length > 0) {
      for (const child of [...d.children]) {
        this.unload(child);
      }
    }

    const native = nativeOf(d);
    if (d instanceof MovieClip && native !== null && !native.unloaded) {
      native.unloaded = true;
      if (!movie.callbacks.direct || movie.queue.running) {
        movie.events.dispatch(d, ClipEvent.unload);
      }
    }
  }

  /**
   * Whether `d`, being removed, stays until what removes it has run: a clip
   * with an unload handler, a clip event's or, from SWF 6, an onUnload
   * anywhere on its object, or one with such a clip in it, as Flash keeps
   * it to run them. Its unload and theirs come now, but where a callback the
   * queue did not call removes it (unqueued).
   */
  keeps(d: DisplayObject): boolean {
    if (this.movie.swfOf(d).version < 5 || nativeOf(d)?.pending || !this.delays(d)) {
      return false;
    }

    const mark = (o: DisplayObject) => {
      const native = nativeOf(o);
      if (native !== null) {
        native.pending = true;
      }

      if (o instanceof Container) {
        for (const child of o.children) {
          mark(child);
        }
      }
    };
    mark(d);
    this.unload(d);
    this.pending.push(d);
    return true;
  }

  /** Whether `d` or a clip in it has an unload handler, or the page's listener for one (listeners.ts). */
  delays(d: DisplayObject): boolean {
    const native = nativeOf(d);
    if (d instanceof MovieClip && native !== null) {
      if (native.handlers?.some((h) => h.events & ClipEvent.unload)) {
        return true;
      }

      if (this.movie.methodVersion(d) >= 6 && this.movie.handlers.has(d, ON_UNLOAD)) {
        return true;
      }
    }

    return (
      d instanceof Container &&
      d.children.length > 0 &&
      d.children.some((child) => this.delays(child))
    );
  }

  /** The clips kept for their unload handlers go, but the first `kept` of them. */
  drop(kept = 0): void {
    if (this.pending.length <= kept) {
      return;
    }

    for (const d of this.pending.splice(kept)) {
      const parent = d.parent;
      if (parent instanceof Container) {
        this.markPaths(d);
        this.movie.rt.shared.removals++;
        parent.removeChild(d);
        parent.library?.sounds?.removed(d);
      }
    }
  }

  /** `d` leaving the display list: the paths references to it and to what is in it keep. */
  markPaths(d: DisplayObject): void {
    this.movie.capture.removed(d);
    this.movie.streams.removed(d);
    this.keepPath(d);
    if (d instanceof MovieClip || d instanceof ButtonObject) {
      for (let i = 0; i < d.children.length; i++) {
        this.markPaths(d.children[i]);
      }
    }
  }

  /** What scripts got of `d` and of what is in it by now keeps its path, which a new name of `d`'s changes. */
  renaming(d: DisplayObject): void {
    // A level's name is in no path.
    if (this.movie.levels.levelOf(d) === null) {
      this.keepGiven(d);
      // What is at a path is another object from now on (ClipNative.live).
      parentage.changes++;
    }
  }

  private keepGiven(d: DisplayObject): void {
    if (nativeOf(d)?.given) {
      this.keepPath(d);
    }

    if (d instanceof MovieClip || d instanceof ButtonObject) {
      for (const child of d.children) {
        this.keepGiven(child);
      }
    }
  }

  /** The path references to `d` find a clip at once it is gone, where they have none yet. */
  private keepPath(d: DisplayObject): void {
    const native = nativeOf(d);
    if (native !== null && native.kept === null) {
      native.kept = this.movie.levels.pathOf(d);
    }
  }
}
