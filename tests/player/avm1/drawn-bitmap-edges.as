// The bitmap Flash keeps of a cached or filtered clip as BitmapData.draw draws it, in SWFs up to
// version 8 a pixel wider and taller (DrawnBitmapEdges.as has AS3's): the pixels a colour matrix
// fills of it, by quality, then what a draw makes of a scrollRect just set.

var B = flash.display.BitmapData;
var FILL = new flash.filters.ColorMatrixFilter([
  1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 200
]);

function square(clip, from, size) {
  clip.beginFill(0x3366cc, 100);
  clip.moveTo(from, 0);
  clip.lineTo(from + size, 0);
  clip.lineTo(from + size, size);
  clip.lineTo(from, size);
  clip.lineTo(from, 0);
  clip.endFill();
}

function drawn() {
  var into = new B(90, 60, true, 0);
  into.draw(w);
  var r = into.getColorBoundsRect(0xff000000, 0, false);
  into.dispose();
  return " " + (r.x - 20) + ".." + (r.x + r.width - 20) + "/" + (r.y - 20) + ".." + (r.y + r.height - 20);
}

function fresh(x) {
  _root.createEmptyMovieClip("w", 1);
  w.createEmptyMovieClip("t", 1);
  w.t._x = 20 + x;
  w.t._y = 20;
  w.t.filters = [FILL];
  return w.t;
}

function child(clip, x) {
  clip.createEmptyMovieClip("c", 1);
  square(clip.c, 0, 9);
  clip.c._x = x;
  return clip.c;
}

var qualities = ["HIGH", "MEDIUM", "LOW"];
var places = [0, 0.15, 0.4, 0.6, 0.8, 0.9];
var sizes = [9, 9.1, 9.35, 9.5, 9.65, 9.9];
var t;
var i;
for (var q = 0; q < qualities.length; q++) {
  _quality = qualities[q];
  for (i = 0; i < places.length; i++) {
    var line = qualities[q] + " at " + places[i];
    t = fresh(places[i]);
    square(t, 0, 9.3);
    line = line + drawn();
    t = fresh(0.35);
    child(t, places[i]);
    line = line + drawn();
    t = fresh(0);
    square(t, 0, sizes[i]);
    trace(line + " of " + sizes[i] + drawn());
  }
}

_quality = "HIGH";
for (i = 0; i < places.length; i++) {
  t = fresh(0);
  t.filters = [];
  child(t, 0.9);
  t.c.filters = [FILL];
  t._x = 20 + places[i];
  line = "in it at " + places[i] + drawn();
  t = fresh(0);
  child(t, places[i]);
  t.c.filters = [new flash.filters.BlurFilter(8, 8)];
  trace(line + drawn());
}

for (i = 0; i < 4; i++) {
  t = fresh(0);
  t.lineStyle(i, 0xff0000);
  square(t, 0, 9.3);
  line = "line " + i + drawn();
  t = fresh(0);
  t.createTextField("u", 1, i / 3, 0, 9, 9);
  line = line + " text" + drawn();
  t = fresh(0);
  square(t, -20, 60);
  t.scrollRect = new flash.geom.Rectangle(0, 0, 5.5 + i / 2, 7);
  trace(line + " scroll" + drawn());
}

t = fresh(0);
t.filters = [];
square(t, 0, 40);
t.scrollRect = new flash.geom.Rectangle(5, 5, 10, 12);
trace("scroll set " + t._width + " " + t._height);
trace("drawn" + drawn() + " " + t._width + " " + t._height);
t.scrollRect = null;
trace("taken off " + t._width + " " + t._height);
trace("drawn" + drawn() + " " + t._width + " " + t._height);
