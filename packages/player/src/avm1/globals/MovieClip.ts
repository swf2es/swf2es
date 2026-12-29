// MovieClip's AS2 face over the player's display objects (docs/avm1.md,
// "Hosting AVM1 objects"): a clip's, a button's or a text field's AVM1
// object finds its children by name, `_root`, `_parent` and `_levelN`, and
// the display properties `_x` to `_ymouse`, after its own properties; and
// MovieClip's methods, as Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/object/stage_object.rs and globals/movie_clip.rs have them:
// MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle
// contributors. Where adl parts from Ruffle, adl decides (docs/avm1.md,
// "Clips and paths").

import { IDENTITY } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import type { BitmapStore } from "../../bitmap/bitmap.js";
import {
  boxIn,
  cutToTwips,
  extentThrough,
  hitsPoint,
  NOTHING_TWIPS,
  ownTwips,
  scalesForSize,
  toStage,
} from "../../display/bounds.js";
import { type Edges, hitsBox, hitsObject } from "../../display/box-hits.js";
import {
  ButtonObject,
  CONTENT,
  type Container,
  type DisplayObject,
  EMPTY_TIMELINE,
  fieldOffset,
  MovieClip,
  parentage,
  TextObject,
  TRANSFORM,
} from "../../display/display.js";
import { apply, type Rect } from "../../display/geometry.js";
import { qualitySet } from "../../display/picture.js";
import { cached } from "../../display/shapeobject.js";
import { invertTwips, pointerIn, toStageTwips, transformTwips } from "../../display/twips.js";
import type { Builtins } from "../builtins.js";
import { asciiLower, type ChildNames, childByName, namesOf, slashPathOf } from "../paths.js";
import type { Avm1Swf, Handler } from "../swf.js";
import { blendModeOf, storeOf } from "./BitmapData.js";
import { drawingMethods } from "./drawing.js";
import { filtersProperty } from "./filters.js";
import { assignTransform, type GeomHost, transformOf } from "./geom.js";
import { makeGeom } from "./geometry.js";
import { formVars } from "./LoadVars.js";
import { type SwfHost, touchFrom9 } from "./touch.js";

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

/** AVM1's depths are the timeline's less this, as Flash gives them to scripts. */
export const DEPTH_BIAS = 16384;
/** The highest timeline depth scripts swap to and find clips at, 2^31 - 16777220, as Ruffle has it. */
export const MAX_DEPTH = 2130706428;
/** The depth scripts read of a timeline depth, which wrapped as the bias was added (Flash 32). */
export const scriptDepth = (depth: number): number => (depth - DEPTH_BIAS) | 0;

/**
 * The depth Flash gives the root of an AVM1 movie an AS3 Loader holds,
 * -77824 to its getDepth (the corpus's mixed_avm/avm2_loads_avm1).
 */
const LOADER_DEPTH = -0xf000;

/** A number cast to an int as x86 casts one: cut toward zero, NaN and what does not fit -2^31. */
const castInt = (n: number): number =>
  n > -2147483649 && n < 2147483648 ? Math.trunc(n) : -2147483648;

/** A pixel value in whole twips, as Flash keeps positions. */
const twips = (px: number): number => castInt(px * 20);

/** A value as a property set takes it: a number, or none for undefined, null or NaN, which leave the property be. */
function numberOf(value: Value, version: number): number | null {
  if (value === undefined || value === null) {
    return null;
  }

  const n = avm1.toNumber(value, version);
  return Number.isNaN(n) ? null : n;
}

/** An object's width, or its height, in its parent's space, whole twips as Flash reports it. */
const size = (d: DisplayObject, horizontal: boolean): number =>
  extentThrough(d, d.matrix, horizontal) / 20;

/** Move a display object, by a copy of its matrix, and have it drawn again. */
function moveTo(d: DisplayObject, x: number | null, y: number | null): void {
  d.touch();
  const before = d.matrix;
  const m = { ...before, tx: x ?? before.tx, ty: y ?? before.ty };
  // The same place set again is no move.
  if (m.tx !== before.tx || m.ty !== before.ty) {
    d.moving(before);
  }

  d.matrix = m;
  d.invalidate(TRANSFORM, d.space === null);
}

/** `at` in pixels moved by `offset` in twips, summed in twips as Flash keeps positions. */
function withOffset(at: number, offset: number): number {
  return offset === 0 ? at : (at * 20 + offset) / 20;
}

/** A property: its getter, and its setter, null for a read-only one. */
interface DisplayProperty {
  get(face: ClipNative, version: number): Value;
  set: ((face: ClipNative, value: Value, version: number) => void) | null;
}

/** An alpha as Flash keeps it, an 8.8 multiplier: the percentage's 256ths cut toward zero, in 16 bits. */
function alphaOf(percent: number): number {
  const n = castInt(percent * 2.56);
  return (n << 16) >> 16;
}

/**
 * The scale of a percentage: the one a clip has now where that reads as
 * `percent`, as a hundredth of a hundredfold misses some by a last digit,
 * and `_xscale = _xscale` changes nothing in Flash.
 */
function factorOf(percent: number, now: number): number {
  return percent === now * 100 ? now : percent / 100;
}

/**
 * The display properties, in GetProperty's and SetProperty's order: `_x`
 * is 0, `_ymouse` 21.
 */
