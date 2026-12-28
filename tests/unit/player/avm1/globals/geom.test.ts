// flash.geom's AS2 classes in node: what a clip keeps of the matrix and the
// colour transform a Transform sets, and Matrix's and ColorTransform's own
// arithmetic, as Flash Player 32 gave them for the same scripts (SWF 8, 10
// and 15 alike).
import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "../network.ts";

test("transform.matrix leaves the scales and the rotation as they were in SWF 8, and sets them from 9", async () => {
  const source = `
var c = _root.createEmptyMovieClip("c", 1);
function show(what) {
  var m = c.transform.matrix;
  trace(what + ": " + [m.a, m.b, m.c, m.d] + " | " + c._rotation + " " + c._xscale + " " + c._yscale);
}
c.transform.matrix = new flash.geom.Matrix(0, 3, -2, 0, 5, 6); show("set");
c._xscale = 100; show("the scale it had");
c._rotation = 90; show("turned");
c._yscale = 50; c.transform.matrix = new flash.geom.Matrix(2, 0, 0, 2, 5, 6); show("set again");
var o = _root.createEmptyMovieClip("o", 2); o._rotation = 20;
c.transform = o.transform; show("transform");`;
  assert.deepEqual(take(await play(source)), [
    "set: 0,3,-2,0 | 0 100 100",
    "the scale it had: 0,3,-2,0 | 0 100 100",
    "turned: 0,1,-1,0 | 90 100 100",
    "set again: 2,0,0,2 | 90 100 50",
    "transform: 0.939697265625,0.342025756835938,-0.342025756835938,0.939697265625 | 90 100 50",
  ]);
  assert.deepEqual(take(await play(source, {}, 9)), [
    "set: 0,3,-2,0 | 90 300 200",
    "the scale it had: 0,1,-2,0 | 90 100 200",
    "turned: 0,1,-2,0 | 90 100 200",
    "set again: 2,0,0,2 | 0 200 200",
    "transform: 0.939697265625,0.342025756835938,-0.342025756835938,0.939697265625 | 20.0002112107199 100.00062846614 100.00062846614",
  ]);
});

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

test("a class written in ActionScript fills `this` in as a function too, and one given nothing calls its own method", async () => {
  const played = await play(`
function show(n, o) { var s = n + ":"; for (var k in o) { s += " " + k + "=" + o[k]; } trace(s); }
var m = {}; trace(flash.geom.Matrix.call(m, 1, 2, 3, 4, 5, 6)); show("matrix", m);
m = {}; flash.geom.Matrix.call(m); show("no matrix", m);
m = {}; flash.geom.Point.call(m, 1, 2); show("point", m);
m = {}; flash.geom.Point.call(m); show("point of nothing", m);
m = {}; flash.geom.Rectangle.call(m, 1, 2, 3, 4); show("rectangle", m);
m = {}; flash.geom.Rectangle.call(m); show("no rectangle", m);
m = {}; flash.geom.ColorTransform.call(m, 1, 2, 3, 4, 5, 6, 7, 8); show("native", m);
m = {}; Error.call(m, "why"); show("error", m);
m = {}; ContextMenuItem.call(m, "x"); trace(m.caption + " " + m.enabled);
function M() { super(); trace(this.a); }
M.prototype = new flash.geom.Matrix(); M.prototype.identity = function () { this.a = 9; }; new M();`);
  assert.deepEqual(take(played), [
    "undefined",
    "matrix: ty=6 tx=5 d=4 c=3 b=2 a=1",
    "no matrix:",
    "point: y=2 x=1",
    "point of nothing: x=0 y=0",
    "rectangle: height=4 width=3 y=2 x=1",
    "no rectangle:",
    "native:",
    "error: message=why",
    "x true",
    "9",
  ]);
});

