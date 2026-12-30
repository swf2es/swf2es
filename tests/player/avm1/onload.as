// Which clips get an onLoad, and when (docs/avm1.md, "Clip events and buttons"): one
// with clip actions as it enters its first frame, whoever assigned the
// method and whenever; any other only as its registered class's, after all
// its frame queued, and only an onLoad there as its constructor returned.
// The first frame's script; the second's follows at "attach".
function tell(c, what) {
  trace(what + " " + c._name + " given " + c.given);
}
function late() {
  tell(this, "assigned onLoad");
}
function classed(name, loads) {
  var c = function () { tell(this, name + " constructor"); };
  c.prototype = new MovieClip();
  c.prototype.onConstruct = function () { tell(this, name + " onConstruct"); };
  if (loads) {
    c.prototype.onLoad = function () { tell(this, name + " onLoad"); };
  }
  return c;
}
var Kid = classed("Kid", true);
Object.registerClass("kid", Kid);
Object.registerClass("inner", classed("Inner", false));
MovieClip.prototype.onLoad = function () { tell(this, "MovieClip's onLoad"); };
// The main movie's root would get it too; adl's harness loads the case, and calls none.
this.onLoad = null;
