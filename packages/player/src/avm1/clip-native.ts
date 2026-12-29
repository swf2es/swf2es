// The display object's side of its AVM1 object (docs/avm1.md, "Hosting AVM1
// objects"): a clip's, a button's or a text field's finds its children by
// name, `_root`, `_parent` and `_levelN`, and the display properties
// (display-properties.ts), after its own properties, as Ruffle's
// (https://github.com/ruffle-rs/ruffle) core/src/avm1/object/
// stage_object.rs has it: MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle
// LLC and Ruffle contributors; what a reference to one that is gone finds;
// and what a script's value names on the display list. Where adl parts from
// Ruffle, adl decides (docs/avm1.md, "Clips and paths").

import { avm1 } from "@swf2es/runtime";
import type { BitmapStore } from "../bitmap/bitmap.js";
import {
  ButtonObject,
  type Container,
  type DisplayObject,
  MovieClip,
  parentage,
} from "../display/display.js";
import type { Rect } from "../display/geometry.js";
import { avm1Coerce, BY_NAME, PROPERTIES } from "./display-properties.js";
import type { GeomHost } from "./globals/geom.js";
import { asciiLower, type ChildNames, childByName, namesOf } from "./paths.js";
import type { Avm1Swf, Handler } from "./swf.js";

type Value = avm1.Value;

/** What a movie's points are on: the stage, and the root whose space hitTest's are in. */
export interface ShownOn {
  readonly root: DisplayObject | null;
  readonly stage: DisplayObject | null;
}

/** What the clips' AVM1 faces ask of the player's AVM1 (avm1.ts). */
export interface Movie extends GeomHost {
  /** Level 0's clip. */
  readonly root: MovieClip;
  /** Whether an AS3 Loader holds this movie. */
  readonly hosted: boolean;
  /** The player's stage, and the main SWF's root: an AS3 one's, where its Loader holds this movie. */
  readonly shownOn: ShownOn;
  /** The main SWF's set of builtins. */
  readonly realm: avm1.Realm;
  /** The main SWF's version. */
  readonly version: number;
  /**
   * The SWF `d` is of, the nearest clip's: its version, URL and length,
   * which `getSWFVersion`, `_url` and `getBytesTotal` give, and its root.
   */
  swfOf(d: DisplayObject | null): Avm1Swf;
  /**
   * `_root` for code of `d`'s: its level, or the first clip up from it whose
   * `_lockroot` is set.
   */
  rootOf(d: DisplayObject): MovieClip;
  /** `d`'s path by slashes, from its level or the clip that locks its root, as `_target` has it. */
  slashPath(d: DisplayObject): string;
  /** The level `d` is, null for none. */
  levelOf(d: DisplayObject): number | null;
  /** Level `n`'s clip, null where there is none. */
  level(n: number): MovieClip | null;
  /** The clip `_levelN` names, null for none: none at all in a movie an AS3 Loader holds. */
  namedLevel(n: number): MovieClip | null;
  /** The dot path of `d`, as a clip converts to a string. */
  pathOf(d: DisplayObject): string;
  /** The stage's quality, "LOW" to "BEST". */
  quality: string;
  /** The stage's focus rectangle's, `_focusrect` up to SWF 5 and on the root. */
  focusRect: boolean;
  soundBufferTime: number;
  readonly capture: { attachAudio(clip: MovieClip, value: Value): void };
  /**
   * Whether getBounds has switched the invalid bounds it gives in another
   * clip's space to 6710886.4, which it does for good once code of SWF 8 or
   * later calls it, or any code under a root of SWF 8 or later.
   */
  newInvalidBounds: boolean;
  /** The objects whose scrollRect was set since the stage last rendered. */
  readonly scrollsSet: Set<DisplayObject>;
  /** The pointer's position on the stage. */
  readonly mouseX: number;
  readonly mouseY: number;
  /** The screen's pixels to a stage pixel, which `_xmouse` is measured in. */
  readonly pixelRatio: number;
  /** What `d` was last dragged over, its `_droptarget`; null for nothing. */
  dropTargetOf(d: DisplayObject): DisplayObject | null;
  /** `d` hidden by its `_visible`: the focus, if it has it, goes. */
  hidden(d: DisplayObject): void;
  /** attachBitmap: `store` shown in `parent` at AVM1 depth `depth`. */
  attachBitmap(parent: MovieClip, store: BitmapStore, depth: number, smoothing: boolean): void;
  /** startDrag: `d` follows the pointer, within `bounds` (left, top, right, bottom) where given. */
  startDrag(d: DisplayObject, lockCenter: boolean, bounds: number[] | null): void;
  stopDrag(): void;
  faceOf(d: DisplayObject): avm1.Avm1Object | null;
  /** `d` about to take another name: what scripts got of it, and in it, keeps its path. */
  renaming(d: DisplayObject): void;
  /** An object or path from the current action's target; null for no display object. */
  resolve(value: Value, version: number): DisplayObject | null;
  /** Whether `d` was removed from the display list, its AVM1 object a reference by path from then on. */
  removed(d: DisplayObject): boolean;
  /** The display object at a path now, as a removed clip's reference finds one again. */
  atPath(path: string): DisplayObject | null;
  /** What timeline actions do to `clip`. */
  timeline(clip: MovieClip): avm1.Timeline;
  /** attachMovie: the character exported as `name` placed as `instance` at AVM1 depth `depth`. */
  attachMovie(
    parent: MovieClip,
    name: string,
    instance: string,
    depth: number,
    init: avm1.Avm1Object | null,
  ): DisplayObject | null;
  /** createEmptyMovieClip: an empty clip as `instance` at AVM1 depth `depth`. */
  createEmptyMovieClip(parent: MovieClip, instance: string, depth: number): DisplayObject;
  /** createTextField: an empty text field as `instance` at AVM1 depth `depth`, at (x, y), width by height. */
  createTextField(
    parent: MovieClip,
    instance: string,
    depth: number,
    rect: [x: number, y: number, width: number, height: number],
  ): DisplayObject;
  /** duplicateMovieClip: `d` again as `name` at timeline depth `depth`. */
  duplicate(
    d: DisplayObject,
    name: string,
    depth: number,
    init: avm1.Avm1Object | null,
  ): DisplayObject | null;
  /** removeMovieClip: `d` removed, where a script may remove it. */
  remove(d: DisplayObject, version: number): void;
  /** A property of `d`'s AVM1 object set, which a text field bound to it shows. */
  propertyChanged(d: DisplayObject, name: string, value: Value, version: number): void;
  /** loadVariables: the variables at `url` set on `d`, `form`'s sent with them. */
  loadVariables(d: DisplayObject, url: string, form: avm1.UrlForm | null): void;
  /** loadMovie: the SWF or image at `url` into `d`, `form`'s variables sent with the request. */
  loadMovie(d: DisplayObject | number, url: string, form: avm1.UrlForm | null): void;
  /** unloadMovie: what `d` shows unloaded, and it left empty. */
  unloadMovie(d: DisplayObject): void;
}