test("a second super() leaves a native object as the first made it", async () => {
  const played = await play(`
function show(o, f) { var s = ""; for (var i = 0; i < f.length; i++) { s += " " + o[f[i]]; } trace(s); }
var five = {}; five.valueOf = function () { trace("asked"); return 5; };
function T() { super(10, 20, 3); super(20, 10, five); show(this, ["blurX", "blurY", "quality"]); }
T.prototype = new flash.filters.BlurFilter(1, 2, 1); new T();
function N() { super(1); super(2); trace(this.valueOf()); } N.prototype = new Number(0); new N();
function A() { super(1, 2); super(3, 4, 5); trace(this); } A.prototype = new Array(); new A();
function C() { super(1, 1, 1, 1, 9, 8, 7, 6); super(0, 0, 0, 0, 1, 2, 3, 4); show(this, ["redMultiplier", "redOffset"]); }
C.prototype = new flash.geom.ColorTransform(); new C();
function F() { super("Arial", 12); super("Times", 13); show(this, ["font", "size"]); } F.prototype = new TextFormat(); new F();
function S() { super("one"); super("two"); trace(this.valueOf()); } S.prototype = new String(""); new S();
function D() { super(2000, 1); super(1999, 5); trace(this.getFullYear()); } D.prototype = new Date(0); new D();`);
  // A String and a Date take the second's.
  assert.deepEqual(take(played), [
    "asked",
    " 10 20 3",
    "1",
    "1,2",
    " 1 9",
    " Arial 12",
    "two",
    "1999",
  ]);
});

// What follows is as Flash Player 32 traced it for the same scripts, and the corpus's `point`,
// `rectangle` and `matrix`: Flash wrote these classes in ActionScript.
test("Point, Rectangle and Matrix join what their `+` finds strings, and count with the rest", async () => {
  const played = await play(`
var Point = flash.geom.Point, Rectangle = flash.geom.Rectangle, Matrix = flash.geom.Matrix;
var r = new Rectangle("1", "2", "3", "4");
trace(r.right + " " + r.bottom + " " + r.bottomRight + " " + r.contains(5, 6) + " " + r.contains(5, 50));
r.offset(1, 2); trace(r); r.inflate("1", 1); trace(r); r.left = 5; trace(r);
trace(new Point("1", 2).add(new Point(3, "4")) + " " + new Point("5", 2).subtract(new Point(3, "4")));
trace(Point.interpolate(new Point(4, 8), new Point("2", 4), 0.5));
var m = new Matrix(1, 0, 0, 1, "5", 6); m.translate(1, "2"); trace(m);`);
  assert.deepEqual(take(played), [
    "13 24 (x=13, y=24) true false",
    "(x=11, y=22, w=3, h=4)",
    "(x=10, y=21, w=32, h=42)",
    "(x=5, y=21, w=325, h=42)",
    "(x=13, y=24) (x=2, y=-2)",
    "(x=21, y=6)",
    "(a=1, b=0, c=0, d=1, tx=51, ty=62)",
  ]);
});

test("equals asks for its own class and compares by ==, and distance for a subtract", async () => {
  const played = await play(`
var Point = flash.geom.Point, Rectangle = flash.geom.Rectangle, n = 0 / 0, p = new Point(1, n);
trace(p.equals(new Point("1", n)) + " " + p.equals({ x: 1, y: n }) + " " + p.equals());
var r = new Rectangle(1, 2, 3, 4);
trace(r.equals(new Rectangle("1", "2", true, 4)) + " " + r.equals(new Rectangle("1", "2", "3", 4)) + " " + r.equals({ x: 1, y: 2, width: 3, height: 4 }));
trace(Point.distance(new Point(0, 0), new Point(3, 4)) + " " + Point.distance({ x: 0, y: 0 }, p));
trace(Point.distance(new Point(0, 0), { x: 3, y: 4 }));`);
  assert.deepEqual(take(played), ["true false false", "false true false", "5 undefined", "5"]);
});