const PROPERTIES: [string, DisplayProperty][] = [
  // A text field's are its box's corner (fieldOffset), as adl reads and sets them.
  [
    "_x",
    {
      get: (f) => withOffset(f.target.matrix.tx, fieldOffset(f.target)[0]),
      set(f, value, version) {
        const n = numberOf(value, version);
        if (n !== null) {
          moveTo(f.target, (twips(n) - fieldOffset(f.target)[0]) / 20, null);
        }
      },
    },
  ],
  [
    "_y",
    {
      get: (f) => withOffset(f.target.matrix.ty, fieldOffset(f.target)[1]),
      set(f, value, version) {
        const n = numberOf(value, version);
        if (n !== null) {
          moveTo(f.target, null, (twips(n) - fieldOffset(f.target)[1]) / 20);
        }
      },
    },
  ],
  [
    "_xscale",
    {
      get: (f) =>
        f.xscale !== null && f.target.scaleX === f.xscale / 100 ? f.xscale : f.target.scaleX * 100,
      set(f, value, version) {
        const n = numberOf(value, version);
        if (n !== null) {
          f.target.touch();
          setScaleX(f, factorOf(n, f.target.scaleX), n);
        }
      },
    },
  ],
  [
    "_yscale",
    {
      get: (f) =>
        f.yscale !== null && f.target.scaleY === f.yscale / 100 ? f.yscale : f.target.scaleY * 100,
      set(f, value, version) {
        const n = numberOf(value, version);
        if (n !== null) {
          f.target.touch();
          setScaleY(f, factorOf(n, f.target.scaleY), n);
        }
      },
    },
  ],
  [
    "_currentframe",
    {
      // A clip a script made empty enters no frame: Flash Player 32 traces 0
      // for it however it is played, sent or left for frames.
      get: (f) =>
        f.target instanceof MovieClip
          ? f.target.timeline === EMPTY_TIMELINE
            ? 0
            : f.target.currentFrame
          : undefined,
      set: null,
    },
  ],
  [
    "_totalframes",
    { get: (f) => (f.target instanceof MovieClip ? f.target.totalFrames : undefined), set: null },
  ],
  [
    "_alpha",
    {
      get: (f) => (f.target.colorTransform?.aMul ?? 1) * 100,
      set(f, value, version) {
        const n = numberOf(value, version);
        if (n !== null) {
          const d = f.target;
          d.touch();
          const aMul = Number.isFinite(n) ? alphaOf(n) / 256 : 0;
          d.colorTransform = { ...(d.colorTransform ?? IDENTITY_COLOR), aMul };
          d.invalidate(TRANSFORM);
        }
      },
    },
  ],
  [
    "_visible",
    {
      get: (f) => f.target.visible,
      set(f, value, version) {
        // A number, as in Flash 4: "false" is NaN, which leaves it be.
        const n = numberOf(value, version);
        if (n !== null) {
          f.target.setVisible(n !== 0);
          if (n === 0) {
            f.movie.hidden(f.target);
          }
        }
      },
    },
  ],
  [
    "_width",
    {
      get: (f) => size(f.target, true),
      set(f, value, version) {
        const n = numberOf(value, version);
        if (n !== null) {
          setSize(f, n, true);
        }
      },
    },
  ],
  [
    "_height",
    {
      get: (f) => size(f.target, false),
      set(f, value, version) {
        const n = numberOf(value, version);
        if (n !== null) {
          setSize(f, n, false);
        }
      },
    },
  ],
  [
    "_rotation",
    {
      get: (f) => f.target.rotation,
      set(f, value, version) {
        const n = numberOf(value, version);
        if (n !== null) {
          f.target.touch();
          f.target.setRotation(n);
        }
      },
    },
  ],
  ["_target", { get: (f) => f.movie.slashPath(f.target), set: null }],
  [
    "_framesloaded",
    {
      // -1 for a load's root in error, which has -1 bytes, and while it still comes.
      get: (f) => {
        if (!(f.target instanceof MovieClip)) {
          return undefined;
        }

        const swf = f.movie.swfOf(f.target);
        const none = swf.length < 0 || swf.loading !== null;
        return swf.root === f.target && none ? -1 : f.target.totalFrames;
      },
      set: null,
    },
  ],
  [
    "_name",
    {
      get: (f) => f.target.name,
      set(f, value, version) {
        const name = avm1.stringOf(
          version >= 7 && typeof value === "number" && Number.isNaN(value) ? 0 : value,
          version,
        );
        if (name !== f.target.name) {
          f.movie.renaming(f.target);
          f.target.rename(name);
        }
      },
    },
  ],
  [
    "_droptarget",
    {
      // The slash path of what it was last dragged over, from its level whatever clip locks the
      // root, as `_target`'s is not (Flash Player 32); "" for nothing, in every version (adl;
      // Ruffle: undefined up to SWF 5).
      get: (f) => {
        const over = f.movie.dropTargetOf(f.target);
        return over === null ? "" : slashPathOf(over, (d) => f.movie.levelOf(d));
      },
      set: null,
    },
  ],
  ["_url", { get: (f) => f.movie.swfOf(f.target).url, set: null }],
  [
    "_highquality",
    {
      // MEDIUM reads as LOW does (Flash Player 32, the AS3 stage's set to it).
      get: (f) => {
        const quality = f.movie.quality;
        return quality === "BEST" ? 2 : quality === "LOW" || quality === "MEDIUM" ? 0 : 1;
      },
      set(f, value, version) {
        if (value === undefined || value === null) {
          return;
        }

        const n = avm1.toNumber(value, version);
        if (!Number.isNaN(n)) {
          const quality = n > 1.5 ? "BEST" : n === 0 ? "LOW" : "HIGH";
          if (quality !== f.movie.quality) {
            f.movie.quality = quality;
            qualitySet(true);
          }
        }
      },
    },
  ],
  [
    "_focusrect",
    {
      get(f, version) {
        if (version <= 5) {
          return f.movie.focusRect ? 1 : 0;
        }

        return f.target === f.movie.root ? f.movie.focusRect : (f.focusRect ?? null);
      },
      set(f, value, version) {
        if (version <= 5 || f.target === f.movie.root) {
          if (value === undefined || value === null) {
            return;
          }

          const n = value instanceof avm1.Avm1Object ? 0 : avm1.toNumber(value, version);
          if (!Number.isNaN(n)) {
            f.movie.focusRect = n !== 0;
          }
        } else {
          f.focusRect =
            value === undefined || value === null ? null : avm1.toBoolean(value, version);
        }
      },
    },
  ],
  [
    "_soundbuftime",
    {
      get: (f) => f.movie.soundBufferTime,
      set(f, value, version) {
        if (value === undefined || value === null) {
          return;
        }

        const n = avm1.toNumber(value, version);
        if (!Number.isNaN(n)) {
          f.movie.soundBufferTime = castInt(n);
        }
      },
    },
  ],
  [
    "_quality",
    {
      get: (f) => f.movie.quality,
      set(f, value, version) {
        const quality = avm1.stringOf(value, version).toUpperCase();
        if (QUALITIES.includes(quality)) {
          const changed = quality !== f.movie.quality;
          f.movie.quality = quality;
          qualitySet(changed);
        }
      },
    },
  ],
  ["_xmouse", { get: (f) => mouse(f.target, f.movie)[0], set: null }],
  ["_ymouse", { get: (f) => mouse(f.target, f.movie)[1], set: null }],
];

