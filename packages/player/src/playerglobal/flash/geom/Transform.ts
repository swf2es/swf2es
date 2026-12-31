// flash.geom.Transform: a display object's matrix and color transform as
// flash.geom's Matrix and ColorTransform, copies each time, as Flash gives
// them, and set from either; and its 3D transform, the object's own
// Matrix3D, and perspective projection, kept and reported as Flash's, and
// drawn in perspective (display/perspective.ts).
import type { Matrix as Linear } from "@swf2es/format";
import { avm2 } from "@swf2es/runtime";
import { coefficient } from "../../../bitmap/ops.js";
import { bounds } from "../../../display/bounds.js";
import { IDENTITY_COLOR } from "../../../display/color.js";
import { Container, type DisplayObject, TRANSFORM } from "../../../display/display.js";
import { concat } from "../../../display/geometry.js";
import {
  determinant3D,
  identity3D,
  invert3D,
  multiply3D,
  type Raw,
} from "../../../display/matrix3d.js";
import { ownTwips } from "../../../display/reported-bounds.js";
import { boxIn, pixelBox } from "../../../display/target-bounds.js";
import { unitsAt, unitsMatrix } from "../../../display/twips.js";
import type { Scripting } from "../../../scripting.js";
import { alwaysProjects, projectionFrom, projectionObject } from "./PerspectiveProjection.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

const MATRIX = ["a", "b", "c", "d", "tx", "ty"] as const;
const COLOR = [
  ["rMul", "redMultiplier"],
  ["gMul", "greenMultiplier"],
  ["bMul", "blueMultiplier"],
  ["aMul", "alphaMultiplier"],
  ["rAdd", "redOffset"],
  ["gAdd", "greenOffset"],
  ["bAdd", "blueOffset"],
  ["aAdd", "alphaOffset"],
] as const;
type Color = Record<(typeof COLOR)[number][0], number>;
// Made once: a script reads and writes a transform on every frame.
const MATRIX_NAMES = MATRIX.map((k) => avm2.qname(avm2.publicNs, k));
const COLOR_NAMES = COLOR.map(([, name]) => avm2.qname(avm2.publicNs, name));

/** A new flash.geom.Matrix of `m`. */
export function matrixObject(s: Scripting, m: Linear): AsObject {
  return s.rt.construct(
    s.rt.classNamed("flash.geom::Matrix"),
    m.a,
    m.b,
    m.c,
    m.d,
    m.tx,
    m.ty,
  ) as AsObject;
}

/** Flash multiplies float32 local twips into a signed raster coordinate before sampling it. */
function offstageTranslation(pixels: number, scale: number): number {
  const twips = Math.trunc(pixels * 20);
  const local = twips >= -0x80000000 && twips <= 0x7fffffff ? Math.fround(twips) : 0;
  const raster = (local * 20) | 0;
  return Math.trunc((raster * scale) / 20) / 20;
}

/** The matrix a flash.geom.Matrix holds. */
function matrixOf(s: Scripting, o: AsObject): Linear {
  const value = (i: number) => Number(s.rt.getProperty(o, MATRIX_NAMES[i]));
  return { a: value(0), b: value(1), c: value(2), d: value(3), tx: value(4), ty: value(5) };
}

/**
 * A position as Flash keeps it, in whole twips: truncated toward zero, and
 * past int's range int's least, as x86 converts it (the bitmap-sampling
 * case's traces, from adl). NaN is 0.
 */
export function wholeTwips(v: number): number {
  const twips = Math.trunc((v || 0) * 20);
  return (twips >= -0x80000000 && twips <= 0x7fffffff ? twips : -0x80000000) / 20;
}

/** A flash.geom.Matrix set on `d`, as Flash keeps it: in single floats, its translation in whole twips. */
export function assignMatrix(s: Scripting, d: DisplayObject, matrix: AsObject): void {
  const m = matrixOf(s, matrix);
  d.assignMatrix({
    a: Math.fround(m.a),
    b: Math.fround(m.b),
    c: Math.fround(m.c),
    d: Math.fround(m.d),
    tx: wholeTwips(m.tx),
    ty: wholeTwips(m.ty),
  });
}