test("the geom classes' methods call each other, their accessors and Math by name", async () => {
  const played = await play(`
var Point = flash.geom.Point, Rectangle = flash.geom.Rectangle, Matrix = flash.geom.Matrix;
function told(o, name) {
  var kept = o[name];
  o[name] = function () { trace(name + "(" + arguments + ")"); return kept.apply(this, arguments); };
}
ASSetPropFlags(Math, null, 0, 7);
told(Math, "sqrt"); told(Math, "cos"); told(Math, "max");
var names = ["identity", "rotate", "scale", "concat", "createBox", "deltaTransformPoint"];
for (var i = 0; i < names.length; i++) { told(Matrix.prototype, names[i]); }
told(Rectangle.prototype, "setEmpty"); told(Rectangle.prototype, "isEmpty");
new Point(3, 4).normalize(10);
var m = new Matrix(); m.createGradientBox(1638.4, 819.2);
m = new Matrix(1, 1, 0, 1, 2, 3); m.invert(); trace(m);
new Rectangle(0, 0, 2, 2).intersection(new Rectangle(1, 1, 2, 2));`);
  assert.deepEqual(take(played), [
    "sqrt(25)",
    "identity()",
    "createBox(1,0.5,0,819.2,409.6)",
    "identity()",
    "rotate(0)",
    "cos(0)",
    "concat((a=1, b=0, c=0, d=1, tx=0, ty=0))",
    "scale(1,0.5)",
    "concat((a=1, b=0, c=0, d=0.5, tx=0, ty=0))",
    "deltaTransformPoint((x=2, y=3))",
    "(a=1, b=-1, c=0, d=1, tx=-2, ty=-1)",
    "setEmpty()",
    "isEmpty()",
    "isEmpty()",
    "max(0,1)",
    "max(0,1)",
  ]);
});

// A matrix or rectangle of plain numbers takes a shortcut past the calls Flash's ActionScript
// makes; a watched one makes them all.
test("Matrix and Rectangle come to the same by their shortcut as by every call", async () => {
  const played = await play(`
var Rectangle = flash.geom.Rectangle, Matrix = flash.geom.Matrix;
var odd = [0, 1, -1, 0.1, 2.5, -7.25, 1e10, 1e-9, 0 / 0, 1 / 0, -1 / 0, 3, 100, -0.3], whole = [0, 1, 2, 3, 4, 5, 6, 7];
var seed = 7, wrong = 0, met = 0;
function pick(from) { seed = (seed * 48271) % 2147483647; return from[seed % from.length]; }
function keep(name, old, value) { return value; }
function order(o) { var s = ""; for (var n in o) { s += n + ","; } return s; }
function check(what, p, q, names) {
  for (var i = 0; i < names.length; i++) {
    var a = p[names[i]], b = q[names[i]];
    if (a !== b || 1 / a != 1 / b) { wrong++; trace(what + " " + names[i] + ": " + p + " for " + q); }
  }
  if (order(p) != order(q)) { wrong++; trace(what + " in order " + order(p) + " for " + order(q)); }
}
var m = ["a", "b", "c", "d", "tx", "ty"], r = ["x", "y", "width", "height"];
for (var i = 0; i < 120; i++) {
  var from = i % 2 ? whole : odd, v = [], w = [];
  for (var j = 0; j < 6; j++) { v.push(pick(from)); w.push(pick(from)); }
  var p = new Matrix(v[0], v[1], v[2], v[3], v[4], v[5]), q = p.clone(), by = new Matrix(w[0], w[1], w[2], w[3], w[4], w[5]);
  q.watch("a", keep);
  p.rotate(w[0]); q.rotate(w[0]); check("rotate", p, q, m);
  p.scale(w[1], w[2]); q.scale(w[1], w[2]); check("scale", p, q, m);
  p.concat(by); q.concat(by); check("concat", p, q, m);
  p.concat(p); q.concat(q); check("concat of itself", p, q, m);
  p.createBox(w[0], w[1], w[2], w[3], w[4]); q.createBox(w[0], w[1], w[2], w[3], w[4]); check("createBox", p, q, m);
  p.createGradientBox(w[0], w[1], w[2]); q.createGradientBox(w[0], w[1], w[2]); check("createGradientBox", p, q, m);
  p.createBox(2, 3, 0, "7", null); q.createBox(2, 3, 0, "7", null); check("createBox of a string", p, q, m);
  var s = new Rectangle(v[0], v[1], v[2], v[3]), t = s.clone(), o = new Rectangle(w[0], w[1], w[2], w[3]);
  t.watch("x", keep);
  check("intersection", s.intersection(o), t.intersection(o), r);
  check("union", s.union(o), t.union(o), r);
  if (s.intersects(o) !== t.intersects(o)) { wrong++; trace("intersects " + s + " " + o); }
  met += s.intersects(o) ? 1 : 0;
}
trace(wrong + " wrong, " + (met > 10 && met < 110));`);
  assert.deepEqual(take(played), ["0 wrong, true"]);
});

