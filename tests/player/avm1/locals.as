// Where DefineLocal, DefineLocal2 and Delete2 find a name (docs/avm1.md,
// "Functions and registers"): a function's var is its activation object's,
// whatever a `with` around it has, and is not deleted; a timeline's is set
// as a variable is; a delete takes the first object that has the name
// itself. The actions are written out: a compiler keeps a var in a register
// from SWF 7.
function see(what, w) { trace(what + ": " + w.v + ", root " + _root.v); }

// In a with that has the name, one that does not, and one in another.
function inWith(what, w) {
  with (w) { __op("DefineLocal", "v", "var"); trace(what + " inside " + eval("v")); }
  trace(what + " after " + eval("v"));
  see(what, w);
}
function inTwo(what, w, u) {
  with (w) { with (u) { __op("DefineLocal", "v", "var"); trace(what + " inside " + eval("v")); } }
  trace(what + " after " + eval("v") + ", under " + w.v);
  see(what, u);
}
function again(w) {
  __op("DefineLocal", "v", "first");
  with (w) { __op("DefineLocal", "v", "second"); }
  trace("again " + eval("v"));
  see("again", w);
}
function assign(w) { with (w) { v = "set"; } trace("assign " + eval("v")); see("assign", w); }
function inClip() {
  with (_root.clip) { __op("DefineLocal", "_x", 77); __op("DefineLocal", "kid", "var"); }
  trace("clip " + eval("_x") + " " + eval("kid") + ", " + _root.clip._x + " " + typeof _root.clip.kid);
}
function named(w) {
  with (w) { function v() {} function other() {} }
  trace("function " + typeof eval("v") + " " + typeof w.v + " " + typeof eval("other") + " " + typeof _root.other);
}
var P = function () {};
P.prototype.v = "inherited";
inWith("has", {v: "own"});
inWith("lacks", {});
inWith("inherits", new P());
inTwo("both", {v: "outer"}, {v: "inner"});
inTwo("outer", {v: "outer"}, {});
again({v: "own"});
assign({v: "own"});
inClip();
named({v: 1});
delete _root.other;

// DefineLocal2, a var without a value: an undefined local, but over one there.
function bare(what, w) {
  with (w) { __op("DefineLocal2", "v"); trace(what + " inside " + eval("v")); }
  v = "set";
  trace(what + " after " + eval("v"));
  see(what, w);
}
function bareAgain(w) {
  __op("DefineLocal", "v", "first");
  with (w) { __op("DefineLocal2", "v"); }
  trace("bare again " + eval("v"));
}
bare("bare has", {v: "own"});
bare("bare lacks", {});
bareAgain({v: "own"});
bareAgain({});

// Delete2: not a var, a named function's nor a closure's outer one; a parameter, what a with has.
v = "root";
function erase() {
  __op("DefineLocal", "v", 123);
  function inner() {}
  trace("erase " + __op("Delete2", "v") + " " + eval("v") + " " + __op("Delete2", "inner") + ", root " + _root.v);
  __op("DefineLocal2", "u");
  trace("erase bare " + __op("Delete2", "u") + ", none " + __op("Delete2", "nothing"));
}
function eraseWith(w) {
  __op("DefineLocal", "v", 1);
  with (w) { trace("erase with " + __op("Delete2", "v") + " " + eval("v") + " " + __op("Delete2", "v") + " " + eval("v")); }
}
function eraseOuter() {
  __op("DefineLocal", "k", 5);
  var g = function () { trace("erase outer " + __op("Delete2", "k") + " " + eval("k")); };
  g();
}
function eraseSet() {
  var g = function () { this.made = 1; };
  __op("DefineLocal", "h", g);
  h();
  trace("erase set " + __op("Delete2", "made"));
}
erase();
eraseWith({v: 2});
eraseOuter();
eraseSet();
function eraseRoot() { trace("erase root " + __op("Delete2", "v") + " " + eval("v")); }
eraseRoot();

// On the timeline: as SetVariable has it, but over a name inherited.
o = {v: 25};
with (o) { __op("DefineLocal", "v", 1); }
see("timeline has", o);
o = {};
with (o) { __op("DefineLocal", "v", 2); }
see("timeline lacks", o);
delete v;
o = new P();
with (o) { __op("DefineLocal", "v", 3); }
see("timeline inherits", o);
with (o) { trace("timeline erase " + __op("Delete2", "v") + " " + v + " " + _root.v); }
P.prototype.addProperty("s", function () { return "got " + this.kept; }, function (to) { this.kept = to; });
with (o) { __op("DefineLocal", "s", "S"); }
trace("timeline setter " + o.s + " " + _root.s);
o = {v: 1};
with (o) { with ({}) { __op("DefineLocal", "v", 4); } }
see("timeline outer", o);
v = "kept";
with ({}) { __op("DefineLocal2", "v"); }
see("timeline bare", {});
with (clip) { __op("DefineLocal", "_x", 11); __op("DefineLocal", "kid", "var"); }
trace("timeline clip " + clip._x + " " + _root._x + " " + typeof clip.kid + " " + kid);
with (clip) { trace("timeline erase kid " + __op("Delete2", "kid") + " " + typeof kid + " " + _root.kid); }
__op("DefineLocal", "t", 5);
trace("timeline var " + t + " " + __op("Delete2", "t") + " " + t);
