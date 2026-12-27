// flash.geom's AS2 classes in node: what a clip keeps of the matrix and the
// colour transform a Transform sets, and Matrix's and ColorTransform's own
// arithmetic, as Flash Player 32 gave them for the same scripts (SWF 8, 10
// and 15 alike).
import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "../network.ts";

test("transform.matrix cuts the translation to twips as _x does, and keeps the rest in single precision", async () => {
  const played = await play(`
var c = _root.createEmptyMovieClip("c", 1);
function kept(at) {
  c.transform.matrix = new flash.geom.Matrix(1, 0, 0, 1, at, -at);
  var m = c.transform.matrix; var r = m.tx + "," + m.ty + " " + c._x + "," + c._y;
  c._x = 0; c._x = at; trace(r + " " + c._x);
}
kept(10.13); kept(-5.08); kept(0.049); kept(-0.049); kept(0.075); kept(-0.075); kept(10.149999); kept(1.15);
kept(107374182.35); kept(107374182.4); kept(-1e10); kept(1/0); kept(0/0);
c.transform.matrix = new flash.geom.Matrix(2.123456789, 0.1, -1e-9, 1e10, "3.129", null); trace(c.transform.matrix);
var d = _root.createEmptyMovieClip("d", 2); d.transform = c.transform; trace(d.transform.matrix);`);

  const least = "-107374182.4";
  assert.deepEqual(take(played), [
    "10.1,-10.1 10.1,-10.1 10.1",
    "-5.05,5.05 -5.05,5.05 -5.05",
    "0,0 0,0 0",
    "0,0 0,0 0",
    "0.05,-0.05 0.05,-0.05 0.05",
    "-0.05,0.05 -0.05,0.05 -0.05",
    "10.1,-10.1 10.1,-10.1 10.1",
    "1.15,-1.15 1.15,-1.15 1.15",
    "107374182.35,-107374182.35 107374182.35,-107374182.35 107374182.35",
    `${least},${least} ${least},${least} ${least}`,
    `${least},${least} ${least},${least} ${least}`,
    `${least},${least} ${least},${least} ${least}`,
    // A NaN goes in as any number that does not fit; _x takes none.
    `${least},${least} ${least},${least} 0`,
    ...Array(2).fill(
      `(a=2.12345671653748, b=0.100000001490116, c=-9.99999971718069e-10, d=10000000000, tx=3.1, ty=${least})`,
    ),
  ]);
});

test("a clip's colour offsets and multipliers are cut toward zero as they are set", async () => {
  // As an offset and as a multiplier's 256ths; what no int holds is -2^31, whose low 16 bits are 0.
  const cases: [string, string, string][] = [
    ["10.7", "10,-10", "10.69921875"],
    ["-0.999", "0,0", "-0.99609375"],
    ["-1.5", "-1,1", "-1.5"],
    ["0.003", "0,0", "0"],
    ["-0.0078", "0,0", "-0.00390625"],
    ["-255.9", "-255,255", "0.1015625"],
    ["32767.9", "32767,-32767", "-0.1015625"],
    ["32768", "-32768,-32768", "0"],
    ["-32769.5", "32767,-32767", "-1.5"],
    ["-66682.5", "-1146,1146", "-122.5"],
    ["8388607.999", "-1,1", "-0.00390625"],
    ["-8388609", "-1,1", "0"],
    ["2147483647.5", "-1,1", "0"],
    ["2147483648", "0,0", "0"],
    ["4294967301", "0,0", "0"],
    ["0/0", "0,0", "0"],
    ["-1/0", "0,0", "0"],
  ];
  const played = await play(`
var c = _root.createEmptyMovieClip("c", 1);
function kept(n) {
  c.transform.colorTransform = new flash.geom.ColorTransform(n, 1, 1, 1, n, -n, 0, 0);
  var t = c.transform.colorTransform; trace(t.redOffset + "," + t.greenOffset + " " + t.redMultiplier);
}
${cases.map(([n]) => `kept(${n});`).join("\n")}
var k = new Color(c); k.setTransform({ra: 4294967301, rb: 4294967301}); var t = k.getTransform(); trace(t.ra + "," + t.rb);
k.setTransform({ra: 838860801, rb: 70000.7}); t = k.getTransform(); trace(t.ra + "," + t.rb);`);

  // Color's offsets are taken modulo 2^32 where ColorTransform's are cast, its multipliers cast.
  assert.deepEqual(take(played), [
    ...cases.map(([, offsets, mul]) => `${offsets} ${mul}`),
    "0,5",
    "0,4464",
  ]);
});

