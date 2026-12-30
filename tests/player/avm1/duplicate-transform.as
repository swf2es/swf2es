// What duplicateMovieClip's copy reads for its scales and rotation
// (docs/avm1.md, "Clip events and buttons"): those of the matrix it takes, whatever
// percentages the source was given, and what setting one of them then makes.
// Matrices in 65536ths, rotations to a thousandth of a degree.
function read(c) {
  return c._xscale + " " + c._yscale + " " + Math.round(c._rotation * 1000) / 1000;
}
function matrix(c) {
  var m = c.transform.matrix;
  return m.a * 65536 + " " + m.b * 65536 + " " + m.c * 65536 + " " + m.d * 65536;
}
var depth = 10;
function copy(name, source, how) {
  depth++;
  var c = "copy" + depth;
  if (how == "action") {
    duplicateMovieClip(source, c, depth);
  } else {
    source.duplicateMovieClip(c, depth);
  }
  trace(name + ": source " + read(source) + " | " + matrix(source));
  trace("  copy " + read(_root[c]) + " | " + matrix(_root[c]));
  return _root[c];
}
function made(xscale, yscale, rotation) {
  depth++;
  var c = attachMovie("box", "box" + depth, depth);
  c._xscale = xscale;
  c._yscale = yscale;
  c._rotation = rotation;
  return c;
}
var c = copy("turned", made(150, 75, 45));
c._rotation = 0;
trace("  rotation 0: " + read(c) + " | " + matrix(c));
c._xscale = 100;
trace("  xscale 100: " + read(c) + " | " + matrix(c));
copy("a copy's copy", copy("by the action", made(150, 75, 45), "action"));
copy("unturned", made(33.3, 66.6, 0));
copy("left to right", made(-100, 100, 0));
c = copy("upside down", made(100, -50, 0));
c._rotation = 90;
trace("  rotation 90: " + read(c) + " | " + matrix(c));
copy("large", made(1000, 1000, -90));
copy("small", made(1, 2, 180));
copy("as attached", made(100, 100, 0));
c = made(100, 100, 0);
c._width = 50;
copy("by its width", c);
c = copy("placed", placed);
c._yscale = 200;
trace("  yscale 200: " + read(c) + " | " + matrix(c));
c = copy("skewed", skewed);
c._xscale = 100;
trace("  xscale 100: " + read(c) + " | " + matrix(c));
c._yscale = c._yscale;
trace("  yscale as it is: " + read(c) + " | " + matrix(c));