/** A new flash.geom.ColorTransform of `c`. */
function colorObject(s: Scripting, c: Color): AsObject {
  return s.rt.construct(
    s.rt.classNamed("flash.geom::ColorTransform"),
    c.rMul,
    c.gMul,
    c.bMul,
    c.aMul,
    c.rAdd,
    c.gAdd,
    c.bAdd,
    c.aAdd,
  ) as AsObject;
}

/** The color transform a flash.geom.ColorTransform holds. */
export function colorOf(s: Scripting, o: AsObject): Color {
  const value = (i: number) => Number(s.rt.getProperty(o, COLOR_NAMES[i]));
  return {
    rMul: value(0),
    gMul: value(1),
    bMul: value(2),
    aMul: value(3),
    rAdd: value(4),
    gAdd: value(5),
    bAdd: value(6),
    aAdd: value(7),
  };
}

/** A multiplier as a display object keeps it: cut to 256ths, in 16 bits. */
export const keptMultiplier = (n: number): number => coefficient(n * 256) / 256;

/** `c` as a display object keeps it, the offsets cut to whole numbers (the `color-transform-values` case). */
function keptColor(c: Color): Color {
  return {
    rMul: keptMultiplier(c.rMul),
    gMul: keptMultiplier(c.gMul),
    bMul: keptMultiplier(c.bMul),
    aMul: keptMultiplier(c.aMul),
    rAdd: coefficient(c.rAdd),
    gAdd: coefficient(c.gAdd),
    bAdd: coefficient(c.bAdd),
    aAdd: coefficient(c.aAdd),
  };
}

const CHANNELS = [
  ["rMul", "rAdd"],
  ["gMul", "gAdd"],
  ["bMul", "bAdd"],
  ["aMul", "aAdd"],
] as const;

/** `child` under `parent` in the 16-bit fixed point Flash reports, each product rounded down. */
function concatKept(parent: Color, child: Color): Color {
  const c = { ...child };
  for (const [mul, add] of CHANNELS) {
    const m = parent[mul] * 256;
    c[mul] = coefficient(Math.floor(child[mul] * m)) / 256;
    c[add] = coefficient(Math.floor((child[add] * m) / 256) + parent[add]);
  }

  return c;
}

