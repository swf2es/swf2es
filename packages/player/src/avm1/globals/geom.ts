// flash.geom's AS2 classes that hold native state, ColorTransform and
// Transform, as Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/globals/color_transform.rs and transform.rs have them: MIT
// OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
// What a getter makes, a Matrix or a Rectangle, is made by the class
// `_global.flash.geom` has then, a script's own among them, in doubles
// where Ruffle works in floats and twips.
import type { Matrix } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import { type DisplayObject, TRANSFORM } from "../../display/display.js";
import { pixelBox } from "../../display/target-bounds.js";
import { unitsAt, unitsMatrix } from "../../display/twips.js";
import { integer } from "./fills.js";
import {
  accessor,
  described,
  MATRIX_NAMES,
  makeGeom,
  matrixClass,
  pointClass,
  rectangleClass,
} from "./geometry.js";
import { type SwfHost, touchFrom9 } from "./touch.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** What the classes read of the movie: its version, and the stage clips are on. */
export interface GeomHost extends SwfHost {
  readonly version: number;
  /** The stage, which a clip's concatenated matrix and pixel bounds are measured to. */
  stageOf(d: DisplayObject): DisplayObject | null;
  /** The stage's quality, whose units both are in. */
  readonly quality: string;
}

const num = avm1.toNumber;

/** A ColorTransform's eight values: the multipliers, red, green, blue, alpha, then the offsets. */
const colors = new WeakMap<Obj, Float64Array>();

const COLOR_NAMES = [
  "redMultiplier",
  "greenMultiplier",
  "blueMultiplier",
  "alphaMultiplier",
  "redOffset",
  "greenOffset",
  "blueOffset",
  "alphaOffset",
];

/** A native ColorTransform's values, or null for anything else. */
export function colorValues(o: Value): Float64Array | null {
  return o instanceof avm1.Avm1Object ? (colors.get(o) ?? null) : null;
}

function colorTransformClass(realm: avm1.Realm): Obj {
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    (self, args, v) => {
      const values = Float64Array.of(1, 1, 1, 1, 0, 0, 0, 0);
      const copied = args.length === 1 ? colorValues(args[0]) : null;
      if (copied) {
        values.set(copied);
      } else if (args.length >= 8) {
        for (let i = 0; i < 8; i++) {
          values[i] = num(args[i], v);
        }
      }

      // A second super() leaves it as the first made it.
      if (!colors.has(self)) {
        colors.set(self, values);
      }

      return self;
    },
    () => undefined,
  );

  // Alpha first of each four, as Flash defines them: for..in lists them the other way.
  for (const i of [3, 0, 1, 2, 7, 4, 5, 6]) {
    const name = COLOR_NAMES[i];
    accessor(
      realm,
      proto,
      name,
      (self) => colors.get(self)?.[i],
      (self, args, v) => {
        const values = colors.get(self);
        if (values) {
          values[i] = num(args[0], v);
        }

        return undefined;
      },
    );
  }

  accessor(
    realm,
    proto,
    "rgb",
    (self) => {
      const c = colors.get(self);
      // Signed, and each offset over the ones above it, as Color's getRGB gives a clip's.
      return c ? (integer(c[4]) << 16) | (integer(c[5]) << 8) | integer(c[6]) : undefined;
    },
    (self, args, v) => {
      const c = colors.get(self);
      if (c) {
        const rgb = num(args[0], v) >>> 0;
        c.set([0, 0, 0], 0);
        c[4] = (rgb >>> 16) & 0xff;
        c[5] = (rgb >>> 8) & 0xff;
        c[6] = rgb & 0xff;
      }

      return undefined;
    },
  );
  proto.define(
    "concat",
    realm.method((self, args) => {
      const c = colors.get(self);
      const o = colorValues(args[0]);
      if (c && o) {
        for (let i = 0; i < 4; i++) {
          c[4 + i] = o[4 + i] * c[i] + c[4 + i];
          c[i] *= o[i];
        }
      }

      return undefined;
    }),
    0,
  );
  proto.define(
    "toString",
    realm.method((self, _, v) => described(self, COLOR_NAMES, v)),
    0,
  );
  return constr;
}

/** A Transform's clip, by its AVM1 object, read again as it is used, as Ruffle's MovieClipReference is. */
const transforms = new WeakMap<Obj, Obj>();

/**
 * What a clip's AVM1 object, or a Transform's, reaches now: itself, or what
 * is at its path once it is gone, as its members do (Flash Player 32); null
 * for nothing there and for anything else.
 */