/** `name` among the path properties: `_root`, `_parent`, `_global` from SWF 6, `_levelN` and `_flashN`. */
function pathProperty(face: ClipNative, name: string, version: number): Value | typeof avm1.ABSENT {
  if (version < 5) {
    return avm1.ABSENT;
  }

  const key = version > 6 ? name : asciiLower(name);
  const movie = face.movie;
  switch (key) {
    case "_root":
      return movie.faceOf(movie.rootOf(face.target)) ?? undefined;
    case "_parent": {
      const parent = movie.levelOf(face.target) !== null ? null : face.target.parent;
      return parent === null ? undefined : (give(scriptedAs(parent, version)) ?? undefined);
    }
    case "_global":
      return version >= 6 ? movie.realm.running.global : avm1.ABSENT;
  }

  if (!key.startsWith("_level") && !key.startsWith("_flash")) {
    return avm1.ABSENT;
  }

  const level = movie.namedLevel(levelOf(key.slice(6)));
  return level === null ? undefined : (movie.faceOf(level) ?? undefined);
}

/** `_levelN`'s N as Flash reads it: a sign and the digits up to anything else, wrapping. */
function levelOf(digits: string): number {
  const negative = digits.charCodeAt(0) === 0x2d;
  let n = 0;
  for (let i = negative ? 1 : 0; i < digits.length; i++) {
    const d = digits.charCodeAt(i) - 0x30;
    if (d < 0 || d > 9) {
      break;
    }

    n = (Math.imul(n, 10) + d) | 0;
  }

  return negative ? -n | 0 : n;
}

/** `d`'s AVM1 side, null for one without. */
export function nativeOf(d: DisplayObject): ClipNative | null {
  const native = d.avm1?.display;
  return native instanceof ClipNative ? native : null;
}

/** What `d` is to a script of `version`: up to SWF 5, whose only objects are clips, the clip it is in (Flash Player 32). */
export function scriptedAs(d: DisplayObject, version: number): DisplayObject {
  if (version <= 5) {
    while (!(d instanceof MovieClip) && d.parent !== null) {
      d = d.parent;
    }
  }

  return d;
}

/** `d`'s AVM1 object for a script to keep: a reference to it keeps the path `d` has now (ClipNative.given). */
export function give(d: DisplayObject): avm1.Avm1Object | null {
  const face = d.avm1;
  if (face !== null && face.display !== null) {
    face.display.given = true;
  }

  return face;
}

/** The clip `misses` watches, until it is asked for what it has not: null but as a load begins. */
let unasked: ClipNative | null = null;

