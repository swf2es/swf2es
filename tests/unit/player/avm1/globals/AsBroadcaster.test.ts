// AsBroadcaster and the player's classes that are broadcasters by it, in
// node, as Flash Player 32 has them for the same scripts (and the corpus's
// `as_broadcaster` and `text_field_movie_clip_loader_own_listeners`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "../network.ts";

test("initialize gives the addListener and removeListener AsBroadcaster has by then", async () => {
  const played = await play(`
var kept = AsBroadcaster, a = {}, b = {}, c = {}; AsBroadcaster.initialize(a);
AsBroadcaster.addListener = 5; AsBroadcaster.initialize(b); trace(typeof a.addListener + " " + b.addListener);
_global.AsBroadcaster = { removeListener: "mine" }; kept.initialize(c);
trace(c.addListener + " " + c.removeListener + " " + typeof c.broadcastMessage + " " + c._listeners.length);`);
  assert.deepEqual(take(played), ["function 5", "undefined mine function 0"]);
});

test("a broadcast tells primitives as objects of their classes, and nothing of none but null", async () => {
  const played = await play(`
String.prototype.hear = function (x) { trace(typeof this + " " + this + " " + x); };
var o = {}; AsBroadcaster.initialize(o); trace(o.broadcastMessage("hear", 1));
o.addListener(null); o.addListener(undefined); trace(o.broadcastMessage("hear", 1));
o.addListener("text"); o.addListener(5); trace(o.broadcastMessage("hear", 1));
trace(ASnative(101, 12).call(o, "hear", 2));`);
  assert.deepEqual(take(played), [
    "undefined",
    "undefined",
    "object text 1",
    "true",
    "object text 2",
    "true",
  ]);
});

test("removeListener reads the listeners' length anew each time", async () => {
  const played = await play(`
var o = {}, reads = 0; AsBroadcaster.initialize(o);
o._listeners = { 0: "a", 1: "b", splice: function (i, n) { trace("splice " + i + " " + n); } };
o._listeners.addProperty("length", function () { reads++; return 2; }, null);
trace(o.removeListener("b") + " " + reads); reads = 0; trace(o.removeListener("c") + " " + reads);`);
  assert.deepEqual(take(played), ["splice 1 1", "true 2", "false 3"]);
});

test("TextField and MovieClipLoader are broadcasters by their prototypes, each object with listeners of its own", async () => {
  const played = await play(`
trace(TextField.prototype.hasOwnProperty("addListener") + " " + TextField.prototype._listeners.length);
var t = _root.createTextField("t", 1, 0, 0, 10, 10);
trace(t.hasOwnProperty("addListener") + " " + t.hasOwnProperty("broadcastMessage") + " " + t.hasOwnProperty("_listeners"));
trace(t._listeners.length + " " + (t._listeners[0] === t));
var f = new TextField(); trace(f._listeners.length + " " + (f._listeners[0] === f));
var l = new MovieClipLoader(); trace(l.hasOwnProperty("addListener") + " " + l._listeners.length + " " + (l._listeners[0] === l));`);
  assert.deepEqual(take(played), [
    "true 0",
    "false false true",
    "1 true",
    "1 true",
    "false 1 true",
  ]);
});