function displayOf(o: Value): DisplayObject | null {
  const face = o instanceof avm1.Avm1Object ? (transforms.get(o) ?? o) : null;
  const target = face?.display?.live()?.display?.target;
  return target === undefined ? null : (target as DisplayObject);
}

/** `d`'s matrix as a new Matrix, in pixels. */
function matrixObject(
  realm: avm1.Realm,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  v: number,
): Value {
  return makeGeom(realm, "Matrix", [m.a, m.b, m.c, m.d, m.tx, m.ty], v);
}

function colorObject(realm: avm1.Realm, c: avm1.Value[] | null, v: number): Value {
  return makeGeom(realm, "ColorTransform", c ?? [1, 1, 1, 1, 0, 0, 0, 0], v);
}

/** The low 16 bits of an int, signed, as a clip's colour transform keeps each value. */
export const int16 = (n: number) => (n << 16) >> 16;

/** A multiplier as a clip keeps it, 256ths cut toward zero, in 16 bits. */
const fixed8 = (n: number) => int16(integer(n * 256)) / 256;

/** An offset as a clip keeps it, cut toward zero, in 16 bits: -66682.5 is -1146. */
const offset16 = (n: number) => int16(integer(n));

/**
 * One colour transform's multiplier by that above it, and an offset through
 * the two above it: products of whole 256ths shifted down, so toward the
 * lower number where setting one cuts toward zero.
 */
const mulThrough = (mul: number, by: number) => int16(Math.floor(mul * by * 256)) / 256;
const addThrough = (add: number, by: number, plus: number) => int16(Math.floor(add * by) + plus);

/** A display object's colour transform as ColorTransform's eight values. */
function colorArgs(d: DisplayObject): number[] {
  const c = d.colorTransform;
  return c
    ? [c.rMul, c.gMul, c.bMul, c.aMul, c.rAdd, c.gAdd, c.bAdd, c.aAdd]
    : [1, 1, 1, 1, 0, 0, 0, 0];
}

/** A place in pixels as a clip keeps it, in whole twips cut toward zero, as `_x` is set. */
const inTwips = (n: number) => integer(n * 20) / 20;

/** `m` set on `d`: up to SWF 8 past its scales and rotation, which stay as they were. */
function placeMatrix(d: DisplayObject, m: Matrix, v: number): void {
  if (v > 8) {
    d.assignMatrix(m);
  } else {
    d.replaceMatrix(m);
  }
}

/**
 * `matrix` set on `d` where it has all six fields of its own, as Flash
 * keeps them: the translation in twips, the rest in single precision.
 */
function setDisplayMatrix(d: DisplayObject, matrix: Value, v: number, host: SwfHost): void {
  if (
    !(matrix instanceof avm1.Avm1Object) ||
    MATRIX_NAMES.some((n) => matrix.own(n, v) === undefined)
  ) {
    return;
  }

  const [a, b, c, dd, tx, ty] = MATRIX_NAMES.map((n) => num(avm1.get(matrix, n, v), v));
  placeMatrix(
    d,
    {
      a: Math.fround(a),
      b: Math.fround(b),
      c: Math.fround(c),
      d: Math.fround(dd),
      tx: inTwips(tx),
      ty: inTwips(ty),
    },
    v,
  );
  touchFrom9(host, d);
  d.invalidate(TRANSFORM);
}

/**
 * A native ColorTransform's values set as `d`'s colour transform, as a
 * clip keeps them: the multipliers in 8.8 fixed point, the offsets whole,
 * each 16 bits, wrapped.
 */
function setDisplayColor(d: DisplayObject, color: Value, host: SwfHost): void {
  const c = colorValues(color);
  if (c === null) {
    return;
  }

  d.colorTransform = {
    rMul: fixed8(c[0]),
    gMul: fixed8(c[1]),
    bMul: fixed8(c[2]),
    aMul: fixed8(c[3]),
    rAdd: offset16(c[4]),
    gAdd: offset16(c[5]),
    bAdd: offset16(c[6]),
    aAdd: offset16(c[7]),
  };
  touchFrom9(host, d);
  d.invalidate(TRANSFORM);
}

/**
 * Transform: what its getters give is of the classes of the code that reads
 * them, whichever set of builtins it is of itself (Flash Player 32).
 */