export function transformNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  /** Each 3D object's own Matrix3D, while it shares the object's matrix (`matrix3D`). */
  const bound = new WeakMap<DisplayObject, AsObject>();

  /** The renderer's units a pixel off the stage, for what is under `root`. */
  const detachedUnits = (root: DisplayObject): number =>
    unitsAt(s.air && root !== s.stage ? s.lifecycle.detachedQuality(root) : s.quality);

  class TransformNatives {
    declare $display: DisplayObject;

    "flash.geom:Transform::ctor"(display: Value): void {
      this.$display = (display as AsObject).$display;
    }

    /** Null in 3D. */
    get matrix(): Value {
      return this.$display.space ? null : matrixObject(s, this.$display.matrix);
    }

    /** Null puts the object in 3D, its matrix3D made from the 2D one; a matrix takes it back to 2D. */
    set matrix(v: Value) {
      this.$display.touch();
      if (v) {
        assignMatrix(s, this.$display, v as AsObject);
      } else {
        this.$display.enter3D();
      }
    }

    get colorTransform(): Value {
      return colorObject(s, this.$display.colorTransform ?? IDENTITY_COLOR);
    }

    set colorTransform(v: Value) {
      if (v === null || v === undefined) {
        throw s.rt.error("TypeError", 2007, "colorTransform");
      }

      this.$display.colorTransform = keptColor(colorOf(s, v as AsObject));
      this.$display.touch();
      this.$display.invalidate(TRANSFORM);
    }

    /**
     * Its own scroll's shift left out, as Flash's does, its parents' taken in; null for a 3D
     * object. Under one, adl gives it in the space of the bitmap that object is drawn into: up
     * to the 3D object, then moved by the bitmap's corner, two pixels out from its bounds'
     * top left out to whole pixels (the `three-d-bounds` case).
     */
    get concatenatedMatrix(): Value {
      const d = this.$display;
      if (d.space) {
        return null;
      }

      let root = d;
      let p = d.parent;
      for (; p && p !== s.stage && !p.space; p = p.parent) {
        root = p;
      }

      if (!p) {
        // With no stage ancestor (including the Stage itself), Flash reports
        // the object's own matrix in raster samples, ignoring detached parents.
        const scale = 20 / detachedUnits(root);
        const local = d.matrix;
        return matrixObject(s, {
          a: Math.fround(Math.fround(local.a) * scale),
          b: Math.fround(Math.fround(local.b) * scale),
          c: Math.fround(Math.fround(local.c) * scale),
          d: Math.fround(Math.fround(local.d) * scale),
          tx: offstageTranslation(local.tx, scale),
          ty: offstageTranslation(local.ty, scale),
        });
      }

      if (p === s.stage) {
        return matrixObject(s, unitsMatrix(d, s.stage, unitsAt(s.quality)));
      }

      let m = d.matrix;
      for (let o = d.parent; o && o !== p; o = o.parent) {
        m = concat(m, o.placed);
      }

      const r = bounds(p, true);
      if (r) {
        m = { ...m, tx: m.tx + 2 - Math.floor(r.xMin), ty: m.ty + 2 - Math.floor(r.yMin) };
      }

      return matrixObject(s, m);
    }

    /**
     * The color transform to the stage, from the top down, as the order shows in what each
     * product rounds; off the stage, the object's own.
     */
    get concatenatedColorTransform(): Value {
      const d = this.$display;
      const own = d.colorTransform ?? IDENTITY_COLOR;
      const colors: Color[] = [];
      let p = d.parent;
      for (; p && p !== s.stage; p = p.parent) {
        if (p.colorTransform) {
          colors.push(p.colorTransform);
        }
      }

      if (!p || colors.length === 0) {
        return colorObject(s, own);
      }

      return colorObject(s, concatKept(colors.reduceRight(concatKept), own));
    }

    /**
     * The object's own Matrix3D, null in 2D: one, which shares its matrix, so that what a script
     * does to it moves the object and what the object's properties do shows in it, as adl's
     * does (Matrix3D's natives tell its `$owner`). A new one once the object leaves 3D.
     */
    get matrix3D(): Value {
      const d = this.$display;
      const space = d.space;
      if (!space) {
        return null;
      }

      let m = bound.get(d);
      if (!m || m.$matrix3D !== space.raw) {
        m = s.rt.construct(s.rt.classNamed("flash.geom::Matrix3D")) as AsObject;
        m.$matrix3D = space.raw;
        m.$owner = d;
        bound.set(d, m);
      }

      return m;
    }

    /**
     * Taken as the object's own, and apart into the 3D properties, as adl
     * does, even one of the same values; null back to 2D, at the identity.
     * The object's own Matrix3D set back changes nothing, its properties
     * kept as they were set. One that is another object's is refused, as is
     * any whose float32 determinant is 0.
     */
    set matrix3D(v: Value) {
      const d = this.$display;
      const held = bound.get(d);
      if (!v) {
        if (held) {
          held.$owner = null;
          bound.delete(d);
        }

        d.touch();
        d.setMatrix3D(null);
        return;
      }

      const m = v as AsObject;
      const raw = m.$matrix3D as Float32Array;
      if (m === held && d.space?.raw === raw) {
        d.touch();
        return;
      }

      const owner = m.$owner as DisplayObject | null | undefined;
      if (owner && owner !== d && owner.space?.raw === raw) {
        throw s.rt.error("ArgumentError", 2189);
      }

      if (determinant3D(raw) === 0) {
        throw s.rt.error("ArgumentError", 2188);
      }

      if (held) {
        held.$owner = null;
      }

      d.touch();
      d.setMatrix3D(raw, false, true);
      m.$owner = d;
      bound.set(d, m);
    }

    /**
     * The matrix3D from this object's space to `relativeTo`'s, through
     * their concatenated transforms, each 2D one taken as 3D; null for an
     * object in 2D, as Flash gives.
     */
    getRelativeMatrix3D(relativeTo: Value): Value {
      if (relativeTo === null || relativeTo === undefined) {
        throw s.rt.error("TypeError", 2007, "relativeTo");
      }

      const d = this.$display;
      if (!d.space) {
        return null;
      }

      const target: DisplayObject = (relativeTo as AsObject).$display;
      const toTarget = invert3D(concatenated3D(target)) ?? identity3D();
      const m = s.rt.construct(s.rt.classNamed("flash.geom::Matrix3D")) as AsObject;
      (m.$matrix3D as Float32Array).set(multiply3D(toTarget, concatenated3D(d)));
      return m;
    }

    /** A new one of this object's, which reads and writes this object's; null for an object with none. */
    get perspectiveProjection(): Value {
      const d = this.$display;
      return d.projection || alwaysProjects(s, d) ? projectionObject(s, d) : null;
    }

    set perspectiveProjection(v: Value) {
      this.$display.projection = v ? projectionFrom(s, v as AsObject) : null;
      // What is in it is drawn through it.
      this.$display.invalidate(TRANSFORM);
    }

    /**
     * The bounds on the stage, or, off it, by the object's own matrix alone, in the renderer's
     * whole pixels (pixelBox). Flash has a box of no size at its origin for a TextField, a
     * static text, a Bitmap, a Video and a Shape or MorphShape from the SWF (the `morph-bounds`
     * case); one a script draws in has its drawing's.
     */
    get pixelBounds(): Value {
      const d = this.$display;
      let root = d;
      let p: DisplayObject | null = d;
      for (; p && p !== s.stage && !p.space; p = p.parent) {
        root = p;
      }

      const rectangle = s.rt.classNamed("flash.geom::Rectangle");
      const point = d.drawing === null && !(d instanceof Container);
      if (p?.space) {
        // Through a plane, the box's edges out to whole pixels.
        const own = point ? null : ownTwips(d, true, false);
        const r = boxIn(own ?? { xMin: 0, yMin: 0, xMax: 0, yMax: 0 }, d, s.stage, s.stage);
        const x = Math.ceil(r.xMin / 20) + 0;
        const y = Math.ceil(r.yMin / 20) + 0;
        return s.rt.construct(
          rectangle,
          x,
          y,
          Math.ceil(r.xMax / 20) - x,
          Math.ceil(r.yMax / 20) - y,
        );
      }

      const units = p === null ? detachedUnits(root) : unitsAt(s.quality);
      const r = pixelBox(d, s.stage, units, p === null, point);
      return s.rt.construct(rectangle, r.x, r.y, r.width, r.height);
    }
  }

  /** `d`'s transform to the top of its list, each 2D matrix taken as 3D. */
  const concatenated3D = (d: DisplayObject): Raw => {
    let m = identity3D();
    for (let o: DisplayObject | null = d; o && o !== s.stage; o = o.parent) {
      const local = o.space
        ? o.space.shown
        : Float32Array.of(
            o.matrix.a,
            o.matrix.b,
            0,
            0,
            o.matrix.c,
            o.matrix.d,
            0,
            0,
            0,
            0,
            1,
            0,
            o.matrix.tx,
            o.matrix.ty,
            0,
            1,
          );
      m = multiply3D(local, m);
    }

    return m;
  };

  avm2.registerNativeClass(natives, "flash.geom::Transform", TransformNatives);
  return natives;
}
