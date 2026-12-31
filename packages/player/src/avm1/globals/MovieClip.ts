// MovieClip's methods (docs/avm1.md, "Hosting AVM1 objects"), as Ruffle's
// (https://github.com/ruffle-rs/ruffle) core/src/avm1/globals/movie_clip.rs
// has them: MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle
// contributors. Where adl parts from Ruffle, adl decides (docs/avm1.md,
// "Clips and paths"). What a clip's object has besides, its children and
// `_x` to `_ymouse`, is clip-native.ts'.

import { IDENTITY } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import { type Edges, hitsBox, hitsObject } from "../../display/box-hits.js";
import type { DisplayObject, MovieClip } from "../../display/display.js";
import { apply, toStage } from "../../display/geometry.js";
import { ownTwips } from "../../display/reported-bounds.js";
import { cutToTwips, hitsPoint } from "../../display/shape-hits.js";
import { boxIn, NOTHING_TWIPS } from "../../display/target-bounds.js";
import { invertTwips, toStageTwips, transformTwips } from "../../display/twips.js";
import type { Builtins } from "../builtins.js";
import {
  ClipNative,
  calledOn,
  clipOf,
  foundOf,
  give,
  type Movie,
  targetOf,
} from "../clip-native.js";
import { DEPTH_BIAS, LOADER_DEPTH, MAX_DEPTH, scriptDepth, swapDepths } from "../depths.js";
import { twips } from "../display-properties.js";
import { storeOf } from "./BitmapData.js";
import { drawingMethods } from "./drawing.js";
import { filtersProperty } from "./filters.js";
import { assignTransform, transformOf } from "./geom.js";
import { formVars } from "./LoadVars.js";
import {
  blendModeProperty,
  cacheAsBitmapProperty,
  opaqueBackgroundProperty,
  scale9GridProperty,
  scrollRectProperty,
  tabIndexProperty,
} from "./prototype-properties.js";

type Value = avm1.Value;

/** Whether `d` is on `stage`. */
function isOn(stage: DisplayObject | null, d: DisplayObject): boolean {
  let top = d;
  while (top.parent) {
    top = top.parent;
  }

  return top === stage;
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
    // A SWF 5 gets nothing back, as from duplicateMovieClip (adl); a shape or a bitmap, which
    // has no object of its own, is the clip's it is in (Flash Player 32).
    return version < 6 || child === null ? undefined : (give(child) ?? give(clip) ?? undefined);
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
  scale9GridProperty(realm, proto, since8, clipOf, movie);
  scrollRectProperty(realm, movie, proto);
  tabIndexProperty(
    realm,
    proto,
    avm1.DONT_DELETE | avm1.DONT_ENUM | avm1.VERSION_6,
    clipOf,
    (d) => movie.levels.levelOf(d) !== null,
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
    const child = movie.createEmptyMovieClip(clip, instance, depth);
    return child === null ? undefined : (give(child) ?? undefined);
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
    return movie.swfOf(clip).version < 8 || field === null ? undefined : (give(field) ?? undefined);
  });
  return { constr, proto };
}
