// What NetStreams that play files tell, by version: the events of a whole
// file and its script tags, of one that is not there with nobody to hear of
// it on the stream, and what the calls take. Each stream's events are kept
// and traced at the end, as how they fall among another's is by chance.
function told(o) {
  if (typeof o != "object") {
    return String(o);
  }
  var s = "";
  for (var k in o) {
    s += (s == "" ? "" : ",") + k + ":" + told(o[k]);
  }
  return "{" + s + "}";
}
function state(ns) {
  return ns.time + " " + ns.bufferTime + " " + ns.bufferLength + " " + ns.bytesLoaded + " " + ns.bytesTotal + " " + ns.currentFps + " " + ns.decodedFrames + " " + ns.videocodec + " " + ns.audiocodec;
}
var events = {};
function note(who, what) {
  events[who] += what + " ";
}
var nc = new NetConnection();
nc.connect(null);
function open(who) {
  var ns = new NetStream(nc);
  events[who] = "";
  ns.onStatus = function(info) {
    note(who, info.code.substr(10) + (info.level == "status" ? "" : "/" + info.level + "/" + info.details));
  };
  return ns;
}
// The whole of a file, and its tags. When the buffer is told of depends on
// how fast the file came, but for the last.
var whole = open("whole");
var last = "";
whole.onStatus = function(info) {
  last = info.code;
  if (last.indexOf("Buffer") < 0) {
    note("whole", last.substr(10));
  }
};
whole.onMetaData = function(info) {
  note("whole", "onMetaData" + arguments.length + told(info) + (this == whole) + (info instanceof Object));
};
whole.onCuePoint = function(cue) {
  note("whole", "onCuePoint" + told(cue));
};
whole.onFoo = function() {
  note("whole", "onFoo" + arguments.length + ":" + arguments.join(","));
};
whole.onPlayStatus = function() {
  note("whole", "never");
};
trace("idle " + state(whole));
whole.play(null);
whole.play(undefined);
whole.play(5);
whole.play(new String("stream-tags.flv"));
trace("kept " + state(whole));
whole.play("stream-tags.flv");
trace("asked " + state(whole));
// Errors the stream has no handler for.
events.unheard = "";
nc.onStatus = function(info) {
  note("unheard", "connection:" + told(info) + (this == nc));
};
var unheard = new NetStream(nc);
unheard.play("stream-none.flv");
var other = new NetConnection();
other.connect(null);
events.system = "";
System.onStatus = function(info) {
  note("system", told(info));
};
var mute = new NetStream(other);
mute.play("stream-none.flv");
var empty = open("empty");
empty.play("");
// What setBufferTime makes of its argument.
var buffered = new NetStream(nc);
var buffers = [0, -1, 0.05, 0.12345, "2.5", true, "x", undefined, null];
var s = "";
for (var i = 0; i < buffers.length; i++) {
  buffered.setBufferTime(3);
  buffered.setBufferTime(buffers[i]);
  s += buffers[i] + "=" + buffered.bufferTime + " ";
}
buffered.setBufferTime(3);
buffered.setBufferTime();
trace("buffer " + s + "none=" + buffered.bufferTime);
// What pause takes, by whether time goes on; and which seeks fail at once.
var held = new NetStream(nc);
var failed = false;
held.onStatus = function(info) {
  if (info.code == "NetStream.Seek.Failed") {
    failed = true;
  }
};
held.play("stream-long.flv");
var pauses = [[true], [true], [1], [false], [false], [undefined], []];
var paused = "";
var seeks = [-2, "x", undefined, null, "1", true];
var closing = open("closing");
closing.play("stream-long.flv");
var frame = 0;
var before = 0;
onEnterFrame = function() {
  frame++;
  if (frame >= 12 && frame < 12 + 8 * 8) {
    var step = (frame - 12) % 8;
    if (step == 3) {
      before = held.time;
    }
    if (step == 7) {
      paused += (held.time > before ? "plays" : "stands") + " ";
      held.pause.apply(held, pauses[(frame - 19) / 8]);
    }
  }
  if (frame == 80) {
    var fails = "";
    for (var i = 0; i < seeks.length; i++) {
      failed = false;
      held.seek(seeks[i]);
      fails += seeks[i] + "=" + failed + " ";
    }
    trace("seeks failed " + fails);
    trace("paused " + paused);
    closing.close();
    closing.pause();
    closing.seek(1);
    trace("closed " + state(closing));
    trace("ended " + last + " " + (whole.time > 0.3) + " " + (whole.bytesLoaded == whole.bytesTotal) + " " + whole.videocodec + " " + whole.audiocodec);
  }
  if (frame == 88) {
    for (var who in events) {
      trace(who + " " + events[who]);
    }
    held.close();
  }
};
