// Which event handlers clips are remembered to have (docs/avm1.md,
// "Remembered handlers"), one step a frame, each run by the driver's
// onEnterFrame, the newest clip's and so the frame's first: whether a clip
// is a button, as Selection.setFocus tells it, and which onEnterFrame runs.
// A set of any handler's name anywhere has every clip looked at again.
function K() {}
K.prototype = new MovieClip();
K.prototype.onPress = function () {};
K.prototype.onEnterFrame = function () { said += " " + this._name + ":class"; };
Object.registerClass("classed", K);
function L() {}
L.prototype.onData = function () {};

var root = this;
var said = "";
var z = {};
var c;
var vars = new LoadVars();
var steps = [];

function button(o) {
  Selection.setFocus(o);
  var got = Selection.getFocus();
  Selection.setFocus(null);
  return got == targetPath(o) ? " yes" : " no";
}
function own() { said += " " + this._name + ":own"; }
function step(name, f) { steps.push({name: name, f: f}); }
function rest() { step("", function () { say(button(c)); }); }
function say(text) { said += text; }
// `c` a new clip of the class whose own handlers were deleted while nothing was given.
function forgotten() {
  step("made", function () {
    c.removeMovieClip();
    c = root.attachMovie("classed", "c", 1);
    c.onPress = own;
    c.onEnterFrame = own;
  });
  rest();
  step("own deleted", function () {
    delete c.onPress;
    delete c.onEnterFrame;
    say(button(c));
  });
  rest();
}

forgotten();
step("a plain name set", function () { z.press = 1; z.onMouseWheel = 1; z.OnPress = 1; z.onSetFocus = 1; say(button(c)); });
step("a handler deleted", function () { z.onX = 1; delete z.onX; delete K.prototype.onLoad; say(button(c)); });
step("a class registered", function () { Object.registerClass("nothing", K); K.other = K.prototype; say(button(c)); });
step("a plain clip", function () { root.createEmptyMovieClip("e", 2); root.e.removeMovieClip(); say(button(c)); });
step("a handler set to nothing", function () { z.onLoad = undefined; say(button(c)); });
rest();

var gives = [
  ["in another case", function () { z.onkeydown = 1; }],
  ["again", function () { z.onLoad = 2; }],
  ["in a literal", function () { var o = {onData: 1}; }],
  ["by a getter", function () { z.addProperty("onKeyUp", own, null); }],
  ["by a path", function () { set("root.z.onUnload", 1); }],
  ["by a watched set", function () { z.watch("onMouseUp", function (n, was, is) { return is; }); z.onMouseUp = 1; }],
  ["by data decoded", function () { vars.decode("onData=1"); }],
  ["by new LoadVars", function () { var v = new LoadVars(); }],
  ["by a prototype", function () { z.__proto__ = L.prototype; }],
  ["by new", function () { var l = new L(); }],
  ["by a clip of a class", function () { root.attachMovie("classed", "k", 3); root.k.removeMovieClip(); }]
];
for (var i = 0; i < gives.length; i++) {
  forgotten();
  step(gives[i][0], gives[i][1]);
  rest();
}

step("a prototype's deleted", function () {
  delete K.prototype.onPress;
  delete K.prototype.onEnterFrame;
  say(button(c));
});
step("and looked at again", function () { z.onLoad = 3; say(button(c)); });
rest();
step("a new clip of the class", function () { var k = root.attachMovie("classed", "k", 3); say(button(k)); k.removeMovieClip(); });
step("another prototype", function () { c.__proto__ = {}; say(button(c)); });
rest();
step("its own given and deleted", function () { c.onPress = 1; delete c.onPress; say(button(c)); });
rest();
step("a child so named", function () { c.createEmptyMovieClip("onRelease", 1); say(button(c)); });
rest();
step("unloaded", function () { c.onRelease = 1; say(button(c)); });
step("", function () { say(button(c)); c.unloadMovie(); });
rest();
step("a clip's prototype", function () {
  root.createEmptyMovieClip("p", 4);
  root.p.onRollOver = 1;
  c.__proto__ = root.p;
  say(button(c));
});
rest();

// An event's handlers are settled as it comes, their functions as they run.
step("given in the round", function () {
  c.removeMovieClip();
  c = root.createEmptyMovieClip("c", 1);
  c.onEnterFrame = own;
});
step("deleted, given", function () { delete c.onEnterFrame; });
step("back", function () { c.onEnterFrame = own; });
step("another's place", function () { c.onEnterFrame = function () { said += " c:other"; }; });
step("a prototype's in the place of its own", function () {
  c.__proto__ = {onEnterFrame: function () { said += " c:prototype"; }};
  delete c.onEnterFrame;
});
rest();
step("getter", function () { delete c.onEnterFrame; c.addProperty("onEnterFrame", function () { return own; }, null); });
rest();

var driver = root.createEmptyMovieClip("driver", 100);
var at = 0;
driver.onEnterFrame = function () {
  if (said != "") {
    trace(said);
  }
  var s = steps[at];
  at++;
  if (s == undefined) {
    trace("done " + at);
    delete this.onEnterFrame;
    return;
  }
  said = s.name + ":";
  s.f();
};
