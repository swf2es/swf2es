// Sound.loadSound: MP3s beside the movie as event sounds and as streams, one
// cut short, one with tags, a file that is no MP3 and one that is not there.
// What each tells is traced once they have had the time to come and to play:
// adl loads a file inside loadSound itself, a server's comes later.
var sounds = [];
var frame = 0;

function noted(o, what) {
  o.heard = o.heard == "" ? what : o.heard + ", " + what;
}

function load(url, streaming) {
  var o = new Sound();
  o.heard = "";
  o.label = url + (streaming ? " streaming" : "");
  o.onLoad = function (success) {
    noted(this, "onLoad(" + success + ") " + typeof success + " of " + arguments.length);
  };
  o.onID3 = function (success) {
    noted(this, "onID3(" + success + ")");
  };
  o.onSoundComplete = function () {
    noted(this, "onSoundComplete at " + this.position + " of " + arguments.length);
  };
  o.setVolume(30);
  trace(o.label + ": " + o.getBytesLoaded() + "/" + o.getBytesTotal() + " " + o.position + " " + o.duration);
  trace("returned " + o.loadSound(url, streaming) + ", volume " + o.getVolume());
  sounds.push(o);
  return o;
}

function own(o) {
  var names = [];
  for (var name in o) {
    names.push(name);
  }

  return names.join(" ");
}

function tag(o) {
  if (o.id3 == undefined && typeof o.id3 != "object") {
    return "no id3";
  }

  var fields = [];
  for (var name in o.id3) {
    fields.push(name + "=" + o.id3[name]);
  }

  return "id3 " + o.id3 + " " + (o.id3 == o.id3) + " " + fields.join("|");
}

var none = new Sound();
none.loadSound();
trace("no url: " + none.getBytesLoaded());
var event = load("loaded-sound.mp3", false);
trace("after: " + own(Sound.prototype));
var overlapped = load("loaded-sound.mp3");
load("loaded-sound.mp3", true);
load("loaded-sound-header.mp3", false);
load("loaded-sound-cut.mp3", false);
load("loaded-sound-cut.mp3", true);
load("loaded-sound-tags.mp3", false);
load("loaded-sound-tags.mp3", true);
load("loaded-sound-text.txt", false);
load("loaded-sound-text.txt", true);
var missing = load("loaded-sound-missing.mp3", false);
event.position = 5;
event.duration = 5;

this.onEnterFrame = function () {
  frame++;
  if (frame == 14) {
    for (var i = 0; i < sounds.length; i++) {
      trace(sounds[i].label + ": " + sounds[i].heard + "; at " + sounds[i].position + " of " + sounds[i].duration);
    }

    trace("volume " + event.getVolume() + " " + new Sound().getVolume());
    event.setVolume(40);
    trace("volume " + event.getVolume() + " " + new Sound().getVolume());
    event.start(0.1, 2);
    overlapped.start();
    overlapped.start(0.05);
    missing.start();
    sounds[3].start(100);
    sounds[4].start();
    sounds[4].stop();
  }

  if (frame == 34) {
    trace("-- started");
    for (var i = 0; i < sounds.length; i++) {
      trace(sounds[i].label + ": " + sounds[i].heard + "; " + tag(sounds[i]));
    }

    trace("bytes " + event.getBytesLoaded() + "/" + event.getBytesTotal());
    delete this.onEnterFrame;
  }
};