const QUALITIES = ["LOW", "MEDIUM", "HIGH", "BEST"];

/** A clip's colour transform where it has none. */
export const IDENTITY_COLOR = {
  rMul: 1,
  gMul: 1,
  bMul: 1,
  aMul: 1,
  rAdd: 0,
  gAdd: 0,
  bAdd: 0,
  aAdd: 0,
};

/** The display properties by name in lower case, which they are found by in any case. */
const BY_NAME = new Map(PROPERTIES.map(([name, p]) => [name, p]));

/** Whether `d` is on `stage`. */
function isOn(stage: DisplayObject | null, d: DisplayObject): boolean {
  let top = d;
  while (top.parent) {
    top = top.parent;
  }

  return top === stage;
}

/** The pointer in `d`'s space. */
const mouse = (d: DisplayObject, movie: Movie): [number, number] =>
  pointerIn(toStage(d, movie.root.parent), movie.mouseX, movie.mouseY, movie.pixelRatio);

/** Preserve explicit percentages without a divide/multiply round trip; size setters supply factors. */
function setScaleX(f: ClipNative, s: number, percent = s * 100): void {
  f.target.setScaleX(s);
  f.xscale = percent;
}

function setScaleY(f: ClipNative, s: number, percent = s * 100): void {
  f.target.setScaleY(s);
  f.yscale = percent;
}

/**
 * `_width` or `_height` set, as adl sets them, by both scales
 * (`scalesForSize`). A negative value changes nothing.
 */
