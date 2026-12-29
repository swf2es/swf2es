// The levels of an AVM1 movie: the main SWF's root, level 0, and the clips
// loadMovieNum and its like load into; and what code finds from them, its
// `_root` and the paths of clips (docs/avm1.md, "Clips and paths"), as
// Ruffle's (https://github.com/ruffle-rs/ruffle) get_or_create_level and
// avm1_root have them: MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import { type DisplayObject, EMPTY_TIMELINE, MovieClip, parentage } from "../display/display.js";
import type { Avm1 } from "./avm1.js";
import { nativeOf } from "./clip-native.js";
import { atPath, pathOf, slashPathOf } from "./paths.js";

/** The levels of a movie, by number, and each one's number. */
export class Levels {
  private readonly clips = new Map<number, MovieClip>();
  private readonly numbers = new WeakMap<DisplayObject, number>();
  private readonly levelNumber = (d: DisplayObject) => this.levelOf(d);

  constructor(private readonly movie: Avm1) {}

  /** `clip` is level `n` from now on. */
  add(n: number, clip: MovieClip): void {
    this.clips.set(n, clip);
    this.numbers.set(clip, n);
    parentage.changes++;
  }

  /** Level `n`'s clip, null where there is none. */
  level(n: number): MovieClip | null {
    return this.clips.get(n) ?? null;
  }

  /**
   * The clip `_levelN` names: none in a movie an AS3 Loader holds, whose
   * root is `_root` alone, as Flash Player 32 has `_level0` undefined there.
   */
  namedLevel(n: number): MovieClip | null {
    return this.movie.hosted ? null : this.level(n);
  }

  /** Level `n`'s clip, an empty one made where there is none. */
  levelToLoad(n: number): MovieClip {
    return this.level(n) ?? this.make(n);
  }

  /**
   * A level of an empty clip, the main SWF's, on the stage at depth `n`,
   * above those below it, as a load into a level makes one before what it
   * loads arrives (Ruffle's get_or_create_level).
   */
  private make(n: number): MovieClip {
    const { movie } = this;
    const { root } = movie;
    const clip = new MovieClip(EMPTY_TIMELINE, root.library);
    // A root as the main SWF's is: what is in it takes the pointer, and shape tests meet it.
    clip.avm1Root = true;
    this.add(n, clip);
    root.parent?.placeAtDepth(clip, n);
    movie.faces.made(clip);
    // It plays among the clips from its load's answer (fill), when Flash makes the level.
    movie.clips.holdLast();
    return clip;
  }

  /** The level `d` is, null for a display object that is none. */
  levelOf(d: DisplayObject): number | null {
    return this.numbers.get(d) ?? null;
  }

  /** The levels' clips, by number, the lowest first. */
  levelClips(): MovieClip[] {
    return [...this.clips.entries()].sort(([a], [b]) => a - b).map(([, clip]) => clip);
  }

  /** Whether `d` is on none of them: Avm1.removed's walk up from it. */
  off(d: DisplayObject): boolean {
    let top = d;
    while (top.parent !== null && !this.numbers.has(top)) {
      top = top.parent;
    }

    return !this.numbers.has(top) || this.clips.get(this.numbers.get(top) ?? -1) !== top;
  }

  /**
   * `_root` for code of `d`'s: the first clip from it up whose `_lockroot`
   * is set, else its level (Ruffle's avm1_root); level 0 for one off the
   * display list. A SWF's lock on a clip of its own counts from SWF 7,
   * on one a SWF was loaded into in any (Flash Player 32).
   */
  rootOf(d: DisplayObject): MovieClip {
    for (let o: DisplayObject | null = d; o !== null; o = o.parent) {
      if (
        o instanceof MovieClip &&
        (this.numbers.has(o) || (nativeOf(o)?.lockroot && this.locksFrom(o, 7)))
      ) {
        return this.movie.removed(o) ? this.movie.root : o;
      }
    }

    return this.movie.root;
  }

  /** Whether a SWF was loaded into `clip`, or it is of one of `version` or later. */
  private locksFrom(clip: MovieClip, version: number): boolean {
    return this.movie.contents.of(clip) !== undefined || this.movie.swfOf(clip).version >= version;
  }

  /** The display object at a path now, as a removed clip's reference finds one again. */
  atPath(path: string): DisplayObject | null {
    const { movie } = this;
    return atPath(path, (n) => this.level(n), movie.version > 6, movie.hosted);
  }

  /** The dot path of `d`, as a clip converts to a string. */
  pathOf(d: DisplayObject): string {
    return pathOf(d, this.levelNumber, this.movie.hosted);
  }

  /**
   * `_target`'s path of `d`: from the first clip up whose `_lockroot` is
   * set, itself `/`, where that clip is of a SWF 8 or later or one was
   * loaded into it, else from its level (Flash Player 32).
   */
  slashPath(d: DisplayObject): string {
    let locked: DisplayObject | null = d;
    while (locked !== null && !this.numbers.has(locked) && !nativeOf(locked)?.lockroot) {
      locked = locked.parent;
    }

    const from = locked instanceof MovieClip && this.locksFrom(locked, 8) ? locked : null;
    return slashPathOf(d, (o) => (o === from ? 0 : this.levelOf(o)));
  }
}
