// Authored AVM1 movies for an AS3 Loader's lifecycle tests
// (tests/unit/player/scripting/avm1-movies.test.ts): what a loaded movie's
// sounds, unload, stage and SharedObjects do with the AS3 player around it.
// Each logs "avm1:" lines; `ef` counts its frames from its first.
import { flashAssembler, script } from "./avm1-script.ts";
import * as w from "./swf-writer.ts";

/** A second of 8-bit mono at 5512.5 Hz, quiet, exported as "tone". */
const TONE = 5512;

function movie(source: string): Uint8Array {
  return w.swf({
    version: 8,
    width: 100,
    height: 80,
    frameCount: 1,
    tags: [
      w.defineSound(1, { rate: 0, samples: TONE }, new Uint8Array(TONE).fill(128)),
      w.exportAssets([[1, "tone"]]),
      w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  });
}

const prelude = `
function log(s) { trace("avm1:" + s); }
var sounds = [];
function startAll() {
  for (var i = 0; i < 32; i++) {
    var s = new Sound(_root);
    s.attachSound("tone");
    s.start(0, 100);
    sounds.push(s);
  }
}
var ef = 0;`;

/**
 * The global Sound's transforms in its first frames, then the 32 channels
 * filled at frames 8, 12 and 16, and every sound stopped by the global
 * Sound's stop at 10 and stopAllSounds at 14.
 */
export function soundMovie(): Uint8Array {
  return movie(`${prelude}
var g = new Sound();
function t(o) {
  var x = o.getTransform();
  return o.getVolume() + " " + o.getPan() + " " + x.ll + " " + x.lr + " " + x.rl + " " + x.rr;
}
onEnterFrame = function () {
  ef++;
  if (ef == 1) { log("g " + t(g)); }
  if (ef == 2) { g.setVolume(33); log("setVolume " + t(g)); }
  if (ef == 3) { g.setPan(-50); log("setPan " + t(g)); }
  if (ef == 4) { g.setTransform({ ll: 60, lr: 20, rl: 10, rr: 70 }); log("setTransform " + t(g)); }
  if (ef == 5) { g.setVolume(250); log("setVolume " + t(g)); }
  if (ef == 6) { log("g " + t(g)); }
  if (ef == 8 || ef == 12 || ef == 16) { startAll(); log("started"); }
  if (ef == 10) { g.stop(); log("stop"); }
  if (ef == 14) { stopAllSounds(); log("stopAllSounds"); }
};
stop();`);
}

/**
 * A movie that logs each frame, holds the LocalConnection "lifecycle",
 * fills the 32 channels in its second frame, and, unless `handlers` is
 * false, has onUnload on its root and on a clip in it; with `interval`, an
 * interval logs while it runs.
 */
export function unloadMovie(interval: boolean, handlers = true): Uint8Array {
  return movie(`${prelude}
this.createEmptyMovieClip("kid", 1);
${
  handlers
    ? `this.onUnload = function () { log("onUnload " + ef); };
kid.onUnload = function () { log("kid onUnload"); };`
    : ""
}
var lc = new LocalConnection();
lc.connect("lifecycle");
${interval ? 'setInterval(function () { log("interval"); }, 10);' : ""}
onEnterFrame = function () {
  ef++;
  log("ef " + ef);
  if (ef == 2) { startAll(); }
};
stop();`);
}

/**
 * A movie whose onUnload sends "pong" to the host's LocalConnection
 * "hostlc", and logs the send's onStatus.
 */
export function sendingMovie(): Uint8Array {
  return movie(`${prelude}
var back = new LocalConnection();
back.onStatus = function (info) { log("status " + info.level); };
this.onUnload = function () { log("onUnload"); back.send("hostlc", "pong", 99); };
onEnterFrame = function () { ef++; log("ef " + ef); };
stop();`);
}

/** Stage and the quality as the movie reads them, its own changes to them, and onResize. */
export function stageMovie(): Uint8Array {
  return movie(`${prelude}
function st() {
  return Stage.width + "x" + Stage.height + " " + Stage.scaleMode + " " + Stage.align + " " +
    Stage.showMenu + " " + _quality + " " + _highquality;
}
var listener = {};
listener.onResize = function () { log("onResize " + st()); };
Stage.addListener(listener);
onEnterFrame = function () {
  ef++;
  if (ef == 1) { log("stage " + st()); }
  if (ef == 2) { _quality = "LOW"; log("_quality LOW " + st()); }
  if (ef == 4) { log("stage " + st()); _highquality = 2; log("_highquality 2 " + st()); }
  if (ef == 6) { log("stage " + st()); _highquality = 0; log("_highquality 0 " + st()); }
  if (ef == 8) { Stage.align = "BR"; Stage.showMenu = false; log("align " + st()); }
  if (ef == 10) { Stage.scaleMode = "noScale"; log("noScale " + st()); }
  if (ef == 12) { log("stage " + st()); }
};
stop();`);
}

/** Full screen left on its third frame, taken on its fifth and left on its seventh. */
export function fullScreenMovie(): Uint8Array {
  return movie(`${prelude}
var listener = {};
listener.onFullScreen = function (full) { log("onFullScreen " + full + " " + Stage.displayState); };
Stage.addListener(listener);
onEnterFrame = function () {
  ef++;
  if (ef == 1) { log("loaded " + Stage.displayState); }
  if (ef == 3 || ef == 7) { Stage.displayState = "normal"; log("set " + Stage.displayState); }
  if (ef == 5) { Stage.displayState = "fullScreen"; log("set " + Stage.displayState); }
};
stop();`);
}

/**
 * SharedObjects: x, its default path's, written and flushed; y the same
 * and z at "/" written and left to be written as the movie goes.
 */
export function sharedMovie(): Uint8Array {
  return movie(`${prelude}
function d(o) { var r = ""; for (var k in o.data) { r += k + "=" + o.data[k] + ";"; } return r; }
log("url " + _url);
var x = SharedObject.getLocal("x");
var y = SharedObject.getLocal("y");
var z = SharedObject.getLocal("z", "/");
log("read x " + d(x) + " y " + d(y) + " z " + d(z));
if (x.data.v == undefined) {
  x.data.v = "avm1";
  log("flush " + x.flush());
  y.data.v = "avm1";
  z.data.v = "avm1";
}
stop();`);
}

/** A movie that traces "t" every 10 ms. */
export function timerMovie(): Uint8Array {
  return movie(`setInterval(function () { trace("t"); }, 10); stop();`);
}

/** A movie that plays stream.flv, logs its events, sets its own volume to half as it starts, and plays silent.flv. */
export function streamMovie(): Uint8Array {
  return movie(`${prelude}
var nc = new NetConnection(); nc.connect(null); var ns = new NetStream(nc);
ns.onStatus = function(info) { log(info.code); if (ef == 0) { ef = 1; new Sound(_root).setVolume(50); } };
ns.onMetaData = function(info) { log("width " + info.width); };
ns.play("stream.flv"); log("asked");
var silent = new NetStream(nc); silent.onCue = function() { log("cue"); }; silent.play("silent.flv"); stop();`);
}

/** A movie that scrolls a clip in its first frame, and logs the clip's width before the next render and after it. */
export function scrollMovie(): Uint8Array {
  return movie(`${prelude}
var c = createEmptyMovieClip("c", 1);
c.beginFill(0xff0000); c.lineTo(50, 0); c.lineTo(50, 40); c.lineTo(0, 40); c.endFill();
c.scrollRect = { x: 20, y: 10, width: 15, height: 12 };
log("scroll set " + c._width);
onEnterFrame = function () {
  ef++;
  if (ef == 2) { log("scroll " + c._width + " " + c.scrollRect); }
};
stop();`);
}