function transformClass(realm: avm1.Realm, host: GeomHost): Obj {
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    (self, args) => {
      // Of exactly one clip, one that is gone too; otherwise `new` gives undefined.
      const face = args.length === 1 && args[0] instanceof avm1.Avm1Object ? args[0] : null;
      if (face === null || face.display === null) {
        return undefined;
      }

      transforms.set(self, face);
      return self;
    },
    () => undefined,
  );
  const clip = (self: Obj) => (transforms.has(self) ? displayOf(self) : null);

  accessor(
    realm,
    proto,
    "matrix",
    (self, _, v) => {
      const d = clip(self);
      return d ? matrixObject(realm.running, d.matrix, v) : undefined;
    },
    (self, args, v) => {
      const d = clip(self);
      if (d) {
        setDisplayMatrix(d, args[0], v, host);
      }

      return undefined;
    },
  );
  accessor(
    realm,
    proto,
    "colorTransform",
    (self, _, v) => {
      const d = clip(self);
      return d ? colorObject(realm.running, colorArgs(d), v) : undefined;
    },
    (self, args) => {
      const d = clip(self);
      if (d) {
        setDisplayColor(d, args[0], host);
      }

      return undefined;
    },
  );
  accessor(
    realm,
    proto,
    "concatenatedMatrix",
    (self, _, v) => {
      const d = clip(self);
      return d
        ? matrixObject(realm.running, unitsMatrix(d, host.stageOf(d), unitsAt(host.quality)), v)
        : undefined;
    },
    null,
  );
  accessor(
    realm,
    proto,
    "concatenatedColorTransform",
    (self, _, v) => {
      const d = clip(self);
      if (!d) {
        return undefined;
      }

      // From the root down, as Flash multiplies them: each product is cut to a clip's 16 bits
      // (the corpus's `transform`: -523 through 127.5 is -1147), so from three on the order tells.
      const path: DisplayObject[] = [];
      for (let p: DisplayObject | null = d; p !== null; p = p.parent) {
        path.push(p);
      }

      let c = colorArgs(path[path.length - 1]);
      for (let i = path.length - 2; i >= 0; i--) {
        const o = c;
        const own = colorArgs(path[i]);
        c = [
          mulThrough(own[0], o[0]),
          mulThrough(own[1], o[1]),
          mulThrough(own[2], o[2]),
          mulThrough(own[3], o[3]),
          addThrough(own[4], o[0], o[4]),
          addThrough(own[5], o[1], o[5]),
          addThrough(own[6], o[2], o[6]),
          addThrough(own[7], o[3], o[7]),
        ];
      }

      return colorObject(realm.running, c, v);
    },
    null,
  );
  accessor(
    realm,
    proto,
    "pixelBounds",
    (self, _, v) => {
      const d = clip(self);
      if (!d) {
        return undefined;
      }

      const r = pixelBox(d, host.stageOf(d), unitsAt(host.quality), false, false);
      return makeGeom(realm.running, "Rectangle", [r.x, r.y, r.width, r.height], v);
    },
    null,
  );
  return constr;
}

/** A clip's `transform`: a new Transform of it each read, as Flash gives one. */
export function transformOf(realm: avm1.Realm, face: Obj, v: number): Value {
  return makeGeom(realm, "Transform", [face], v);
}

/** `clip.transform = t`: the matrix and colour transform of the clip `t` is a Transform of. */
export function assignTransform(d: DisplayObject, t: Value, v: number, host: SwfHost): void {
  const from = t instanceof avm1.Avm1Object && transforms.has(t) ? displayOf(t) : null;
  if (from === null) {
    return;
  }

  const m = from.matrix;
  placeMatrix(d, m, v);
  d.colorTransform = from.colorTransform ? { ...from.colorTransform } : null;
  touchFrom9(host, d);
  d.invalidate(TRANSFORM);
}

/**
 * `_global.flash`, from SWF 8, with `geom`'s classes; `display` waits for
 * BitmapData. Its members are plain properties, as Flash's.
 */
export function flashPackage(realm: avm1.Realm, host: GeomHost): Obj {
  const flash = new avm1.Avm1Object(realm.objectProto);
  const geom = new avm1.Avm1Object(realm.objectProto);
  const display = new avm1.Avm1Object(realm.objectProto);
  flash.define("geom", geom, 0);
  flash.define("display", display, 0);
  geom.define("Point", pointClass(realm), 0);
  geom.define("Rectangle", rectangleClass(realm), 0);
  geom.define("Matrix", matrixClass(realm), 0);
  geom.define("ColorTransform", colorTransformClass(realm), 0);
  geom.define("Transform", transformClass(realm, host), 0);
  realm.global.define("flash", flash, avm1.DONT_ENUM | avm1.VERSION_8);
  return flash;
}