/** Out of line, so that a clip's reads stay as short as they are for all others. */
function missed(clip: ClipNative, name: string): typeof avm1.ABSENT {
  // Its own conversion to a string asks for these, which Flash's asks no object for.
  if (clip === unasked && name !== "valueOf" && name !== "toString") {
    unasked = null;
  }

  return avm1.ABSENT;
}

/** Whether `run` asks `clip` for a member that neither it nor its children have. */
export function misses(clip: ClipNative, run: () => void): boolean {
  const outer = unasked;
  unasked = clip;
  try {
    run();
    return unasked !== clip;
  } finally {
    unasked = outer;
  }
}

/** The rectangle of a `scrollRect` never set to one. */
export const NO_SCROLL: Rect = Object.freeze({ xMin: 0, yMin: 0, xMax: 0, yMax: 0 });

/** A display object's side of its AVM1 object (runtime's DisplayNative). */
export class ClipNative implements avm1.DisplayNative {
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `ClipNative(${this.target.name})`;
  }

  readonly type: string;
  /** `_xscale` and `_yscale` as last set, given back as set while the scale is still theirs. */
  xscale: number | null = null;
  yscale: number | null = null;
  /** A clip's own `_focusrect` from SWF 6, null for the stage's. */
  focusRect: boolean | null = null;
  /** A clip's or a button's `tabIndex`, undefined for none. */
  tabIndex: number | undefined = undefined;
  /** Whether its `tabIndex` was read through the prototype's getter. */
  tabIndexRead = false;
  given = false;
  remembered = 0;
  /** Whether the page has ever listened to it (listeners.ts). */
  listened = false;
  /**
   * The path its references find a clip at once it is gone: where it was as
   * a script first got it, written as a rename or its removal would lose it.
   */
  kept: string | null = null;
  /**
   * parentage's count as the movie last walked from it to its level, -1
   * before; `gone` what it found.
   */
  walked = -1;
  gone = false;
  /**
   * parentage's count as nothing was last found at `kept`, -1 before: a
   * function of a removed loader's asks at each call (ScriptFunction).
   */
  private missed = -1;
  /** parentage's count as its path last found itself, -1 before. */
  private foundAt = -1;
  /** The last rectangle its `scrollRect` was set to, which one cleared comes back to. */
  scrollRect: Rect = NO_SCROLL;
  /** A clip's clip actions, from its place or the clip it duplicates; null for none. */
  handlers: Handler[] | null = null;
  /** The events of clip actions Flash could not read, which stop the SWF as one comes. */
  corrupt = 0;
  /** Whether a clip has no load to come on its first frame: it came, or the clip has no clip actions and no load filled it. */
  loaded = false;
  /** Whether its unload came. */
  unloaded = false;
  /** Whether it was removed with an unload handler, and stays until the next frame. */
  pending = false;
  /** The SWF whose blocks its clip actions are, its place's. */
  swf: Avm1Swf | null = null;
  /** `_lockroot`: whether it is `_root` for the code in it, as a SWF loaded into it has it. */
  lockroot = false;

  constructor(
    readonly movie: Movie,
    readonly target: DisplayObject,
  ) {
    this.type = target instanceof MovieClip ? "movieclip" : "object";
  }

  /** Whether the clip has clip actions, those Flash cannot read among them. */
  get acts(): boolean {
    return this.handlers !== null || this.corrupt !== 0;
  }

  get(name: string, version: number): Value | typeof avm1.ABSENT {
    // Ruffle's stage_object.rs: the path properties, then children, then the display properties.
    const magic = name.charCodeAt(0) === 0x5f;
    if (magic) {
      const p = pathProperty(this, name, version);
      if (p !== avm1.ABSENT) {
        return p;
      }
    }

    const child = childByName(this.target, name, version > 6);
    if (child !== null) {
      // An object without an AVM1 object of its own, a shape's, is its parent's.
      return give(scriptedAs(child, version)) ?? give(this.target) ?? undefined;
    }

    if (magic) {
      const property = BY_NAME.get(asciiLower(name));
      if (property !== undefined) {
        return property.get(this, version);
      }
    }

    return unasked === null ? avm1.ABSENT : missed(this, name);
  }

  hasProperty(name: string): boolean {
    return name.charCodeAt(0) === 0x5f && BY_NAME.has(asciiLower(name));
  }

  set(name: string, value: Value, version: number): boolean {
    if (name.charCodeAt(0) !== 0x5f) {
      return false;
    }

    const property = BY_NAME.get(asciiLower(name));
    if (property === undefined) {
      return false;
    }

    property.set?.(this, value, version);
    return true;
  }

  changed(name: string, value: Value, version: number): void {
    this.movie.propertyChanged(this.target, name, value, version);
  }

  keys(out: string[]): void {
    const d = this.target;
    if (d instanceof MovieClip || d instanceof ButtonObject) {
      const children = d.children;
      for (let i = children.length - 1; i >= 0; i--) {
        if (children[i].name !== "") {
          out.push(children[i].name);
        }
      }
    }
  }

  path(): string {
    return this.movie.pathOf(this.target);
  }

  live(): avm1.Avm1Object | null {
    if (!this.movie.removed(this.target)) {
      return this.movie.faceOf(this.target);
    }

    if (this.missed === parentage.changes) {
      return null;
    }

    const path = this.kept;
    const d = path === null ? null : this.movie.atPath(path);
    if (d === null || d === this.target) {
      this.missed = parentage.changes;
      return null;
    }

    return this.movie.faceOf(d);
  }

  found(): avm1.Avm1Object | null {
    const { movie, target } = this;
    if (this.foundAt !== parentage.changes && movie.removed(target)) {
      return this.live();
    }

    if (this.atItsPath()) {
      return movie.faceOf(target);
    }

    const { parent } = target;
    if (parent !== null && nativeOf(parent)?.atItsPath()) {
      const first = this.namesOf(parent).at(target);
      if (first !== null) {
        return movie.faceOf(first);
      }
    }

    // Flash reads the path again: "" finds what holds it. One with `/` or `:` is not followed.
    const path = movie.pathOf(target);
    const at = /[/:]/.test(path) ? null : movie.atPath(path.replace(/(?<!\.)\.$/, ""));
    return at === null ? null : movie.faceOf(at);
  }

  /** Whether its path finds itself, its name and those of the clips around it each the first in its parent. */
  private atItsPath(): boolean {
    if (this.foundAt === parentage.changes) {
      return true;
    }

    // A level's parent is no clip.
    const { movie, target } = this;
    const holder = target.parent === null ? null : nativeOf(target.parent);
    const finds =
      holder === null
        ? movie.levelOf(target) !== null
        : this.namesOf(target.parent as Container).at(target) === target && holder.atItsPath();
    if (!finds) {
      return false;
    }

    this.foundAt = parentage.changes;
    return true;
  }

  private namesOf(parent: Container): ChildNames {
    return namesOf(parent, this.movie.version > 6);
  }

  samePath(other: avm1.DisplayNative): boolean {
    let a: DisplayObject | null = this.target;
    let b = other.target as DisplayObject | null;
    while (a !== b) {
      if (
        a === null ||
        b === null ||
        a.name !== b.name ||
        this.movie.levelOf(a) !== null ||
        this.movie.levelOf(b) !== null
      ) {
        return false;
      }

      a = a.parent;
      b = b.parent;
    }

    return true;
  }

  property(index: number, version: number): Value {
    const p = PROPERTIES[index];
    return p === undefined ? undefined : p[1].get(this, version);
  }

  setProperty(index: number, value: Value, version: number): boolean {
    const p = PROPERTIES[index];
    if (p === undefined) {
      return false;
    }

    if (p[1].set === null) {
      avm1Coerce(index, value, version);
    } else {
      p[1].set(this, value, version);
    }

    return true;
  }
}

