// The display properties of a clip, a button or a text field, `_x` to
// `_ymouse`, as scripts read and set them by name, and GetProperty and
// SetProperty by index, as Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/object/stage_object.rs has them: MIT OR Apache-2.0,
// Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors. Where adl
// parts from Ruffle, adl decides (docs/avm1.md, "Clips and paths").
import { avm1 } from "@swf2es/runtime";
import { IDENTITY_COLOR } from "../display/color.js";
import {
  CONTENT,
  type DisplayObject,
  EMPTY_TIMELINE,
  fieldOffset,
  MovieClip,
  TextObject,
  TRANSFORM,
} from "../display/display.js";
import { toStage } from "../display/geometry.js";
import { qualitySet } from "../display/picture.js";
import { extentThrough, scalesForSize } from "../display/reported-bounds.js";
import { pointerIn } from "../display/twips.js";
import type { ClipNative, Movie } from "./clip-native.js";
import { slashPathOf } from "./paths.js";

type Value = avm1.Value;

/** A number cast to an int as x86 casts one: cut toward zero, NaN and what does not fit -2^31. */
export const castInt = (n: number): number =>
  n > -2147483649 && n < 2147483648 ? Math.trunc(n) : -2147483648;

/** A pixel value in whole twips, as Flash keeps positions. */
export const twips = (px: number): number => castInt(px * 20);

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
export const PROPERTIES: [string, DisplayProperty][] = [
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
  ["_target", { get: (f) => f.movie.levels.slashPath(f.target), set: null }],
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
          f.movie.removals.renaming(f.target);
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
        return over === null ? "" : slashPathOf(over, (d) => f.movie.levels.levelOf(d));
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

/** The display properties by name in lower case, which they are found by in any case. */
export const BY_NAME = new Map(PROPERTIES.map(([name, p]) => [name, p]));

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

/** A read-only property's value converted all the same, as SetProperty converts it. */
export function avm1Coerce(index: number, value: Value, version: number): void {
  if (index <= 12 && value !== undefined && value !== null) {
    avm1.toNumber(value, version);
  } else if (index === 20 || index === 21) {
    avm1.toNumber(value, version);
  }
}
