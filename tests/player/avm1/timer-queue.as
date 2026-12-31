// What a timer's code queues and removes (docs/avm1.md, "Time and the script timeout"), at 4 frames a second. A timer
// shorter than a frame comes between two, one as long or longer with a frame, its clips played on
// and its actions still to run. Those due together run one after another, and then what they
// queued. A clip one removes is there until its code returns, then gone, for the next timer too,
// with no unload; one that a frame's actions remove has it, and is gone for the timers after them
// and from the picture. An onEnterFrame a timer sets comes from the frame after.
var r = _root;
var ef = 0;
var calls = new Array();
var ids = new Array();
function fire(i) { clearInterval(_root.ids[i]); _root.calls[i](); }
function timer(ms, body) { var i = _root.calls.length; _root.calls[i] = body; _root.ids[i] = setInterval(fire, ms, i); }
function seen(clip) { return clip == undefined ? "-" : "+"; }
function state() {
  return "fn" + seen(r.fn) + " ev" + seen(r.ev) + " in" + seen(r.holder) + " tl" + seen(r.tl.ev) + " made" + seen(r.made.ran) + " gone to" + seen(r.tl.ran);
}
function victims() {
  r.attachMovie("square", "fn", 50); r.fn.onUnload = function () { trace("onUnload fn"); };
  r.placed.duplicateMovieClip("ev", 51); r.ev._x = 20; r.ev._y = 0;
  r.attachMovie("holder", "holder", 52); r.holder._x = 40;
  r.holder.kid.onUnload = function () { trace("onUnload in holder"); };
  r.tl.gotoAndStop(2);
}
function remove() { r.fn.removeMovieClip(); r.ev.removeMovieClip(); r.holder.removeMovieClip(); r.tl.gotoAndStop(3); }
function clear() { r.made.removeMovieClip(); r.tl.ran = undefined; r.tl.gotoAndStop(1); }
r.onFrame = function () {
  ef++;
  trace("ef " + ef);
  if (ef == 1 || ef == 5 || ef == 9) { victims(); }
  if (ef == 3) {
    timer(50, function () { trace("one"); r.attachMovie("square", "made", 60); remove(); trace("removed " + state()); });
    timer(50, function () { trace("two " + state()); });
    timer(150, function () { trace("later " + state()); });
  }
  if (ef == 4 || ef == 8) { clear(); }
  if (ef == 7) {
    timer(50, function () {
      trace("replacing"); r.attachMovie("square", "fn2", 50); r.attachMovie("square", "ev2", 51); r.attachMovie("square", "in2", 52);
      trace("replaced " + state());
    });
    timer(50, function () { trace("two " + state()); });
    timer(150, function () { trace("later " + state() + " " + seen(r.fn2.ran) + seen(r.ev2.ran) + seen(r.in2.ran)); });
  }
  if (ef == 8) { r.fn2.removeMovieClip(); r.ev2.removeMovieClip(); r.in2.removeMovieClip(); }
  if (ef == 11) {
    remove(); trace("removed " + state());
    timer(50, function () { trace("after the frame " + state()); });
  }
  if (ef == 12) { clear(); victims(); }
  if (ef == 13) {
    timer(400, function () {
      trace("long"); r.attachMovie("square", "made", 60);
      r.made.onEnterFrame = function () { trace("made enters"); };
      r.ticks.onEnterFrame = function () { trace("ticks enters"); };
      remove(); trace("removed " + state());
    });
    timer(400, function () { trace("two " + state()); });
  }
};