/** The display object of `self`, a clip's AVM1 object, where it is one's. */
export function clipOf(self: Value): MovieClip | null {
  if (!(self instanceof avm1.Avm1Object) || self.display === null) {
    return null;
  }

  const live = self.display.live();
  const d = live?.display?.target;
  return d instanceof MovieClip ? d : null;
}

/** The clip a method was called on, or the one in its place since: what a path given as text is read from. */
export function calledOn(self: Value): DisplayObject | null {
  const d = self instanceof avm1.Avm1Object ? self.display?.live()?.display?.target : null;
  return (d as DisplayObject | undefined) ?? null;
}

/**
 * What is at the path of `self`, a clip, a button or a field, which the
 * methods that take a clip by its path act on (Flash Player 32).
 */
export function foundOf(self: Value): DisplayObject | null {
  const d = self instanceof avm1.Avm1Object ? self.display?.found()?.display?.target : null;
  return (d as DisplayObject | undefined) ?? null;
}

/** The display object a method's argument names from `start`: what is at the path of a clip's AVM1 object, or a path. */
export function targetOf(
  movie: Movie,
  start: DisplayObject,
  value: Value,
  version: number,
): DisplayObject | null {
  if (value instanceof avm1.Avm1Object && value.display !== null) {
    return (value.display.found()?.display?.target as DisplayObject | undefined) ?? null;
  }

  const path = avm1.stringOf(value, version);
  const from = movie.faceOf(start);
  const cx = movie.realm.shared.current;
  if (path === "" || from === null || cx === null) {
    return null;
  }

  const object = avm1.targetPath(cx, from, path, true, false, version);
  const d = object?.display?.target;
  return d === undefined ? null : (d as DisplayObject);
}