test("concatenatedColorTransform rounds each parent's product down, in 16 bits", async () => {
  // A parent's multiplier and offset, a child's two, and red and green (the child's negated) through both.
  const cases: [string, string][] = [
    ["0.5, 0, 1, -3", "0.5,-0.5,-2,1"],
    ["-0.5, 1, 1, 3", "-0.5,0.5,-1,2"],
    ["0.3, 1, 0.7, -10", "0.20703125,-0.2109375,-2,3"],
    ["-0.3, 1, 0.7, 10.9", "-0.2109375,0.20703125,-2,3"],
    ["0.999, 0, 0.999, -1", "0.9921875,-0.99609375,-1,0"],
    ["1.7, 200, 1.7, 200", "2.88671875,-2.890625,539,-140"],
    ["127.5, 0, 1, -523", "127.5,-127.5,-1147,1146"],
    ["2, 0, 1, 20000", "2,-2,-25536,25536"],
    ["100, 0, 100, 0", "16,-16,0,0"],
  ];
  const played = await play(`
var CT = flash.geom.ColorTransform; var p = _root.createEmptyMovieClip("p", 1); var k = p.createEmptyMovieClip("k", 1);
function through(m, o, km, ko) {
  p.transform.colorTransform = new CT(m, m, 1, 1, o, o, 0, 0); k.transform.colorTransform = new CT(km, -km, 1, 1, ko, -ko, 0, 0);
  var t = k.transform.concatenatedColorTransform; trace([t.redMultiplier, t.greenMultiplier, t.redOffset, t.greenOffset]);
}
${cases.map(([args]) => `through(${args});`).join("\n")}`);

  assert.deepEqual(
    take(played),
    cases.map(([, expected]) => expected),
  );
});

test("concatenatedColorTransform multiplies from the root down, which three in a row tell", async () => {
  // Flash Player 32's: the multipliers and offsets of three clips each in the next, the
  // innermost's green ones negated, and red and green through them all.
  const cases: [string, string][] = [
    ["0.3, 1, 0.7, -10, 0.9, 7", "0.18359375,-0.1875,-1,-4"],
    ["-0.7, 5, 0.3, 33, 0.51, -9", "-0.109375,0.10546875,-18,-21"],
    ["100, 0, 100, 3, 0.1, 20", "1.5625,-1.5625,620,-20"],
    ["0.999, 0, 0.999, -1, 0.999, -1", "0.98828125,-0.9921875,-2,-1"],
    ["3.3, 200, 60, 20000, 1.7, 300", "-98.875,98.87109375,-16856,18057"],
  ];
  const played = await play(`
var CT = flash.geom.ColorTransform; var g = _root.createEmptyMovieClip("g", 1); var p = g.createEmptyMovieClip("p", 1); var k = p.createEmptyMovieClip("k", 1);
function show(d) { var t = d.transform.concatenatedColorTransform; trace([t.redMultiplier, t.greenMultiplier, t.redOffset, t.greenOffset]); }
function through(gm, go, pm, po, km, ko) {
  g.transform.colorTransform = new CT(gm, gm, 1, 1, go, go, 0, 0); p.transform.colorTransform = new CT(pm, pm, 1, 1, po, po, 0, 0);
  k.transform.colorTransform = new CT(km, -km, 1, 1, ko, -ko, 0, 0); show(k);
}
${cases.map(([args]) => `through(${args});`).join("\n")}
_root.transform.colorTransform = new CT(0.33, 0.61, 1, 1, 11, -7, 0, 0); through(${cases[0][0]}); show(_root);`);

  assert.deepEqual(
    take(played),
    [...cases.map(([, expected]) => expected), "0.0546875,-0.11328125,10,-10"].concat(
      "0.328125,0.609375,11,-7",
    ),
  );
});

