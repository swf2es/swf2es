// The properties the prototypes of MovieClip, Button and TextField give the
// display objects of their classes: `blendMode`, `cacheAsBitmap`,
// `scale9Grid`, `tabIndex`, and a clip's own `opaqueBackground` and `scrollRect`, as
// Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/globals/movie_clip.rs and button.rs have them: MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import { avm1 } from "@swf2es/runtime";
import { CONTENT, type DisplayObject } from "../../display/display.js";
import type { Rect } from "../../display/geometry.js";
import { cached } from "../../display/shapeobject.js";
import { clipOf, type Movie, nativeOf } from "../clip-native.js";
import { castInt } from "../display-properties.js";
import { blendModeOf } from "./BitmapData.js";
import { makeGeom } from "./geometry.js";
import { type SwfHost, touchFrom9 } from "./touch.js";

type Value = avm1.Value;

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
export function opaqueBackgroundProperty(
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

/** A Rectangle's properties, in the order `scrollRect` and `scale9Grid` read them. */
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
export function scrollRectProperty(realm: avm1.Realm, movie: Movie, proto: avm1.Avm1Object): void {
  const p = proto.add("scrollRect", undefined, avm1.DONT_DELETE | avm1.DONT_ENUM | avm1.VERSION_8);
  p.get = realm.method((self, _, version) => {
    const r = clipOf(self)?.scrollRect;
    if (!r) {
      return undefined;
    }

    return rectangle(realm, r, version);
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

/**
 * A clip's or a button's `scale9Grid` on `proto`, of `flags`, the one its
 * DefineScalingGrid gave it by default, read cut to whole pixels: a new
 * Rectangle each time. Set, it is what `scrollRect` would keep; what is no
 * rectangle, or one with a negative side, takes it away, and either is a
 * touch (Flash Player 32).
 */
export function scale9GridProperty(
  realm: avm1.Realm,
  proto: avm1.Avm1Object,
  flags: number,
  targetOf: (self: avm1.Avm1Object) => DisplayObject | null,
  host: SwfHost,
): void {
  const p = proto.add("scale9Grid", undefined, flags);
  p.get = realm.method((self, _, version) => {
    const grid = targetOf(self)?.scale9Grid;
    return grid ? rectangle(realm, grid, version) : undefined;
  });
  p.set = realm.method((self, args, version) => {
    const d = targetOf(self);
    if (d !== null) {
      touchFrom9(host, d);
      const grid = rectOf(args[0], version);
      d.scale9Grid = grid === null || grid.xMax < grid.xMin || grid.yMax < grid.yMin ? null : grid;
      d.invalidate(CONTENT);
    }

    return undefined;
  });
}

/** `r`, each side cut to whole pixels, as a new flash.geom.Rectangle. */
function rectangle(realm: avm1.Realm, r: Rect, version: number): Value {
  const values = [r.xMin, r.yMin, r.xMax - r.xMin, r.yMax - r.yMin].map((n) => n | 0);
  const made = makeGeom(realm.running, "Rectangle", values, version);
  return made instanceof avm1.Avm1Object ? made : undefined;
}

/** An object's own x, y, width and height as `scrollRect` keeps them; null for anything without the four. */
export function rectOf(value: Value, version: number): Rect | null {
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