// As Flash Player 32 traced it.
test("Matrix and Rectangle call what a script put in the place of theirs", async () => {
  const played = await play(`
var Rectangle = flash.geom.Rectangle, Matrix = flash.geom.Matrix;
var wide = new Rectangle(0, 0, 4, 4), high = new Rectangle(1, 1, 4, 4), one = new Matrix(1, 2, 3, 4, 5, 6);
flash.geom.Rectangle = function () { trace("a Rectangle"); };
trace(typeof high.intersection(wide)); flash.geom.Rectangle = Rectangle;
flash.geom.Matrix = function (a) { trace("a Matrix of " + a); };
one.scale(3, 3); flash.geom.Matrix = Matrix;
one.concat = function (m) { trace("concat " + m); };
one.scale(2, 3); one.createBox(1, 1, 0); trace(one);
var got = new Matrix(1, 0, 0, 1, 0, 0);
got.addProperty("a", function () { return 9; }, function (x) { trace("a = " + x); });
got.scale(2, 2); trace(got);
var first = new Matrix(1, 0, 0, 1, 3, 4);
Matrix.prototype.addProperty("tx", function () { return this.kept; }, function (x) { trace("tx = " + x); this.kept = x; });
first.scale(2, 2); trace(first);
wide.isEmpty = function () { trace("asked"); return true; };
trace(wide.intersects(high) + " " + high.intersection(wide));
Rectangle.prototype.isEmpty = function () { trace("its class asked"); return false; };
trace(new Rectangle(0, 0, 4, 4).intersects(high));`);
  assert.deepEqual(take(played), [
    "a Rectangle",
    "object",
    "a Matrix of 3",
    "concat (a=2, b=0, c=0, d=3, tx=0, ty=0)",
    "concat (a=1, b=0, c=0, d=1, tx=0, ty=0)",
    "concat (a=1, b=0, c=0, d=1, tx=0, ty=0)",
    "(a=1, b=0, c=0, d=1, tx=0, ty=0)",
    "a = 18",
    "(a=9, b=0, c=0, d=2, tx=0, ty=0)",
    "tx = 0",
    "(a=2, b=0, c=0, d=2, tx=6, ty=8)",
    "asked",
    "asked",
    "false (x=0, y=0, w=0, h=0)",
    "its class asked",
    "its class asked",
    "its class asked",
    "true",
  ]);
});