test("Matrix.invert inverts an unturned matrix by axis, even one flattened, and makes a singular one the identity", async () => {
  const cases: [string, string][] = [
    ["2, 0, 0, 4, 8, 12", "(a=0.5, b=0, c=0, d=0.25, tx=-4, ty=-3)"],
    ["2, 0, 0, 0, 8, 12", "(a=0.5, b=0, c=0, d=Infinity, tx=-4, ty=-Infinity)"],
    ["0, 0, 0, 2, 8, 12", "(a=Infinity, b=0, c=0, d=0.5, tx=-Infinity, ty=-6)"],
    ["-2, 0, 0, 0, 8, -12", "(a=-0.5, b=0, c=0, d=Infinity, tx=4, ty=Infinity)"],
    ["2, 0, 0, 0, 8, 0", "(a=0.5, b=0, c=0, d=Infinity, tx=-4, ty=NaN)"],
    ["0, 0, 0, 0, 0, 0", "(a=Infinity, b=0, c=0, d=Infinity, tx=NaN, ty=NaN)"],
    ["0, false, '0', 4, 5, 6", "(a=Infinity, b=0, c=0, d=0.25, tx=-Infinity, ty=-1.5)"],
    // Another axis' NaN, infinity or scale too small to multiply by is no matter.
    ["0/0, 0, 0, 1, 3, 4", "(a=NaN, b=0, c=0, d=1, tx=NaN, ty=-4)"],
    ["1/0, 0, 0, 1, 3, 4", "(a=0, b=0, c=0, d=1, tx=0, ty=-4)"],
    [
      "1e-200, 0, 0, 1e-200, 3, 0",
      "(a=9.99999999999999e+199, b=0, c=0, d=9.99999999999999e+199, tx=-3e+200, ty=0)",
    ],
    // With a turn or a skew, through the determinant.
    ["0, 1, 1, 0, 3, 4", "(a=0, b=1, c=1, d=0, tx=-4, ty=-3)"],
    ["2, 0, 0.5, 4, 5, 6", "(a=0.5, b=0, c=-0.0625, d=0.25, tx=-2.125, ty=-1.5)"],
    ["1, 2, 2, 4, 7, 9", "(a=1, b=0, c=0, d=1, tx=0, ty=0)"],
    ["1, 1, 0, 0, 3, 4", "(a=1, b=0, c=0, d=1, tx=0, ty=0)"],
    ["0, 0, 1, 0, 3, 4", "(a=1, b=0, c=0, d=1, tx=0, ty=0)"],
    ["1e-200, 1e-200, 0, 1e-200, 3, 4", "(a=1, b=0, c=0, d=1, tx=0, ty=0)"],
    ["1, 0/0, 0, 1, 3, 4", "(a=NaN, b=NaN, c=NaN, d=NaN, tx=NaN, ty=NaN)"],
  ];
  const played = await play(`
function inverted(a, b, c, d, tx, ty) { var m = new flash.geom.Matrix(a, b, c, d, tx, ty); m.invert(); trace(m); return m; }
${cases.map(([args]) => `inverted(${args});`).join("\n")}
var m = inverted(49, 0, 0, 0.3, 49, 0.9); trace((m.a == 1 / 49) + " " + (m.tx == -49 * (1 / 49)) + " " + (m.ty == -0.9 * (1 / 0.3)));`);

  assert.deepEqual(take(played), [
    ...cases.map(([, expected]) => expected),
    // Multiplied by the inverse scale, not divided by the scale.
    "(a=0.0204081632653061, b=0, c=0, d=3.33333333333333, tx=-1, ty=-3)",
    "true true true",
  ]);
});

test("ColorTransform.rgb is the signed colour of its offsets, each cut to an int and laid over the next", async () => {
  const cases: [string, number][] = [
    ["17, 34, 51", 0x112233],
    ["255, 255, 255", 0xffffff],
    ["0, -1, 0", -256],
    ["1, 256, 0", 65536],
    ["300, 300, 300", 0x12d2d2c],
    ["-1.9, -2.9, -3.9", -3],
    ["-0.5, 0, 0", 0],
    ["32768, 0, 0", -2147483648],
    ["65536, 1, 1", 257],
    // A blue no int holds is the least one; red's and green's have no low bits to shift up.
    ["1, 2, 0/0", -2147417600],
    ["0, 0, 4294967297.5", -2147483648],
    ["1/0, 1e10, 3", 3],
  ];
  const played = await play(`
var CT = flash.geom.ColorTransform; var c = _root.createEmptyMovieClip("c", 1);
function rgb(r, g, b) {
  var t = new CT(1, 1, 1, 1, r, g, b, 9); trace(t.rgb);
}
${cases.map(([args]) => `rgb(${args});`).join("\n")}
c.transform.colorTransform = new CT(1, 1, 1, 1, 0, -1, 0, 0); trace(new Color(c).getRGB() + " " + c.transform.colorTransform.rgb);
var t = new CT(0.5, 0.5, 0.5, 0.5, 1, 2, 3, 4); t.rgb = -1; trace(t.rgb + " " + t);`);

  assert.deepEqual(take(played), [
    ...cases.map(([, expected]) => String(expected)),
    "-256 -256",
    "16777215 (redMultiplier=0, greenMultiplier=0, blueMultiplier=0, alphaMultiplier=0.5, redOffset=255, greenOffset=255, blueOffset=255, alphaOffset=4)",
  ]);
});