function setSize(f: ClipNative, value: number, horizontal: boolean): void {
  if (value < 0) {
    return;
  }

  const d = f.target;
  d.touch();
  // A field's own size is the value, in whole twips, whatever its scale (the corpus's
  // `movieclip_create_text_field` and `edittext_width_height`).
  if (d instanceof TextObject) {
    if (horizontal) {
      d.width = twips(value) / 20;
    } else {
      d.height = twips(value) / 20;
    }

    // Before the fit, which leaves a field of no autoSize alone.
    d.invalidate(CONTENT);
    d.fit();
    return;
  }

  const [sx, sy] = scalesForSize(d, value, horizontal);
  d.setScales(sx, sy);
  f.xscale = sx * 100;
  f.yscale = sy * 100;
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

/** A read-only property's value converted all the same, as SetProperty converts it. */
function avm1Coerce(index: number, value: Value, version: number): void {
  if (index <= 12 && value !== undefined && value !== null) {
    avm1.toNumber(value, version);
  } else if (index === 20 || index === 21) {
    avm1.toNumber(value, version);
  }
}

/** The display object of `self`, a clip's AVM1 object, where it is one's. */
function clipOf(self: Value): MovieClip | null {
  if (!(self instanceof avm1.Avm1Object) || self.display === null) {
    return null;
  }

  const live = self.display.live();
  const d = live?.display?.target;
  return d instanceof MovieClip ? d : null;
}

/** The clip a method was called on, or the one in its place since: what a path given as text is read from. */
function calledOn(self: Value): DisplayObject | null {
  const d = self instanceof avm1.Avm1Object ? self.display?.live()?.display?.target : null;
  return (d as DisplayObject | undefined) ?? null;
}

/**
 * What is at the path of `self`, a clip, a button or a field, which the
 * methods that take a clip by its path act on (Flash Player 32).
 */
function foundOf(self: Value): DisplayObject | null {
  const d = self instanceof avm1.Avm1Object ? self.display?.found()?.display?.target : null;
  return (d as DisplayObject | undefined) ?? null;
}

/**
 * The bounds of `d` in `target`'s space, or the invalid ones of nothing:
 * xMin, xMax, yMin and yMax on an object of no prototype, which is `==` to
 * null as it has no valueOf (Flash 32).
 */
function boundsObject(
  movie: Movie,
  d: DisplayObject,
  target: DisplayObject,
  lines: boolean,
  version: number,
): avm1.Avm1Object {
  if (!movie.newInvalidBounds && (version >= 8 || movie.version >= 8)) {
    movie.newInvalidBounds = true;
  }

  const own = ownTwips(d, lines);
  // The bounds of nothing go through the matrices only once switched, as Flash.
  const r =
    target === d || (own === null && !movie.newInvalidBounds)
      ? (own ?? NOTHING_TWIPS)
      : boxIn(own ?? NOTHING_TWIPS, d, target, movie.root.parent);
  const o = new avm1.Avm1Object();
  avm1.set(o, "xMin", r.xMin / 20, version);
  avm1.set(o, "xMax", r.xMax / 20, version);
  avm1.set(o, "yMin", r.yMin / 20, version);
  avm1.set(o, "yMax", r.yMax / 20, version);
  return o;
}

/**
 * A display object's `blendMode` on its class's prototype, of `flags`: its
 * mode's name; one set that is none leaves it as it was (the corpus's
 * movieclip_blend_mode_property, adl for a button's).
 */
export function blendModeProperty(
  realm: avm1.Realm,
  proto: avm1.Avm1Object,
  flags: number,
  targetOf: (self: avm1.Avm1Object) => DisplayObject | null,
  host: SwfHost,
): void {
  const p = proto.add("blendMode", undefined, flags);
  p.get = realm.method((self) => targetOf(self)?.blendMode);
  p.set = realm.method((self, args) => {
    const d = targetOf(self);
    const mode = blendModeOf(args[0]);
    if (d !== null && mode !== null) {
      touchFrom9(host, d);
      d.setBlendMode(mode);
    }

    return undefined;
  });
}

/**
 * A display object's `cacheAsBitmap` on its class's prototype, of `flags`:
 * whether Flash draws it from a bitmap it keeps, as it does any filtered
 * one whatever was set (as AS3's reads it); one set is what the script asks
 * for, as Ruffle has it.
 */
export function cacheAsBitmapProperty(
  realm: avm1.Realm,
  proto: avm1.Avm1Object,
  flags: number,
  targetOf: (self: avm1.Avm1Object) => DisplayObject | null,
  host: SwfHost,
): void {
  const p = proto.add("cacheAsBitmap", undefined, flags);
  p.get = realm.method((self) => {
    const d = targetOf(self);
    return d === null ? undefined : cached(d);
  });
  p.set = realm.method((self, args, version) => {
    const d = targetOf(self);
    if (d !== null) {
      touchFrom9(host, d);
      d.setCachedAsBitmap(avm1.toBoolean(args[0], version));
    }

    return undefined;
  });
}

/**
 * A clip's `opaqueBackground`, which no other class has: the last 24 bits
 * of a number set as an int, and undefined for none, which anything but a
 * number leaves it, a string of digits too.
 */
function opaqueBackgroundProperty(
  realm: avm1.Realm,
  proto: avm1.Avm1Object,
  flags: number,
  host: SwfHost,
): void {
  const p = proto.add("opaqueBackground", undefined, flags);
  p.get = realm.method((self) => clipOf(self)?.opaqueBackground ?? undefined);
  p.set = realm.method((self, args) => {
    const clip = clipOf(self);
    if (clip !== null) {
      touchFrom9(host, clip);
      const color = args[0];
      clip.setOpaqueBackground(typeof color === "number" ? color & 0xffffff : null);
    }

    return undefined;
  });
}

/**
 * A clip's or a button's `tabIndex` on `proto`, of `flags`: the int of what
 * was set, -2^31 for no number, and none where nothing or -1 was (Flash
 * Player 32). One `rooted` holds of keeps what is set before it is first
 * read as a plain value of its own: Flash ties a root to its prototype as
 * something is first read through it (the corpus's
 * tab_ordering_properties_tab_index_edge_case).
 */
export function tabIndexProperty(
  realm: avm1.Realm,
  proto: avm1.Avm1Object,
  flags: number,
  targetOf: (self: avm1.Avm1Object) => DisplayObject | null,
  rooted: (d: DisplayObject) => boolean = () => false,
): void {
  const of = (self: avm1.Avm1Object) => {
    const d = targetOf(self);
    return d === null ? null : nativeOf(d);
  };
  const p = proto.define("tabIndex", undefined, flags);
  p.get = realm.method((self) => {
    const native = of(self);
    if (native === null) {
      return undefined;
    }

    native.tabIndexRead = true;
    return native.tabIndex;
  });
  p.set = realm.method((self, args, version) => {
    const target = targetOf(self);
    const native = of(self);
    if (target === null || native === null) {
      return undefined;
    }

    if (!native.tabIndexRead && rooted(target)) {
      self.define("tabIndex", args[0], 0);
    } else {
      const none = args[0] === undefined || args[0] === null;
      const index = none ? -1 : castInt(avm1.toNumber(args[0], version));
      native.tabIndex = index === -1 ? undefined : index;
    }

    return undefined;
  });
}

/** The rectangle of a `scrollRect` never set to one. */
export const NO_SCROLL: Rect = Object.freeze({ xMin: 0, yMin: 0, xMax: 0, yMax: 0 });

/** A Rectangle's properties, in the order `scrollRect` reads them. */
const RECT_NAMES = ["x", "y", "width", "height"];

/**
 * A clip's `scrollRect` on MovieClip's prototype, as Flash Player 32 keeps
 * it: whether it has one, which any value but undefined and null gives it,
 * and the rectangle, which only an object with x, y, width and height of
 * its own sets; so a value that is no rectangle brings back the last one,
 * all 0 before any. Each is cut to a whole pixel and kept in twips, 32 bits
 * of them, and a property with a getter is 0, unasked. Set, it takes effect
 * as the stage next renders; a value that is no rectangle leaves the
 * timeline moving the clip.
 */
function scrollRectProperty(realm: avm1.Realm, movie: Movie, proto: avm1.Avm1Object): void {
  const p = proto.add("scrollRect", undefined, avm1.DONT_DELETE | avm1.DONT_ENUM | avm1.VERSION_8);
  p.get = realm.method((self, _, version) => {
    const r = clipOf(self)?.scrollRect;
    if (!r) {
      return undefined;
    }

    const values = [r.xMin, r.yMin, r.xMax - r.xMin, r.yMax - r.yMin].map((n) => n | 0);
    const made = makeGeom(realm.running, "Rectangle", values, version);
    return made instanceof avm1.Avm1Object ? made : undefined;
  });
  p.set = realm.method((self, args, version) => {
    const clip = clipOf(self);
    const native = clip && nativeOf(clip);
    if (!native) {
      return undefined;
    }

    const value = args[0];
    const none = value === undefined || value === null;
    const rect = none ? null : rectOf(value, version);
    if (none || rect !== null) {
      touchFrom9(movie, clip);
    }

    native.scrollRect = rect ?? native.scrollRect;
    clip.scrollRect = none ? null : native.scrollRect;

    movie.scrollsSet.add(clip);
    return undefined;
  });
}

/** An object's own x, y, width and height as `scrollRect` keeps them; null for anything without the four. */
function rectOf(value: Value, version: number): Rect | null {
  if (!(value instanceof avm1.Avm1Object)) {
    return null;
  }

  const own = RECT_NAMES.map((name) => value.exact(name));
  if (own.includes(undefined)) {
    return null;
  }

  const [x, y, width, height] = own.map(
    (p) => ((castInt(avm1.toNumber(p?.value, version)) * 20) | 0) / 20,
  );
  return { xMin: x, yMin: y, xMax: x + width, yMax: y + height };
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

/** A point's own stored x and y, numbers both, as localToGlobal reads them, null for anything else. */
function pointOf(value: Value): [avm1.Avm1Object, number, number] | null {
  if (!(value instanceof avm1.Avm1Object)) {
    return null;
  }

  const x = value.exact("x");
  const y = value.exact("y");
  if (
    x === undefined ||
    y === undefined ||
    typeof x.value !== "number" ||
    typeof y.value !== "number"
  ) {
    return null;
  }

  return [value, x.value, y.value];
}

/** MovieClip: its constructor and its prototype's methods, as `_global.MovieClip`. */
export function movieClipClass(
  set: Builtins,
  movie: Movie,
): {
  constr: avm1.Avm1Function;
  proto: avm1.Avm1Object;
} {
  const { realm } = set;
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.classOf(
    proto,
    (self) => self,
    () => undefined,
  );

  type Method<T> = (clip: T, args: Value[], version: number, self: Value) => Value;
  const define = <T>(
    name: string,
    flags: number,
    of: (self: Value) => T | null,
    none: Value,
    fn: Method<T>,
  ) =>
    proto.define(
      name,
      realm.method((self, args, version) => {
        const clip = of(self);
        return clip === null ? none : fn(clip, args, version, self);
      }),
      avm1.DONT_ENUM | avm1.DONT_DELETE | flags,
    );
  const method = (name: string, flags: number, fn: Method<MovieClip>) =>
    define(name, flags, clipOf, undefined, fn);
  // One that acts on what is at the path of the clip it is called on (ClipNative.found), and
  // gives `none` where there is nothing. A path it is given is read from the clip itself.
  const pathMethod = (name: string, flags: number, none: Value, fn: Method<DisplayObject>) =>
    define(name, flags, foundOf, none, fn);

  proto.define("useHandCursor", true, avm1.DONT_ENUM);
  proto.define("enabled", true, avm1.DONT_ENUM);
  drawingMethods(method, (clip) => movie.swfOf(clip).version);
  method("attachAudio", avm1.VERSION_6, (clip, args) => {
    movie.capture.attachAudio(clip, args[0]);
    return undefined;
  });

  method("attachMovie", 0, (clip, args, version) => {
    if (args.length < 3) {
      return undefined;
    }

    const name = avm1.stringOf(args[0], version);
    const instance = avm1.stringOf(args[1], version);
    const depth = avm1.toNumber(args[2], version) | 0;
    const init = args.length > 3 && args[3] instanceof avm1.Avm1Object ? args[3] : null;
    const child = movie.attachMovie(clip, name, instance, depth, init);
    // A SWF 5 gets nothing back, as from duplicateMovieClip (adl).
    return version < 6 || child === null ? undefined : (give(child) ?? undefined);
  });
  pathMethod("swapDepths", 0, undefined, (clip, args, version) => {
    swapDepths(movie, clip, args[0], version);
    return undefined;
  });
  pathMethod("localToGlobal", 0, undefined, (clip, args, version) => {
    const p = pointOf(args[0]);
    if (p !== null) {
      const m = toStageTwips(clip, movie.shownOn.stage);
      const [x, y] = transformTwips(m, twips(p[1]), twips(p[2]));
      avm1.set(p[0], "x", x / 20, version);
      avm1.set(p[0], "y", y / 20, version);
    }

    return undefined;
  });
  pathMethod("globalToLocal", 0, undefined, (clip, args, version) => {
    const p = pointOf(args[0]);
    if (p !== null) {
      const m = invertTwips(toStageTwips(clip, movie.shownOn.stage));
      const [x, y] = m ? transformTwips(m, twips(p[1]), twips(p[2])) : [twips(p[1]), twips(p[2])];
      avm1.set(p[0], "x", x / 20, version);
      avm1.set(p[0], "y", y / 20, version);
    }

    return undefined;
  });
  // By the SWF whose clip it is, whichever SWF's code asks (Flash Player 32).
  const edges: Edges = {
    whole: (d) => movie.swfOf(d).version >= 11,
    // Never asked, as every clip is of a SWF.
    running: () => movie.version >= 11,
  };
  pathMethod("hitTest", 0, false, (clip, args, version, self) => {
    if (args.length > 1) {
      const x = avm1.toNumber(args[0], version);
      const y = avm1.toNumber(args[1], version);
      const shape = args.length > 2 && avm1.toBoolean(args[2], version);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return false;
      }

      // In the main root's space, which may have moved: an AS3 one's, not this movie's own.
      const { root, stage } = movie.shownOn;
      if (!shape) {
        return hitsBox(clip, x, y, root, stage, edges);
      }

      // Off the stage, as in a Loader never shown, nothing is hit by its shape, though by its
      // box it is (Flash Player 32).
      if (movie.hosted && !isOn(stage, clip)) {
        return false;
      }

      // Under a main movie before SWF 8 a half goes to the pixel after it, whatever the clip's
      // own SWF; from SWF 8 on to the even one, which hitsPoint does (Flash Player 32).
      const at = root === null ? IDENTITY : toStage(root, stage);
      const [sx, sy] = apply(at, cutToTwips(x), cutToTwips(y));
      const old = movie.version < 8 && !movie.hosted;
      const px = old ? Math.round(sx) : sx;
      const py = old ? Math.round(sy) : sy;
      return hitsPoint(clip, px, py, true, stage, movie.quality);
    }

    if (args.length === 1) {
      const other = targetOf(movie, calledOn(self) ?? clip, args[0], version);
      return other !== null && hitsObject(clip, other, movie.shownOn.stage, edges);
    }

    return false;
  });
  // A snapshot of this clip by whatever TextSnapshot is on _global now.
  method("getTextSnapshot", 0, (clip, _, version) =>
    realm.construct(
      avm1.get(realm.global, "TextSnapshot", version),
      [movie.faceOf(clip) ?? undefined],
      version,
    ),
  );
  pathMethod("getBounds", 0, undefined, (clip, args, version, self) => {
    const target =
      args.length > 0 ? targetOf(movie, calledOn(self) ?? clip, args[0], version) : clip;
    return target === null ? undefined : boundsObject(movie, clip, target, true, version);
  });
  // A sprite's are its tags', a SWF's root's the SWF's, or a load's as it comes.
  const bytes = (clip: MovieClip, loaded: boolean) => {
    const swf = movie.swfOf(clip);
    if (clip !== swf.root) {
      return clip.timeline.length ?? 0;
    }

    return swf.loading ? (loaded ? swf.loading.loaded : swf.loading.total) : swf.length;
  };
  method("getBytesTotal", 0, (clip) => bytes(clip, false));
  // A load in error has -1 bytes in all, none loaded (the corpus's movieclip_state_values).
  method("getBytesLoaded", 0, (clip) => Math.max(0, bytes(clip, true)));
  // The root is level 0's, at depth 0 (the corpus's movieclip_get_instance_at_depth), or
  // the Loader's own depth where AS3 loaded it.
  method("getDepth", avm1.READ_ONLY | avm1.VERSION_6, (clip) =>
    clip.depth !== null
      ? scriptDepth(clip.depth)
      : clip === movie.root
        ? (movie.hosted ? LOADER_DEPTH : 0) - DEPTH_BIAS
        : undefined,
  );
  // The SWF at the URL in place of what the clip shows, the clip's own variables sent where
  // a method is "GET" or "POST", in any case (Ruffle's load_movie).
  method("loadMovie", 0, (clip, args, version) => {
    const face = clip.avm1;
    if (face === null) {
      return undefined;
    }

    const url = avm1.stringOf(args[0], version);
    const method = args.length > 1 ? avm1.stringOf(args[1], version).toUpperCase() : "";
    const form: avm1.UrlForm | null =
      method === "GET" || method === "POST" ? { method, vars: formVars(face, version) } : null;
    movie.loadMovie(clip, url, form);
    return undefined;
  });
  // As a load of an empty URL, which a main movie up to SWF 5 asks for (Flash Player 32).
  method("unloadMovie", 0, (clip) => {
    movie.loadMovie(clip, "", null);
    return undefined;
  });
  method("play", 0, (clip) => {
    clip.playing = true;
    return undefined;
  });
  // As GetURL, from the code that called it, whose variables a method sends.
  method("getURL", 0, (_, args, version) => {
    const cx = realm.shared.current;
    if (cx !== null) {
      avm1.getUrlMethod(cx, args, version);
    }

    return undefined;
  });
  // The clip's own variables sent where a method is "GET" or "POST", in any case.
  method("loadVariables", 0, (clip, args, version) => {
    const face = clip.avm1;
    if (args.length === 0 || face === null) {
      return undefined;
    }

    const method = args.length > 1 ? avm1.stringOf(args[1], version).toUpperCase() : "";
    const form: avm1.UrlForm | null =
      method === "GET" || method === "POST" ? { method, vars: formVars(face, version) } : null;
    movie.loadVariables(clip, avm1.stringOf(args[0], version), form);
    return undefined;
  });
  method("stop", 0, (clip) => {
    clip.playing = false;
    return undefined;
  });
  method("nextFrame", 0, (clip) => {
    if (clip.currentFrame < clip.totalFrames) {
      movie.timeline(clip).goto(clip.currentFrame + 1, false);
    }

    return undefined;
  });
  method("prevFrame", 0, (clip) => {
    if (clip.currentFrame > 1) {
      movie.timeline(clip).goto(clip.currentFrame - 1, false);
    }

    return undefined;
  });
  // Whether the clip is `_root` for the code in it; any value set as a boolean (the corpus's
  // movieclip_lockroot).
  const lockroot = proto.add("_lockroot", undefined, avm1.DONT_ENUM | avm1.DONT_DELETE);
  lockroot.get = realm.method((self) => {
    const clip = clipOf(self);
    const native = clip?.avm1?.display;
    return native instanceof ClipNative ? native.lockroot : undefined;
  });
  lockroot.set = realm.method((self, args, version) => {
    const clip = clipOf(self);
    const native = clip?.avm1?.display;
    if (native instanceof ClipNative) {
      native.lockroot = avm1.toBoolean(args[0], version);
    }

    return undefined;
  });
  // A new Transform of it each read; one given takes the matrix and colour transform of its clip.
  const transform = proto.add("transform", undefined, avm1.DONT_ENUM | avm1.VERSION_8);
  transform.get = realm.method((self, _, version) => {
    const clip = clipOf(self);
    const face = clip === null ? null : movie.faceOf(clip);
    return face === null ? undefined : transformOf(realm.running, face, version);
  });
  transform.set = realm.method((self, args, version) => {
    const clip = clipOf(self);
    if (clip !== null) {
      assignTransform(clip, args[0], version, movie);
    }

    return undefined;
  });
  const since8 = avm1.DONT_DELETE | avm1.DONT_ENUM | avm1.VERSION_8;
  filtersProperty(realm, proto, since8, clipOf, () => set.filterFaces, movie);
  blendModeProperty(realm, proto, since8, clipOf, movie);
  cacheAsBitmapProperty(realm, proto, since8, clipOf, movie);
  opaqueBackgroundProperty(realm, proto, since8, movie);
  scrollRectProperty(realm, movie, proto);
  tabIndexProperty(
    realm,
    proto,
    avm1.DONT_DELETE | avm1.DONT_ENUM | avm1.VERSION_6,
    clipOf,
    (d) => movie.levelOf(d) !== null,
  );
  // A BitmapData, disposed or not, at a depth; anything else does nothing. pixelSnapping is
  // not read (Ruffle).
  method("attachBitmap", avm1.VERSION_8, (clip, args, version) => {
    const store = storeOf(args[0]);
    if (store !== null && args.length > 1) {
      const depth = avm1.toNumber(args[1], version) | 0;
      movie.attachBitmap(clip, store, depth, args.length > 3 && avm1.toBoolean(args[3], version));
    }

    return undefined;
  });
  method("startDrag", 0, (clip, args, version) => {
    const lockCenter = args.length > 0 && avm1.toBoolean(args[0], version);
    // One bound given bounds it, the others at 0; an undefined left alone does not (Flash Player 32).
    const bounds =
      args.length > 1 && args[1] !== undefined
        ? [1, 2, 3, 4].map((i) => avm1.toNumber(args[i], version))
        : null;
    movie.startDrag(clip, lockCenter, bounds);
    return undefined;
  });
  method("stopDrag", 0, () => {
    movie.stopDrag();
    return undefined;
  });
  method("setMask", avm1.VERSION_6, (clip, args, version) => {
    if (args.length === 0) {
      return undefined;
    }

    const value = args[0];
    const mask = value == null ? null : movie.resolve(value, version);
    if (value != null && mask === null) {
      return false;
    }

    clip.setMask(mask);
    return true;
  });
  method("gotoAndPlay", 0, (clip, args, version) => {
    const cx = realm.shared.current;
    if (cx !== null) {
      avm1.goto(cx, clip, args[0], true, 0, version);
    }

    return undefined;
  });
  method("gotoAndStop", 0, (clip, args, version) => {
    const cx = realm.shared.current;
    if (cx !== null) {
      avm1.goto(cx, clip, args[0], false, 0, version);
    }

    return undefined;
  });
  method("duplicateMovieClip", 0, (clip, args, version) => {
    if (args.length === 0) {
      return undefined;
    }

    // Any init object, as Flash takes it, an object made of a primitive (Ruffle: not version-gated).
    const name = avm1.stringOf(args[0], version);
    const depth = args.length > 1 ? avm1.toNumber(args[1], version) | 0 : 0;
    const init = args.length > 2 ? realm.box(args[2], version) : null;
    const child = movie.duplicate(clip, name, (depth + DEPTH_BIAS) | 0, init);
    // A SWF 5 gets nothing back.
    return version < 6 || child === null ? undefined : (give(child) ?? undefined);
  });
  proto.define(
    "removeMovieClip",
    realm.method((self, _, version) => {
      // Any display object's, as removeMovieClip.call(field) takes a text field.
      const d = self instanceof avm1.Avm1Object ? self.display?.live()?.display?.target : undefined;
      if (d !== undefined) {
        movie.remove(d as DisplayObject, version);
      }

      return undefined;
    }),
    avm1.DONT_ENUM | avm1.DONT_DELETE,
  );
  method("getNextHighestDepth", avm1.VERSION_7, (clip) => {
    let highest = -1;
    for (const depth of clip.depths.keys()) {
      if (depth <= MAX_DEPTH) {
        highest = Math.max(highest, scriptDepth(depth));
      }
    }

    return Math.max(0, (highest + 1) | 0);
  });
  method("getInstanceAtDepth", avm1.VERSION_7, (clip, args, version) => {
    if (args.length === 0) {
      return undefined;
    }

    const depth = ((avm1.toNumber(args[0], version) | 0) + DEPTH_BIAS) | 0;
    const child = depth > MAX_DEPTH ? undefined : clip.depths.get(depth);
    return child === undefined ? undefined : (give(child) ?? give(clip) ?? undefined);
  });
  method("getSWFVersion", 0, (clip) => {
    const version = movie.swfOf(clip).version;
    return version > 0 ? version : -1;
  });
  pathMethod("getRect", avm1.VERSION_8, undefined, (clip, args, version, self) => {
    const target =
      args.length > 0 ? targetOf(movie, calledOn(self) ?? clip, args[0], version) : clip;
    return target === null ? undefined : boundsObject(movie, clip, target, false, version);
  });
  method("createEmptyMovieClip", avm1.VERSION_6, (clip, args, version) => {
    if (args.length < 2) {
      return undefined;
    }

    const instance = avm1.stringOf(args[0], version);
    const depth = avm1.toNumber(args[1], version) | 0;
    return give(movie.createEmptyMovieClip(clip, instance, depth)) ?? undefined;
  });
  // Its place in whole pixels; a SWF 8 gets the field back, an earlier one nothing. The
  // depth is cast as Rust casts it, saturating (Ruffle).
  method("createTextField", avm1.VERSION_6, (clip, args, version) => {
    const instance = avm1.stringOf(args[0], version);
    const d = avm1.toNumber(args[1], version);
    const depth = Number.isNaN(d) ? 0 : Math.trunc(Math.max(-0x80000000, Math.min(0x7fffffff, d)));
    const [x, y, width, height] = args.slice(2, 6).map((a) => avm1.toNumber(a, version) | 0);
    const field = movie.createTextField(clip, instance, depth, [x, y, width, height]);
    // By the clip's SWF, whichever's code asks (Flash Player 32).
    return movie.swfOf(clip).version < 8 ? undefined : (give(field) ?? undefined);
  });
  return { constr, proto };
}

/** swapDepths: to a depth, or to where a sibling is, swapping with what is there. */
function swapDepths(movie: Movie, clip: DisplayObject, arg: Value, version: number): void {
  const parent = clip === movie.root ? null : clip.parent;
  if (movie.removed(clip) || !(parent instanceof MovieClip)) {
    return;
  }

  let depth: number | null = null;
  if (typeof arg === "number") {
    depth = ((avm1.toNumber(arg, version) | 0) + DEPTH_BIAS) | 0;
  } else {
    const target = targetOf(movie, clip, arg, version);
    if (target !== null && target.parent === parent && !movie.removed(target)) {
      depth = target.depth;
    }
  }

  // Nor does a clip already out of that range leave its depth (Flash 32).
  const from = clip.depth as number;
  const swaps = (d: number) => d >= 0 && d <= MAX_DEPTH;
  if (depth === null || depth === from || !swaps(depth) || !swaps(from)) {
    return;
  }

  const other = parent.depths.get(depth);
  if (other !== undefined) {
    if (parent.swapChildren(clip, other)) {
      // What is at a path may be another object (ClipNative.found).
      parentage.changes++;
    }

    parent.depths.set(from, other);
    other.depth = from;
    // The clip swapped away is the script's too: the timeline no longer
    // moves it, nor makes it anew on a rewind (`avm1-rewind-swapped-other`).
    other.touch();
  } else {
    // It never leaves the picture last drawn (display/picture.ts).
    const { drawnMatrix, movedAt } = clip;
    parent.removeChild(clip);
    parent.placeAtDepth(clip, depth);
    clip.drawnMatrix = drawnMatrix;
    clip.movedAt = movedAt;
  }

  parent.depths.set(depth, clip);
  clip.depth = depth;
  clip.touch();
}