test("a turned clip is as wide as what it holds, and its bounds elsewhere are its own box's", async () => {
  // AIR's traces, which Flash Player 32's are but for concatenatedMatrix's last bits.
  const source = `
function clip(p, name, depth, m, box) {
  var c = p.createEmptyMovieClip(name, depth);
  if (box) {
    c.beginFill(0, 100); c.moveTo(box[0], box[1]); c.lineTo(box[2], box[1]); c.lineTo(box[2], box[3]); c.lineTo(box[0], box[3]); c.lineTo(box[0], box[1]); c.endFill();
  }
  c.transform.matrix = new flash.geom.Matrix(m[0], m[1], m[2], m[3], m[4], m[5]);
  return c;
}
function show(name, c, to) {
  var own = c.getBounds(c), there = c.getBounds(to), t = c.transform;
  trace(name + " " + c._width + " x " + c._height + " own " + [own.xMin, own.yMin, own.xMax, own.yMax].join(" ") + " there " + [there.xMin, there.yMin, there.xMax, there.yMax].join(" "));
  var m = t.concatenatedMatrix, p = t.pixelBounds;
  trace(name + " " + [p.x, p.y, p.width, p.height].join(" ") + " | " + [m.a, m.b, m.c, m.d, m.tx, m.ty].join(" "));
}
var above = clip(_root, "above", 1, [0.6, 0.8, -0.8, 0.6, 31.35, 12.65]);
var back = clip(above, "back", 1, [0.6, -0.8, 0.8, 0.6, 1.05, 2.2]);
var square = clip(back, "square", 1, [0.8, 0.6, -0.6, 0.8, 5.15, 7.7], [-10, -10, 10, 10]);
var far = clip(_root, "far", 2, [1.1, 0.35, -0.2, 0.9, -3.3, 8.45]);
var empty = clip(back, "empty", 3, [0.6, 0.8, -0.8, 0.6, 3, 4]);
show("square", square, back); show("square", square, far);
show("back", back, above); show("back", back, far);
show("above", above, _root); show("above", above, far);
show("empty", empty, empty); show("empty", empty, back);
clip(back, "bar", 2, [0.7, 0.7, -0.7, 0.7, 12.4, -20.6], [0, 0, 30, 7]);
show("two", back, _root);
back._width = 61.3; show("wide", back, _root);
above._height = 40; show("high", above, _root);`;
  const read = [
    "square 28 x 28 own -10 -10 10 10 there -8.85 -6.3 19.15 21.7",
    "square 21 8 28 28 | 0.800000071525574 0.600000083446503 -0.600000083446503 0.800000071525574 35.25 22.75",
    "square 28 x 28 own -10 -10 10 10 there 23.95 -12.05 46.95 15.7",
    "square 21 8 28 28 | 0.800000071525574 0.600000083446503 -0.600000083446503 0.800000071525574 35.25 22.75",
    "back 24.8 x 24.8 own -8.85 -6.3 19.15 21.7 there -9.35 -16.9 29.85 22.3",
    "back 21 8 28 28 | 1.00000011920929 0 0 1.00000011920929 30 15",
    "back 24.8 x 24.8 own -8.85 -6.3 19.15 21.7 there 20.95 -17.3 50 21",
    "back 21 8 28 28 | 1.00000011920929 0 0 1.00000011920929 30 15",
    "above 28 x 28 own -2.1 -9.7 22.7 15.1 there 18 5.15 52.75 39.85",
    "above 18 5 35 35 | 0.600000023841858 0.800000071525574 -0.800000071525574 0.600000023841858 31.25 12.75",
    "above 28 x 28 own -2.1 -9.7 22.7 15.1 there 20.25 -17 50.7 20.65",
    "above 18 5 35 35 | 0.600000023841858 0.800000071525574 -0.800000071525574 0.600000023841858 31.25 12.75",
    "empty 0 x 0 own 6710886.35 6710886.35 6710886.35 6710886.35 there 6710886.35 6710886.35 6710886.35 6710886.35",
    "empty 33 19 0 0 | 0.600000083446503 0.800000071525574 -0.800000071525574 0.600000083446503 33 19",
    "empty 0 x 0 own 6710886.35 6710886.35 6710886.35 6710886.35 there -1342174.2 9395246 -1342174.2 9395246",
    "empty 33 19 0 0 | 0.600000083446503 0.800000071525574 -0.800000071525574 0.600000083446503 33 19",
    "two 30.7 x 39.4 own -8.85 -20.6 33.4 21.7 there 21.35 -5.8 63.6 36.5",
    "two 21 -5 43 43 | 1.00000011920929 0 0 1.00000011920929 30 15",
  ];
  // A width set goes by the rotation the clip had before its matrix in SWF 8, and by the matrix's from 9.
  assert.deepEqual(take(await play(source)), [
    ...read,
    "wide 61.3 x 39.4 own -8.85 -20.6 33.4 21.7 there 6.35 -7 74.65 65.7",
    "wide 6 -6 69 73 | 0.870529174804688 1.16070568561554 -0.745141625404358 0.558856248855591 30 15",
    "high 43.75 x 40.05 own -11.8 -17 49.5 22.4 there 22.95 -4.6 66.7 35.4",
    "high 22 -4 44 40 | 0.713699400424957 0 0 1.01522827148438 31.25 12.75",
  ]);
  assert.deepEqual(take(await play(source, {}, 15)), [
    ...read,
    "wide 43.85 x 73 own -8.85 -20.6 33.4 21.7 there 12.55 -5.8 96.8 36.5",
    "wide 12 -5 85 43 | 1.99359750747681 -0.00079035758972168 0.000390633940696716 0.999691784381866 30 15",
    "high 81.1 x 41.15 own -2.55 -50.85 41.3 22.15 there 13.05 -18.25 94.6 58.25",
    "high 13 -18 82 77 | 0.599441528320313 0.7999267578125 -0.75732421875 0.567520141601563 31.25 12.75",
  ]);
});
