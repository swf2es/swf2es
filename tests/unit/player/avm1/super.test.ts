// Where `super` starts in a method the player calls by name, not a script:
// a conversion's, a handler's, a watcher's, and one a native class's own
// method calls, as Flash Player 32 has it from SWF 7 on and up to SWF 6.
import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "./network.ts";

const SUB = `function sub(C, B) { var p = C.prototype; p.__proto__ = B.prototype; p.__constructor__ = B; ASSetPropFlags(p, "constructor,__constructor__", 1); }
`;

const THREE = `${SUB}
function A() {} A.prototype.toString = function () { return "A"; }; A.prototype.valueOf = function () { return 7; };
function B() {} sub(B, A); B.prototype.toString = function () { return "B" + super.toString(); }; B.prototype.valueOf = function () { return 100 + super.valueOf(); };
function C() {} sub(C, B); var oa = new A(), ob = new B(), oc = new C();
trace(oc); trace([oa, ob, oc].join()); trace([oa * 1, ob * 1, oc * 1].join()); trace(ob < 200);
A.prototype.ev = function (n) { trace("A" + n); }; B.prototype.ev = function (n) { trace("B" + n); super.ev(n); };
var h = {}; AsBroadcaster.initialize(h); h.addListener(oc); h.broadcastMessage("ev", 1);
`;

test("a conversion's and a listener's super is above where the method was found", async () => {
  for (const version of [7, 8]) {
    assert.deepEqual(take(await play(THREE, {}, version)), [
      "BA",
      "A,BA,BA",
      "7,107,107",
      "true",
      "B1",
      "A1",
    ]);
  }
});

test("up to SWF 6 it is above the object's prototype, wherever the method was found", async () => {
  assert.deepEqual(take(await play(THREE, {}, 6)), [
    "BBA",
    "A,BA,BBA",
    "7,107,207",
    "true",
    "B1",
    "B1",
    "A1",
  ]);
});

test("a __resolve's and a watcher's super is above the object's prototype in every version", async () => {
  const source = `${SUB}
function A() {} A.prototype.__resolve = function (n) { return "A" + n; }; A.prototype.ev = function () { trace("A"); };
function B() {} sub(B, A); B.prototype.__resolve = function (n) { return "B" + super.__resolve(n); }; B.prototype.ev = function () { trace("B"); };
function C() {} sub(C, B); C.prototype.ev = function () { trace("C"); }; var b = new B(), c = new C(); trace(b.zip); trace(c.zip);
c.k = 1; c.watch("k", function (n, old, v) { super.ev(); return v; }); c.k = 2;`;

  for (const version of [7, 8]) {
    assert.deepEqual(take(await play(source, {}, version)), ["BAzip", "BBAzip", "B"]);
  }
});

test("a subclass of XML, LoadVars or StyleSheet passes on what its class calls", async () => {
  const source = `${SUB}
function X() { super(); } sub(X, XML); X.prototype.onLoad = function (ok) { trace("X " + ok + " " + this.firstChild); };
function X2() { super(); } sub(X2, X); X2.prototype.onLoad = function (ok) { trace("X2"); super.onLoad(ok); }; X2.prototype.parseXML = function (s) { super.parseXML(s); }; new X2().onData("<a/>");
function L() { super(); } sub(L, LoadVars); L.prototype.onLoad = function (ok) { trace("L " + ok + " " + this.q); };
function L2() { super(); } sub(L2, L); L2.prototype.onLoad = function (ok) { trace("L2"); super.onLoad(ok); }; L2.prototype.decode = function (s) { super.decode(s); }; new L2().onData("q=1");
function S() { super(); } sub(S, TextField.StyleSheet); S.prototype.parse = function (s) { return super.parse(s); }; S.prototype.onLoad = function (ok) { trace("S " + ok + " " + this.getStyleNames()); }; new S().onData("a { color: #ff0000; }");
function I() { super("i", function () {}); } sub(I, ContextMenuItem); I.prototype.copy = function () { return super.copy(); }; var m = new ContextMenu(); m.customItems.push(new I()); trace(m.copy().customItems[0].caption);`;

  assert.deepEqual(take(await play(source)), [
    "X2",
    "X true <a />",
    "L2",
    "L true 1",
    "S true a",
    "i",
  ]);
});

test("a subclass of flash.geom's classes passes on what they call", async () => {
  const source = `${SUB}
var g = flash.geom;
function M() { super(); } sub(M, g.Matrix); M.prototype.identity = function () { super.identity(); }; M.prototype.concat = function (m) { super.concat(m); };
var m = new M(); trace(m); m.scale(2, 3); m.rotate(Math.PI); trace([m.a, m.d]); m.createBox(2, 2, 0, 5, 6); trace(m);
function P(x, y) { super(x, y); } sub(P, g.Point); P.prototype.subtract = function (p) { return super.subtract(p); }; trace(g.Point.distance(new P(3, 4), new g.Point(0, 0)));
function R() { super(0, 0, 5, 5); } sub(R, g.Rectangle); R.prototype.clone = function () { return super.clone(); }; R.prototype.isEmpty = function () { return super.isEmpty(); }; R.prototype.intersection = function (r) { return super.intersection(r); };
var r = new R(); trace(new g.Rectangle().union(r)); trace(r.union(new g.Rectangle(1, 1, 9, 9))); trace(r.intersects(new g.Rectangle(1, 1, 2, 2)));`;

  assert.deepEqual(take(await play(source)), [
    "(a=1, b=0, c=0, d=1, tx=0, ty=0)",
    "-2,-3",
    "(a=2, b=0, c=0, d=2, tx=5, ty=6)",
    "5",
    "(x=0, y=0, w=5, h=5)",
    "(x=0, y=0, w=10, h=10)",
    "true",
  ]);
});
