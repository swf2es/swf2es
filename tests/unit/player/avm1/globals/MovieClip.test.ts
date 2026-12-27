// MovieClip's AS2 face in node: its methods and display properties on
// clips an AVM1 SWF places, compiled by the release codegen.wasm.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { Avm1 } from "../../../../../packages/player/dist/avm1/avm1.js";
import { Player } from "../../../../../packages/player/dist/player.js";
import { flashAssembler, script } from "../../../../avm1-script.ts";
import * as w from "../../../../swf-writer.ts";
import { files, movie, play, take } from "../network.ts";

const codegen = await createCodegen(
  await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  ),
);

const as1 = (source: string, version: number) =>
  w.doAction([...script(source, version)(flashAssembler()).end().bytes()]);

/** A 20 pixel square, shape 1. */
const square = w.shape({
  id: 1,
  bounds: [0, 400, 0, 400],
  fills: [0xff0000],
  paths: [
    {
      fill1: 1,
      commands: [{ move: [0, 0] }, { line: [400, 0] }, { line: [400, 400] }, { line: [0, 400] }],
    },
  ],
});

/**
 * What `source` traces in a SWF of `version` whose root places `a` and `c`,
 * clips of the square, at (10, 5) and (30, 5), and `Beta` of three frames.
 */
async function traces(source: string, version = 7): Promise<string[]> {
  const swf = w.swf({
    version,
    width: 100,
    height: 100,
    frameCount: 1,
    tags: [
      square,
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.sprite(3, 3, [w.showFrame(), w.showFrame(), w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 2, name: "a", matrix: { tx: 200, ty: 100 } }),
      w.place({ depth: 2, character: 2, name: "c", matrix: { tx: 600, ty: 100 } }),
      w.place({ depth: 3, character: 3, name: "Beta" }),
      as1(source, version),
      w.showFrame(),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const errors: unknown[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
  });
  await new Player(swf, null, avm1).start();
  assert.deepEqual(errors, []);
  return lines;
}

test("depths are the timeline's less 16384, and swapDepths swaps with a sibling or moves to a depth", async () => {
  assert.deepEqual(
    await traces(
      `trace(a.getDepth() + " " + c.getDepth()); a.swapDepths(c); trace(a.getDepth() + " " + c.getDepth());
a.swapDepths(-16000); trace(a.getDepth()); trace(typeof getInstanceAtDepth); trace(this.getInstanceAtDepth(-16000)._name);
trace(this.getNextHighestDepth());`,
    ),
    ["-16383 -16382", "-16382 -16383", "-16000", "function", "a", "0"],
  );
});

test("removeMovieClip stops at depth 1048576 up to SWF 8, swapDepths and getInstanceAtDepth at 2130690044, and getDepth reads back any", async () => {
  // Flash 32's, of SWF 7 and 8: a depth past 2^31 less the bias wraps, and reads back whole.
  const source = `var n = 0;
function clip(d) { n++; return this.createEmptyMovieClip("p" + n, n).createEmptyMovieClip("k", d); }
function t(d) {
  var c = clip(d); var p = c._parent;
  var r = d + " " + c.getDepth() + " " + (p.getInstanceAtDepth(d) == c) + " " + p.getNextHighestDepth();
  c.swapDepths(3); r += " " + c.getDepth();
  c = clip(d); p = c._parent; c.removeMovieClip(); r += " " + typeof p.k;
  p = clip(5)._parent; p.createTextField("f", d, 0, 0, 5, 5); r += " " + p.f.getDepth();
  p.f.removeTextField(); trace(r + " " + typeof p.f);
}
var ds = [0, -16384, -16385, 1048575, 1048576, 2130690044, 2130690045, 2147467263, 2147467264, 2147483647, -2147483648];
for (var i = 0; i < ds.length; i++) { t(ds[i]); }
clip(2130690044); var all = this["p" + n]; all.createEmptyMovieClip("l", 2147467264); trace(all.getNextHighestDepth());
all.createEmptyMovieClip("m", 2147483647); trace(all.getNextHighestDepth());`;
  const expected = [
    "0 0 true 1 3 undefined 0 undefined",
    "-16384 -16384 true 0 3 movieclip -16384 object",
    "-16385 -16385 true 0 -16385 movieclip -16385 object",
    "1048575 1048575 true 1048576 3 undefined 1048575 undefined",
    "1048576 1048576 true 1048577 3 movieclip 1048576 object",
    "2130690044 2130690044 true 2130690045 3 movieclip 2130690044 object",
    "2130690045 2130690045 false 0 2130690045 movieclip 2130690045 object",
    "2147467263 2147467263 false 0 2147467263 movieclip 2147467263 object",
    "2147467264 2147467264 true 2147467265 2147467264 movieclip 2147467264 object",
    "2147483647 2147483647 true 0 2147483647 movieclip 2147483647 object",
    "-2147483648 -2147483648 true 0 -2147483648 movieclip -2147483648 object",
    "2147467265",
    "0",
  ];

  assert.deepEqual(await traces(source, 7), expected);
  assert.deepEqual(await traces(source, 8), expected);
});

test("removeMovieClip, RemoveSprite and removeTextField reach the depths of their code's version", async () => {
  // Flash 32's, a SWF 9 or later loaded into an 8 and the other way round too.
  const source = `var ds = [1048575, 1048576, 2130690031, 2130690032]; var r = "";
for (var i = 0; i < ds.length; i++) {
  createEmptyMovieClip("m" + i, 100 + i); createEmptyMovieClip("s" + i, 200 + i); createEmptyMovieClip("t" + i, 300 + i);
  var m = this["m" + i], s = this["s" + i], t = this["t" + i];
  m.createEmptyMovieClip("k", ds[i]); m.k.removeMovieClip();
  s.createEmptyMovieClip("k", ds[i]); var k = s.k; removeMovieClip(k);
  t.createTextField("k", ds[i], 0, 0, 5, 5); t.k.removeTextField();
  r += (m.k == undefined) + "," + (s.k == undefined) + "," + (t.k == undefined) + " ";
}
trace(r);`;
  const low = "true,true,true false,false,false false,false,false false,false,false ";
  const high = "true,true,true true,true,true true,true,true false,false,false ";
  for (const [version, reach] of [
    [6, low],
    [8, low],
    [9, high],
    [15, high],
  ] as const) {
    assert.deepEqual(await traces(source, version), [reach], `SWF ${version}`);
  }

  for (const [version, reach, other] of [
    [8, low, high],
    [10, high, low],
  ] as const) {
    const played = await play(
      `${source} createEmptyMovieClip("holder", 2).loadMovie("child.swf");`,
      { fetch: files({ "child.swf": movie(source, version === 8 ? 10 : 8) }) },
      version,
    );
    await played.deliver();
    played.player.tick();
    played.player.tick();
    assert.deepEqual(take(played), [reach, other]);
  }
});

test("getBounds and getRect give an object of no prototype, which is == to null", async () => {
  const source = (call: string) => `var b = ${call}; var ks = []; for (var k in b) { ks.push(k); }
trace(typeof b + " " + (b == null) + " " + (b === null) + " " + typeof b.__proto__ + " " + typeof b.hasOwnProperty + " " + ks);
b.valueOf = function () { return 7; }; trace(b == null);`;
  const expected = ["object true false undefined undefined yMax,yMin,xMax,xMin", "false"];

  assert.deepEqual(await traces(source("a.getBounds(a)"), 6), expected);
  assert.deepEqual(await traces(source("a.getBounds(this)"), 8), expected);
  assert.deepEqual(await traces(source("a.getRect(a)"), 8), expected);
});

test("clips are equal by their paths, and any two that are gone are", async () => {
  // Flash 32's, of SWF 6, 7, 8 and 10.
  const source = `function t(l, a, b) { trace(l + " " + (a == b) + " " + (a === b)); }
var r = _root; function mk(p, n, d) { return p.createEmptyMovieClip(n, d); }
var a1 = mk(r, "s", 101), b1 = mk(r, "s", 102); t("same name", a1, b1);
b1._name = "u"; t("renamed", a1, b1); b1._name = "S"; t("other case", a1, b1);
var p1 = mk(r, "p", 103), p2 = mk(r, "p", 104); var c1 = mk(p1, "k", 1), c2 = mk(p2, "k", 1);
t("parents of one name", c1, c2); p2._name = "q"; t("a parent renamed", c1, c2);
var x = mk(r, "x", 107); x.removeMovieClip(); var y = mk(r, "y", 108); y.removeMovieClip();
t("both gone", x, y); t("gone and undefined", x, undefined); t("gone and there", x, a1);
var z1 = mk(r, "z", 109); z1.removeMovieClip(); var z2 = mk(r, "z", 110); t("replaced", z1, z2);
z2._name = "zz"; t("replacement renamed", z1, z2);
t("child and parent", a1, r); t("root and level", _root, _level0); t("clip and its path", a1, "_level0.s");`;
  const expected = [
    "same name true true",
    "renamed false false",
    "other case false false",
    "parents of one name true true",
    "a parent renamed false false",
    "both gone true true",
    "gone and undefined false false",
    "gone and there false false",
    "replaced true true",
    "replacement renamed false false",
    "child and parent false false",
    "root and level true true",
    "clip and its path false false",
  ];
  for (const version of [6, 8, 10]) {
    assert.deepEqual(await traces(source, version), expected, `SWF ${version}`);
  }
});

test("points and bounds go between a clip's space and the root's in twips", async () => {
  assert.deepEqual(
    await traces(
      `var p = {x: 1.234, y: 2}; a.localToGlobal(p); trace(p.x + " " + p.y); a.globalToLocal(p); trace(p.x + " " + p.y);
var b = a.getBounds(); trace(b.xMin + " " + b.xMax + " " + b.yMin + " " + b.yMax);
b = a.getBounds(this); trace(b.xMin + " " + b.xMax + " " + b.yMin + " " + b.yMax);
b = Beta.getBounds(); trace(b.xMin);
trace(a.hitTest(15, 10) + " " + a.hitTest(5, 10) + " " + a.hitTest(c) + " " + a.hitTest(15, 10, true));`,
    ),
    ["11.2 7", "1.2 2", "0 20 0 20", "10 30 5 25", "6710886.35", "true false true true"],
  );
});

test("nothing's bounds in another clip's space switch to 6710886.4 for good under a root of SWF 8", async () => {
  const empty = `var e = createEmptyMovieClip("e", 9); trace(e.getBounds(e).xMin + " " + e.getBounds(this).xMin);`;
  assert.deepEqual(await traces(empty, 7), ["6710886.35 6710886.35"]);
  assert.deepEqual(await traces(empty, 8), ["6710886.35 6710886.4"]);
});

test("SWF 8 code under a root of SWF 7 switches the invalid bounds for the root's code too", async () => {
  const played = await play(
    `var e = createEmptyMovieClip("e", 1); trace("7 " + e.getBounds(this).xMin);
createEmptyMovieClip("holder", 2).loadMovie("child.swf");
var frames = 0;
this.onEnterFrame = function () { frames++; if (frames == 2) { trace("7 " + e.getBounds(_root).xMin); } };`,
    { fetch: files({ "child.swf": movie(`trace("8 " + _level0.e.getBounds(_level0).xMin);`, 8) }) },
    7,
  );

  assert.deepEqual(take(played), ["7 6710886.35"]);
  await played.deliver();
  played.player.tick();
  played.player.tick();
  assert.deepEqual(take(played), ["8 6710886.4", "7 6710886.4"]);
});

test("drawing bounds follow the target clip's SWF version across loaded movies", async () => {
  // AIR: a SWF 7 caller drawing into a SWF 8 clip still gets the new bounds, and vice versa.
  const draw = `function draw(d, label) {
  d.clear(); d.lineStyle(2); d.moveTo(10, 10); d.curveTo(100, 100, 30, 10);
  var b = d.getBounds(d); trace(label + " " + b.xMin + " " + b.xMax);
}`;
  for (const version of [7, 8]) {
    const played = await play(
      `${draw}
var d = createEmptyMovieClip("d", 1); draw(d, "root own");
createEmptyMovieClip("holder", 2).loadMovie("child.swf");
onEnterFrame = function() {
  if (holder.ready) {
    delete onEnterFrame;
    draw(holder.d, "root other"); holder.draw(holder.d, "child own");
    holder.draw(d, "child other"); draw(holder.d, "root other again");
  }
};`,
      {
        fetch: files({
          "child.swf": movie(
            `${draw} var d = createEmptyMovieClip("d", 1); ready = true; stop();`,
            version === 7 ? 8 : 7,
          ),
        }),
      },
      version,
    );
    const own = version === 7 ? "8 102" : "9 61.6";
    const other = version === 7 ? "9 61.6" : "8 102";
    assert.deepEqual(take(played), [`root own ${own}`]);
    await played.deliver();
    played.player.tick();
    assert.deepEqual(take(played), [
      `root other ${other}`,
      `child own ${other}`,
      `child other ${own}`,
      `root other again ${other}`,
    ]);
  }
});

test("empty drawing calls allocate no geometry, and earlier bounds snapshots stay stable", async () => {
  const empty = await play("clear(); endFill(); lineStyle(); moveTo(1); lineTo(); curveTo(1, 2);");
  assert.equal(empty.player.root.drawing, null);
  assert.deepEqual(take(empty), []);

  const played = await play(`lineStyle(2); moveTo(10, 10); lineTo(20, 20);
onEnterFrame = function() { lineTo(40, 50); delete onEnterFrame; };`);
  const drawing = played.player.root.drawing;
  assert.ok(drawing);
  const before = drawing.bounds(true);
  assert.deepEqual(before, { xMin: 9, yMin: 9, xMax: 21, yMax: 21 });
  played.player.tick();
  assert.deepEqual(drawing.bounds(true), { xMin: 9, yMin: 9, xMax: 41, yMax: 51 });
  assert.deepEqual(before, { xMin: 9, yMin: 9, xMax: 21, yMax: 21 });
  assert.deepEqual(take(played), []);
});

test("blendMode takes a name or a byte's number, null as normal, and ignores anything else", async () => {
  // The corpus's movieclip_blend_mode_property.
  assert.deepEqual(
    await traces(
      `var line = [];
var modes = ["layer", null, 259, 3.5, true, -1, "lAyEr", {}];
for (var i = 0; i < modes.length; i++) { a.blendMode = "invert"; a.blendMode = modes[i]; line.push(a.blendMode); }
trace(line.join(" "));`,
      8,
    ),
    ["layer normal multiply multiply invert invert invert invert"],
  );
});

test("cacheAsBitmap reads what is set, or true for a filtered clip, from SWF 8", async () => {
  assert.deepEqual(
    await traces(
      `var line = [a.cacheAsBitmap];
a.cacheAsBitmap = 1; line.push(a.cacheAsBitmap);
a.cacheAsBitmap = ""; line.push(a.cacheAsBitmap);
a.filters = [new flash.filters.BlurFilter()]; line.push(a.cacheAsBitmap);
trace(line.join(" "));`,
      8,
    ),
    ["false true false true"],
  );
  assert.deepEqual(await traces("trace(a.cacheAsBitmap);", 7), ["undefined"]);
});

test("scrollRect reads the rectangle set, cut to whole pixels, from SWF 8", async () => {
  // Every line as Flash Player 32's projector traces it.
  assert.deepEqual(
    await traces(
      `var R = flash.geom.Rectangle;
trace(a.scrollRect + " " + a.hasOwnProperty("scrollRect") + " " + MovieClip.prototype.hasOwnProperty("scrollRect"));
trace(Button.prototype.hasOwnProperty("scrollRect") + " " + TextField.prototype.hasOwnProperty("scrollRect"));
a.scrollRect = 5; trace(a.scrollRect);
var given = new R(1, 2, 30, 40);
a.scrollRect = given; given.x = 9; a.scrollRect.y = 9;
trace(a.scrollRect + " " + (a.scrollRect instanceof R) + " " + (a.scrollRect == a.scrollRect));
a.scrollRect = {x: 2.9, y: -1.9, width: "7.6", height: true}; trace(a.scrollRect);
a.scrollRect = {x: 107374183, y: 2147483648, width: Infinity, height: "x"}; trace(a.scrollRect);
a.scrollRect = new R(11, 12, 13, 14);
a.scrollRect = undefined; trace(a.scrollRect);
a.scrollRect = {x: 1, y: 2, width: 3}; trace(a.scrollRect);
a.scrollRect = null; trace(a.scrollRect);
var half = {x: 1, y: 2, width: 3}; half.__proto__ = {height: 4};
a.scrollRect = half; trace(a.scrollRect);
var asked = 0;
var o = {y: 2, width: 3, height: 4};
o.addProperty("x", function () { asked++; return 1; }, null);
a.scrollRect = o; trace(a.scrollRect + " " + asked);
flash.geom.Rectangle = undefined; trace(a.scrollRect);`,
      8,
    ),
    [
      "undefined false true",
      "false false",
      "(x=0, y=0, w=0, h=0)",
      "(x=1, y=2, w=30, h=40) true false",
      "(x=2, y=-1, w=7, h=1)",
      "(x=-107374181, y=0, w=0, h=0)",
      "undefined",
      "(x=11, y=12, w=13, h=14)",
      "undefined",
      "(x=11, y=12, w=13, h=14)",
      "(x=0, y=2, w=3, h=4) 0",
      "undefined",
    ],
  );
  assert.deepEqual(await traces("trace(a.scrollRect); a.scrollRect = 1; trace(a.scrollRect);", 7), [
    "undefined",
    "1",
  ]);
});

test("a scrollRect set or cleared takes effect once the frame has run", async () => {
  // As Flash Player 32's projector has them, up to the batch.
  const played = await play(
    `var c = createEmptyMovieClip("c", 1);
c.beginFill(0xff0000); c.lineTo(50, 0); c.lineTo(50, 40); c.lineTo(0, 40); c.endFill();
c._x = 100;
var show = function (n) {
  var p = {x: 0, y: 0};
  c.localToGlobal(p);
  trace(n + " " + c._width + "x" + c._height + " at " + c._x + " from " + p.x + "," + p.y
    + " hit " + c.hitTest(110, 5, true) + " " + c.hitTest(130, 5, true) + " " + c.hitTest(130, 5, false));
};
c.scrollRect = {x: 20, y: 10, width: 15, height: 12};
show("set");
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  show(frames);
  if (frames == 2) { c.scrollRect = null; show("cleared"); }
  if (frames == 5) { c.scrollRect = {x: 0, y: 0, width: 5, height: 5}; }
};`,
  );
  const whole = "50x40 at 100 from 100,0 hit true true true";
  const scrolled = "15x12 at 100 from 80,-10 hit true false false";

  played.player.tick();
  played.player.tick();
  assert.deepEqual(take(played), [
    `set ${whole}`,
    `1 ${scrolled}`,
    `2 ${scrolled}`,
    `cleared ${scrolled}`,
  ]);

  // Two frames played for one of the display's, once its interval is known, render once after both.
  played.player.frameRate = 125;
  const counts = [16, 16, 16].map((dt) => played.player.advance(dt));
  assert.deepEqual(counts, [1, 1, 2]);
  played.player.tick();
  assert.deepEqual(
    take(played).map((line) => line.split(" at ")[0]),
    ["3 50x40", "4 50x40", "5 50x40", "6 50x40", "7 5x5"],
  );
});

test("a clip loaded into or unloaded keeps its place and alpha, and loses its scrollRect and effects", async () => {
  // As Flash Player 32's projector traces them: gone by onLoadStart, a rectangle set before with them.
  const played = await play(
    `var effects = function (c) {
  c.scrollRect = {x: 1, y: 2, width: 3, height: 4}; c.blendMode = "multiply"; c.cacheAsBitmap = true;
  c.filters = [new flash.filters.BlurFilter()]; c._alpha = 50; c._x = 7;
};
var show = function (n, c) {
  trace([n, c.scrollRect, c.blendMode, c.cacheAsBitmap, c.filters.length, c._alpha, c._x].join(" "));
};
var a = createEmptyMovieClip("a", 1);
var b = createEmptyMovieClip("b", 2);
effects(a); effects(b);
show("before", a);
var loader = new MovieClipLoader();
var on = {};
on.onLoadStart = function (c) { show("start", c); };
on.onLoadInit = function (c) { show("init", c); c.scrollRect = 5; show("last", c); };
loader.addListener(on);
loader.loadClip("one.swf", a);
b.unloadMovie();
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  if (frames == 2) { show("unloaded", b); }
};`,
    { fetch: files({ "one.swf": movie("trace(this.scrollRect);") }) },
  );

  for (let i = 0; i < 3; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played).sort(), [
    "before (x=1, y=2, w=3, h=4) multiply true 1 50 7",
    "init undefined normal false 0 50 7",
    "last (x=0, y=0, w=0, h=0) normal false 0 50 7",
    "start undefined normal false 0 50 7",
    "undefined",
    "unloaded undefined normal false 0 50 7",
  ]);
});

test("what a load's listener gives a clip outlives the load, unlike what it was given before", async () => {
  // As Flash Player 32's projector traces them, from each of the three events: a clip hidden
  // shows again, and one placed in a SWF 9 keeps its filters and cacheAsBitmap.
  for (const version of [8, 9]) {
    const played = await play(
      `_global.effects = function (c) {
  c.scrollRect = {x: 1, y: 2, width: 3, height: 4}; c.blendMode = "multiply"; c.cacheAsBitmap = true;
  c.filters = [new flash.filters.BlurFilter()]; c._visible = false; c._focusrect = false;
};
_global.show = function (n, c) {
  trace([c._name, n, c.scrollRect, c.blendMode, c.cacheAsBitmap, c.filters.length, c._visible,
    c._focusrect].join(" "));
};
var load = function (name, depth, event) {
  var c = createEmptyMovieClip(name, depth);
  var loader = new MovieClipLoader();
  _root["loader" + depth] = loader;
  var on = {};
  on[event] = function (c) { effects(c); };
  on.onLoadInit = function (c) { show("init", c); };
  loader.addListener(on);
  loader.loadClip("one.swf", c);
  return c;
};
load("start", 1, "onLoadStart"); load("progress", 2, "onLoadProgress"); load("complete", 3, "onLoadComplete");
effects(load("call", 4, "none"));
effects(createEmptyMovieClip("unload", 5)); unload.unloadMovie(); show("asked", unload);
_root.onEnterFrame = function () { show("empty", unload); delete _root.onEnterFrame; };`,
      { fetch: files({ "one.swf": movie(`show("frame", this);`) }) },
      version,
    );
    for (let i = 0; i < 3; i++) {
      await played.deliver();
      played.player.tick();
    }

    const kept = "(x=1, y=2, w=3, h=4) multiply true 1 false false";
    const gone = `undefined normal ${version < 9 ? "false 0" : "true 1"} true null`;
    assert.deepEqual(take(played).sort(), [
      `call frame ${gone}`,
      `call init ${gone}`,
      `complete frame ${kept}`,
      `complete init ${kept}`,
      `progress frame ${kept}`,
      `progress init ${kept}`,
      `start frame ${kept}`,
      `start init ${kept}`,
      `unload asked ${kept}`,
      `unload empty ${gone}`,
    ]);
  }
});

test("a level loses its filters and cacheAsBitmap as another movie loads, whatever its version", async () => {
  // As Flash Player 32's projector traces them.
  for (const version of [8, 9]) {
    const played = await play(
      `_global.show = function (n) {
  trace([n, _level1.filters.length, _level1.cacheAsBitmap].join(" "));
};
loadMovieNum("a.swf", 1);`,
      {
        fetch: files({
          "a.swf": movie(
            `this.filters = [new flash.filters.BlurFilter()]; show("a"); loadMovieNum("b.swf", 1);`,
            version,
          ),
          "b.swf": movie(`show("b");`, version),
        }),
      },
      version,
    );
    for (let i = 0; i < 4; i++) {
      await played.deliver();
      played.player.tick();
    }

    assert.deepEqual(take(played), ["a 1 true", "b 0 false"]);
  }
});

test("a clip emptied for a load or an unload is neither masked nor a mask any more", async () => {
  // As Flash Player 32's projector draws them, in SWF 8 and 10: only a mask set from
  // onLoadStart on outlives the load.
  const names = ["before", "asked", "waiting", "started"];
  const played = await play(
    `_global.masks = function (name) { _root[name].setMask(_root[name + "Mask"]); };
var on = {onLoadStart: function (c) { if (c._name.indexOf("started") == 0) { masks("started"); } }};
var loaders = [];
var load = function (name) {
  var loader = new MovieClipLoader();
  loaders.push(loader);
  loader.addListener(on);
  loader.loadClip("one.swf", _root[name]);
};
var both = function (name, depth) {
  createEmptyMovieClip(name, depth); createEmptyMovieClip(name + "Mask", depth + 1);
};
both("before", 1); both("asked", 3); both("waiting", 5); both("started", 7); both("unloaded", 9);
masks("before"); masks("unloaded");
load("before"); load("askedMask"); load("waiting"); load("startedMask");
masks("asked"); unloadedMask.unloadMovie(); under.unloadMovie(); layer.unloadMovie();
_root.onEnterFrame = function () { masks("waiting"); delete _root.onEnterFrame; };`,
    { fetch: files({ "one.swf": movie("") }) },
    8,
    [
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 1, name: "layer", clipDepth: 2 }),
      w.place({ depth: 2, character: 1, name: "under" }),
      w.place({ depth: 3, character: 1, name: "other", clipDepth: 4 }),
    ],
  );
  const { root } = played.player;
  const named = (name: string) => {
    const found = root.children.find((c) => c.name === name);
    assert.ok(found, name);
    return found;
  };
  const masked = () => [...names, "unloaded"].filter((name) => named(name).mask !== null);

  // The frame that asked has ended: what it had masked shows whole while the loads wait.
  assert.deepEqual(masked(), []);
  assert.equal(named("beforeMask").maskOf, null);
  assert.equal(named("layer").clipDepth, 0);
  assert.equal(named("other").clipDepth, 4);

  played.player.tick();
  assert.deepEqual(masked(), ["waiting"]);

  for (let i = 0; i < 2; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(masked(), ["started"]);
  assert.deepEqual(take(played), []);
});

test("the timeline's methods move a clip, play and stop it", async () => {
  assert.deepEqual(
    await traces(
      `Beta.gotoAndStop(3); trace(Beta._currentframe); Beta.prevFrame(); trace(Beta._currentframe);
Beta.nextFrame(); Beta.nextFrame(); trace(Beta._currentframe); Beta.gotoAndPlay(1); trace(Beta._currentframe);
Beta.stop(); Beta.play(); trace(Beta._totalframes + " " + Beta._framesloaded);`,
    ),
    ["3", "2", "3", "1", "3 3"],
  );
});

test("the display properties read and set by name in any case, and as SetProperty converts", async () => {
  assert.deepEqual(
    await traces(
      `a._X = 5.555; trace(a._x); a._xscale = 33.3333; trace(a._XSCALE + " " + a._width); a._xscale = 100;
a._width = 40; trace(a._xscale); a._height = -1; trace(a._height); a._alpha = 50.1; trace(a._alpha);
a._visible = "0"; trace(a._visible); a._visible = "x"; trace(a._visible); a._name = "renamed"; trace(typeof a + " " + renamed._name);
trace(renamed._target + " " + renamed._droptarget.length + " " + renamed._quality + " " + renamed._highquality);
trace(renamed.hasOwnProperty("_x"));`,
    ),
    [
      "5.55",
      "33.3333 6.65",
      "200",
      "20",
      "50",
      "false",
      "false",
      "undefined renamed",
      "/renamed 0 HIGH 1",
      "false",
    ],
  );
});

test("scale properties preserve assigned percentages exactly", async () => {
  for (const version of [5, 6, 7, 8, 10]) {
    assert.deepEqual(
      await traces(
        `var values = [7, 29, 57, 58, -29, 0.1, 1 / 3, 33.3333, 1000000, Infinity];
for (var i = 0; i < values.length; i++) {
  a._xscale = values[i]; a._yscale = values[i];
  trace(a._xscale == values[i] && a._yscale == values[i]);
}
setProperty(a, 2, 29); setProperty(a, 3, 57);
trace(getProperty(a, 2) == 29 && getProperty(a, 3) == 57);`,
        version,
      ),
      new Array(11).fill("true"),
      `SWF ${version}`,
    );
  }
});

test("incrementing scale percentages reaches exact integer endpoints", async () => {
  assert.deepEqual(
    await traces(
      `a._xscale = 0; a._yscale = 0;
for (var i = 0; i < 100; i++) { a._xscale++; a._yscale++; }
trace(a._xscale == 100 && a._yscale == 100);
trace(a._xscale - 100); trace(a._yscale - 100);`,
    ),
    ["true", "0", "0"],
  );
});

test("a scale set to what it reads leaves the matrix as it was, by name or by SetProperty", async () => {
  // Clips placed turned and scaled, and a copy of each: a hundredth of what _xscale reads is
  // not the scale it was read from for some of them. Flash Player 32 moves none.
  const clips = 60;
  const placed = Array.from({ length: clips }, (_, i) => {
    const angle = i * 2.39996;
    const a = (0.3 + i / 40) * Math.cos(angle);
    const b = (0.3 + i / 40) * Math.sin(angle);
    return w.place({ depth: i + 1, character: 2, name: `p${i}`, matrix: { a, b, c: -b, d: a } });
  });
  const played = await play(
    `function terms(clip) { var m = clip.transform.matrix; return [m.a, m.b, m.c, m.d].join(" "); }
function moved(clip) {
  var before = terms(clip);
  clip._xscale = clip._xscale; clip._yscale = clip._yscale;
  setProperty(clip, 2, getProperty(clip, 2)); setProperty(clip, 3, getProperty(clip, 3));
  return terms(clip) == before ? 0 : 1;
}
var placed = 0; var copied = 0;
for (var i = 0; i < ${clips}; i++) {
  this["p" + i].duplicateMovieClip("copy", 1000);
  copied += moved(copy);
  placed += moved(this["p" + i]);
}
trace(placed + " " + copied);`,
    {},
    8,
    [w.sprite(2, 1, [w.showFrame(), w.end()]), ...placed],
  );
  assert.deepEqual(take(played), ["0 0"]);
});

test("an infinite scale or size draws at -32768 until a finite one, and a size of -Infinity is ignored", async () => {
  // As Flash Player 32 traces them, at SWF 8.
  const terms = async (set: string) =>
    await traces(
      `function show() { var m = a.transform.matrix; trace(a._xscale + " " + a._yscale + " " + a._width + " " + a._height + " | " + [m.a * 65536, m.b * 65536, m.c * 65536, m.d * 65536].join(" ")); }
${set}`,
      8,
    );
  const whole = "100 100 20 20 | 65536 0 0 65536";
  for (const infinite of ["Infinity", "-Infinity"]) {
    assert.deepEqual(
      await terms(`a._xscale = ${infinite}; show(); a._xscale = 100; show();
a._yscale = ${infinite}; show(); a._yscale = 100; show();
a._rotation = 30; a._xscale = ${infinite}; show(); a._xscale = 100; show();`),
      [
        `${infinite} 100 655360 20 | -2147483648 0 0 65536`,
        whole,
        `100 ${infinite} 20 655360 | 65536 0 0 -2147483648`,
        whole,
        `${infinite} 100 567570 327697.3 | -1859780608 -1073741824 -32768 56756`,
        "100 100 27.3 27.3 | 56756 32768 -32768 56756",
      ],
    );
  }

  assert.deepEqual(
    await terms(`a._width = Infinity; show(); a._width = 20; show();
a._height = Infinity; show(); a._height = 20; show();
a._width = -Infinity; show(); a._height = -Infinity; show();`),
    [
      "Infinity 100 655360 20 | -2147483648 0 0 65536",
      whole,
      "100 Infinity 20 655360 | 65536 0 0 -2147483648",
      whole,
      whole,
      whole,
    ],
  );
});

test("a turned clip's width set to what it is moves it by Flash's sines, not by the true ones", async () => {
  // As Flash Player 32 has it: once, then 20 times more.
  assert.deepEqual(
    await traces(
      `function show() { trace(a._width + " " + a._height + " " + a._xscale + " " + a._yscale); }
a._xscale = 12500; a._yscale = 12500; a._rotation = 33.1; show();
a._width = a._width; show();
for (var i = 0; i < 20; i++) { a._width = a._width; }
show();`,
    ),
    [
      "3454.1 3454.1 12500 12500",
      "3451.95 3451.95 12492.2242314647 12492.2242314647",
      "3409 3409 12336.8896925859 12336.8896925859",
    ],
  );
});

test("_width and _height scale a turned clip by its turned, unscaled bounds, and a scale past 32768 draws at that (adl)", async () => {
  assert.deepEqual(
    await traces(
      `function show() { trace(a._width + "," + a._height + " " + a._xscale + "," + a._yscale); }
a._rotation = 30; a._width = 37.3; show(); a._height = 11.15; show();
a._rotation = 0; a._xscale = -50; a._yscale = 100; a._height = 30; show();
a._xscale = Infinity; show(); a._xscale = 1e6; show(); a._xscale = -1e10; show();
a._xscale = 100; a._yscale = 100; a._rotation = 30; a._xscale = 200; a._yscale = 50; a._width = 30; show();`,
    ),
    [
      "33.65,31 136.630036630037,100",
      "25.45,19.4 123.260073260073,40.8424908424908",
      "10,30 50,150",
      "655360,30 Infinity,150",
      "200000,30 1000000,150",
      "655360,30 -10000000000,150",
      "29.55,29.15 109.89010989011,104.945054945055",
    ],
  );
});

// References: a reference finds its clip while the clip is on a level, and
// after it is removed the clip at its path, as Flash's do from SWF 6. The
// movie keeps whether a clip is removed until a parent changes, so each
// test asks, changes the list, and asks again, in a frame and across
// frames, a level and a clip loaded into again and unloaded among them.

test("a reference to a removed clip finds nothing, then the clip made at its path, in the same frame", async () => {
  const played = await play(`var a = createEmptyMovieClip("a", 1);
a.v = 1;
trace(a.v + " " + a);
a.removeMovieClip();
trace(typeof a.v + " [" + a + "]");
var b = createEmptyMovieClip("a", 2);
b.v = 2;
trace(a.v + " " + a + " " + (a == b));`);

  assert.deepEqual(take(played), ["1 _level0.a", "undefined []", "2 _level0.a true"]);
});

test("a reference held across frames follows its clip's removal, a new clip at its path and a parent's removal", async () => {
  const played = await play(`var outer = createEmptyMovieClip("outer", 1);
var ref = outer.createEmptyMovieClip("inner", 1);
ref.v = "first";
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  trace(frames + " " + ref.v + " " + ref._name);
  if (frames == 1) {
    ref.removeMovieClip();
  } else if (frames == 2) {
    outer.createEmptyMovieClip("inner", 3).v = "second";
  } else if (frames == 3) {
    outer.removeMovieClip();
  } else if (frames == 4) {
    createEmptyMovieClip("outer", 2).createEmptyMovieClip("inner", 1).v = "third";
  } else if (frames == 5) {
    delete this.onEnterFrame;
  }
};`);

  for (let i = 0; i < 6; i++) {
    played.player.tick();
  }

  assert.deepEqual(take(played), [
    "1 first inner",
    "2 undefined undefined",
    "3 second inner",
    "4 undefined undefined",
    "5 third inner",
  ]);
});

test("a reference to a clip removed with an onUnload finds it until the next frame, and then nothing", async () => {
  const played = await play(`var c = createEmptyMovieClip("c", 1);
c.v = "kept";
var ref = c;
trace(ref.v);
c.onUnload = function () { trace("unload " + ref.v); };
c.removeMovieClip();
trace("removed " + ref.v);
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  trace(frames + " " + ref.v);
  if (frames == 2) {
    delete this.onEnterFrame;
  }
};`);

  for (let i = 0; i < 3; i++) {
    played.player.tick();
  }

  assert.deepEqual(take(played), [
    "kept",
    "removed kept",
    "unload kept",
    "1 undefined",
    "2 undefined",
  ]);
});

test("references into a level follow a load into it again and its unloading", async () => {
  const played = await play(
    `var mcl = new MovieClipLoader();
mcl.loadClip("one.swf", 1);
var ref;
var level;
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  if (ref == undefined && _level1.k != undefined) {
    ref = _level1.k;
    level = _level1;
  }
  // What an unloaded level keeps of its variables is not this test's.
  trace(frames + " " + ref.v + (frames < 9 ? " " + level.w : ""));
  if (frames == 2) {
    mcl.loadClip("two.swf", 1);
  } else if (frames == 4) {
    mcl.loadClip("none.swf", 1);
  } else if (frames == 6) {
    mcl.loadClip("two.swf", 1);
  } else if (frames == 8) {
    mcl.unloadClip(1);
  } else if (frames == 10) {
    delete this.onEnterFrame;
  }
};`,
    {
      fetch: files({
        "one.swf": movie(`createEmptyMovieClip("k", 1).v = "one"; w = "one";`),
        "two.swf": movie(`createEmptyMovieClip("k", 1).v = "two"; w = "two";`),
        "none.swf": movie(`w = "none";`),
      }),
    },
  );

  for (let i = 0; i < 11; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played), [
    "1 one one",
    "2 one one",
    "3 two two",
    "4 two two",
    "5 undefined none",
    "6 undefined none",
    "7 two two",
    "8 two two",
    "9 undefined",
    "10 undefined",
  ]);
});

test("a reference into a clip loaded into follows its unloadMovie and a load into it again", async () => {
  const played = await play(
    `var holder = createEmptyMovieClip("holder", 1);
holder.loadMovie("one.swf");
var ref;
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  if (ref == undefined && holder.k != undefined) {
    ref = holder.k;
  }
  trace(frames + " " + ref.v + " " + (ref == holder.k));
  if (frames == 2) {
    holder.unloadMovie();
  } else if (frames == 4) {
    holder.loadMovie("one.swf");
  } else if (frames == 6) {
    delete this.onEnterFrame;
  }
};`,
    { fetch: files({ "one.swf": movie(`createEmptyMovieClip("k", 1).v = "one";`) }) },
  );

  for (let i = 0; i < 7; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played), [
    "1 one true",
    "2 one true",
    "3 undefined false",
    "4 undefined false",
    "5 one true",
    "6 one true",
  ]);
});

// A clip dragged onto a clip the drawing API drew, and off it, as Flash
// Player 32's projector traced the drags under real presses: the drawing
// is the clip's own, which `_droptarget` names.
/** A script's helpers: a drawn square as a clip, and where one is on the stage by localToGlobal. */
const BOX = `function box(name, depth, x, holder) {
  var c = holder.createEmptyMovieClip(name, depth);
  c.beginFill(0); c.lineTo(10, 0); c.lineTo(10, 10); c.lineTo(0, 10); c.endFill();
  c._x = x; return c;
}
function at(c) { var p = {x: 0, y: 0}; c.localToGlobal(p); return p.x; }
function from(c) { var p = {x: 0, y: 0}; c.globalToLocal(p); return p.x; }`;

test("the natives that take a clip by its path act on the lowest of its name, its members on itself", async () => {
  // Flash Player 32, SWF 6 to 8, as the next three tests.
  const source = `${BOX}
var a = box("slot", 10, 100, _root); var b = box("slot", 20, 200, _root); var c = box("other", 30, 0, _root);
trace(b + " " + b._x + " " + at(b) + " " + from(b) + " " + b.getBounds(_root).xMin + " " + b.hitTest(105, 5) + " " + b.hitTest(205, 5));
trace(c.getBounds(b).xMin + " " + a.hitTest(b) + " " + getProperty(b, 0));
setProperty(b, 6, 50); trace(a._alpha + " " + b._alpha);
var tint = new Color(b); tint.setRGB(255); trace(tint.getRGB() + " " + (new Color(a)).getRGB());
duplicateMovieClip(b, "copy", 40); trace(_root.copy._x);
b.duplicateMovieClip("copied", 41); trace(_root.copied._x);
var da = a.getDepth(); var db = b.getDepth(); b.swapDepths(35);
trace((a.getDepth() - da) + " " + (b.getDepth() - db)); trace(b._x + " " + at(b) + " " + at(a));
a._name = "free"; trace(at(a) + " " + at(b));
c._name = "slot"; trace(at(a) + " " + at(b) + " " + at(c));
removeMovieClip(b); trace(a._x + " " + b._x + " " + c._x);`;

  for (const version of [6, 8]) {
    assert.deepEqual(
      await traces(source, version),
      [
        "_level0.slot 200 100 -100 100 true false",
        "-100 true 100",
        "50 100",
        "255 255",
        "100",
        "200",
        "25 0",
        "200 200 200",
        "100 200",
        "100 200 200",
        "100 0 0",
      ],
      `SWF ${version}`,
    );
  }
});

test("focus, masks and swapDepths take a clip by its path, its transform and draw the clip itself", async () => {
  const source = `${BOX}
var a = box("slot", 10, 100, _root); var b = box("slot", 20, 200, _root); var c = box("cover", 30, 0, _root);
a.focusEnabled = true; b.focusEnabled = true;
trace(b.transform.matrix.tx + " " + (new flash.geom.Transform(b)).matrix.tx);
a.onKillFocus = function() { trace("a loses it"); }; b.onKillFocus = function() { trace("b loses it"); };
trace(Selection.setFocus(b)); Selection.setFocus(null);
var k = box("in", 1, 7, b); trace(c.setMask(k) + " " + c.setMask(b) + " " + Selection.setFocus(k));
var bits = new flash.display.BitmapData(20, 10, false, 0); trace(bits.draw(k)); trace(k.transform.matrix.tx);
a.swapDepths(b); trace(a._x + " " + a.getDepth());
c.swapDepths(b); trace(a.getDepth() + " " + b.getDepth() + " " + c.getDepth());`;

  assert.deepEqual(await traces(source, 8), [
    "200 200",
    "true",
    "a loses it",
    "false true false",
    "0",
    "7",
    "100 10",
    "30 20 10",
  ]);
});

test("a button or a field that is the first of a clip's name is what its path methods act on", async () => {
  // Flash Player 32, SWF 6 and 8, as the next two tests.
  const source = `${BOX}
function all(h, c, n) {
  trace(n + " " + at(c) + " " + from(c) + " " + c.getBounds(_root).xMin + " " + c.getBounds(_root).xMax + " " + c.hitTest(_root) + " " + _root.hitTest(c));
  trace(c.hitTest(115, 5) + " " + c.hitTest(165, 5) + " " + (c.getRect == undefined ? 160 : c.getRect(_root).xMin) + " " + c._x);
  var o = box("other", 9, 0, h); c.swapDepths(o); trace(c.getDepth() + " " + o.getDepth());
  c.swapDepths(12); trace(c.getDepth() + " " + o.getDepth());
}
var h = _root.createEmptyMovieClip("h", 1); h._x = 100;
var c = box("a", 5, 10, h); h.attachMovie("button", "a", 3); h.a._x = 60; all(h, c, "button");
var k = _root.createEmptyMovieClip("k", 2); k._x = 100;
var d = box("a", 5, 10, k); k.createTextField("a", 3, 60, 0, 40, 20); all(k, d, "field");`;
  const button = [square, w.button2(4, 1), w.exportAssets([[4, "button"]])];
  const rest = ["false true 160 10", "5 3", "12 3"];

  for (const version of [6, 8]) {
    const p = await play(source, {}, version, button);
    assert.deepEqual(p.errors, []);
    assert.deepEqual(
      take(p),
      ["button 160 -160 160 180 true true", ...rest, "field 160 -160 160 200 true true", ...rest],
      `SWF ${version}`,
    );
  }
});

test("path methods called on a field, a button or anything else", async () => {
  const source = `var M = MovieClip.prototype;
createTextField("t", 1, 110, 20, 30, 40);
attachMovie("button", "b", 2); b._x = 33;
var p = {x: 1, y: 1}; M.localToGlobal.call(t, p); trace(p.x + " " + p.y);
M.globalToLocal.call(t, p); trace(p.x + " " + p.y);
trace(M.getBounds.call(t, _root).xMax + " " + M.getBounds.call(b, _root).xMin);
trace(M.hitTest.call(t, 115, 30) + " " + M.hitTest.call(t, 300, 30) + " " + M.hitTest.call(t));
M.swapDepths.call(t, 9); trace(t.getDepth());
trace(M.hitTest.call(new Object(), 1, 1) + " " + (M.getBounds.call(new Object()) == undefined));
var gone = t; t.removeTextField(); trace(M.hitTest.call(gone, 115, 30));`;
  const button = [square, w.button2(4, 1), w.exportAssets([[4, "button"]])];

  for (const version of [6, 8]) {
    const p = await play(source, {}, version, button);
    assert.deepEqual(p.errors, []);
    assert.deepEqual(
      take(p),
      ["111 21", "1 1", "140 33", "true false false", "9", "false true", "false"],
      `SWF ${version}`,
    );
  }
});

test("CloneSprite copies a field that is the first of the name: a tag's as its tag has it, a script's empty", async () => {
  const source = `function show(f) {
  trace(typeof(f) + " " + f._x + " " + f._width + " " + f._height + " " + f._alpha + " " + f.text + " " + f.type + " " + f.textColor + " " + f.border);
}
var c = createEmptyMovieClip("a", 5); a.text = "changed"; a._alpha = 50;
duplicateMovieClip(c, "tag", 20); show(_root.tag);
var d = createEmptyMovieClip("b", 9); createTextField("b", 7, 30, 40, 101, 22);
b.text = "hello"; b.border = true; b.textColor = 5; b._alpha = 50;
duplicateMovieClip(d, "made", 21); show(_root.made);
_root.made.text = "own"; trace(b.text + " " + _root.made.text + " " + _root.made.getDepth());
d.duplicateMovieClip("clip", 22); trace(typeof(_root.clip));`;
  const field = [w.editText(3, "tag", 1600, 400), w.place({ depth: 1, character: 3, name: "a" })];

  for (const version of [6, 8]) {
    const p = await play(source, {}, version, field);
    assert.deepEqual(p.errors, []);
    assert.deepEqual(
      take(p),
      [
        "object 0 80 20 50 tag input 0 false",
        "object 30 0 0 50  input 0 false",
        "hello own 21",
        "movieclip",
      ],
      `SWF ${version}`,
    );
  }
});

test("a clip kept for its onUnload is the first of its name, of two kept the one that was higher", async () => {
  const source = `${BOX}
var c = box("slot", 5, 50, _root); var a = box("slot", 10, 100, _root); var b = box("slot", 20, 200, _root);
a.onUnload = function() { trace("a goes"); }; b.onUnload = function() { trace("b goes"); };
trace(at(a) + " " + _root.slot._x);
a.removeMovieClip(); trace(a.getDepth() + " " + at(b) + " " + _root.slot._x);
b.removeMovieClip(); trace(b.getDepth() + " " + at(a) + " " + _root.slot._x);
c.swapDepths(7); trace(c.getDepth());
_root.onEnterFrame = function() { delete this.onEnterFrame; trace(at(a) + " " + c._x + " " + _root.slot._x); };`;

  for (const version of [6, 8]) {
    const p = await play(source, {}, version);
    p.player.tick();
    assert.deepEqual(p.errors, []);
    assert.deepEqual(
      take(p),
      ["50 50", "-32779 100 100", "-32789 200 200", "5", "a goes", "b goes", "50 50 50"],
      `SWF ${version}`,
    );
  }
});

test("two dots or more are a clip's name's own in its path, with what follows them", async () => {
  const source = `${BOX}
function all(name) {
  var h = box("h", 1, 1000, _root); var q = box(name, 50, 70, h); var k = box("k", 1, 3, q);
  var a = box("a", 60, 200, h); var b = box("b", 1, 5, a);
  trace(name + " " + at(q) + " " + at(k));
}
all("a..b"); all("a..."); all("a..b.c"); all("a.b"); all("a."); all(".a"); all("..a"); all(".");`;

  for (const version of [6, 8]) {
    assert.deepEqual(
      await traces(source, version),
      [
        "a..b 1070 0",
        "a... 1070 0",
        "a..b.c 1070 0",
        "a.b 1205 0",
        "a. 1200 0",
        ".a 0 0",
        "..a 0 0",
        ". 0 0",
      ],
      `SWF ${version}`,
    );
  }
});

test("a clip inside one that another of its name hides is at no path until that other has a clip of its name", async () => {
  const source = `${BOX}
var a = box("slot", 10, 100, _root); var b = box("slot", 20, 200, _root); var k = box("in", 1, 7, b);
trace(k + " " + k._x + " " + at(k) + " " + (k.getBounds(_root) == undefined) + " " + k.hitTest(208, 5) + " " + (getProperty(k, 0) == undefined));
var t = new Color(k); t.setRGB(5); trace(t.getRGB() == undefined);
var j = box("in", 1, 9, a); trace(at(k) + " " + k._x + " " + getProperty(k, 0) + " " + k.hitTest(110, 5));
var h = box("gone", 50, 300, _root); h.removeMovieClip();
trace("[" + h + "] " + at(h) + " " + (h.hitTest(1, 1) == undefined) + " " + a.hitTest(h) + " " + (a.getBounds(h) == undefined));
var n = box("gone", 60, 400, _root); trace(at(h) + " " + h._x + " " + h.hitTest(405, 5) + " " + a.getBounds(h).xMin);`;

  for (const version of [6, 8]) {
    assert.deepEqual(
      await traces(source, version),
      [
        "_level0.slot.in 7 0 true false true",
        "true",
        "109 7 9 true",
        "[] 0 true false true",
        "400 400 true -300",
      ],
      `SWF ${version}`,
    );
  }
});

test("natives given a removed clip act on nothing, an action of its empty path on the target, then on the clip made there", async () => {
  const source = `${BOX}
var c = box("cover", 5, 40, _root); var dead = box("slot", 10, 100, _root); dead.focusEnabled = true; c.focusEnabled = true;
var t = dead.transform; var u = new flash.geom.Transform(dead); var tint = new Color(dead); var loader = new MovieClipLoader();
var bits = new flash.display.BitmapData(20, 10, false, 0);
Selection.setFocus(c); dead.removeMovieClip();
trace(t.matrix + " " + u.colorTransform + " " + tint.getRGB() + " " + new flash.geom.Transform(dead) + " " + dead.transform);
t.matrix = new flash.geom.Matrix(1, 0, 0, 1, 3, 0); trace(c._x + " " + _root._x);
trace(bits.draw(dead) + " " + c.setMask(dead) + " " + Selection.setFocus(dead) + " " + Selection.getFocus());
trace(loader.loadClip("missing.swf", dead) + " " + loader.unloadClip(dead) + " " + c._x);
tellTarget (c) {
  trace(getProperty(_root.dead, 0)); setProperty(_root.dead, 0, 31); trace(_x);
  duplicateMovieClip(_root.dead, "twin", 99); trace(_parent.twin); removeMovieClip(_root.dead);
  trace("[" + _root.cover + "]");
}
c = box("cover", 5, 40, _root);
var now = box("slot", 20, 300, _root); now.focusEnabled = true;
trace(t.matrix.tx + " " + u.matrix.tx + " " + dead.transform.matrix.tx + " " + getProperty(dead, 0));
t.matrix = new flash.geom.Matrix(1, 0, 0, 1, 9, 0); tint.setRGB(255);
trace(now._x + " " + now.transform.colorTransform.blueOffset);
trace(bits.draw(dead) + " " + c.setMask(dead) + " " + Selection.setFocus(dead) + " " + Selection.getFocus());
setProperty(dead, 1, 12); trace(now._y); duplicateMovieClip(dead, "twin", 98); trace(_root.twin._y);
trace(loader.unloadClip(dead)); removeMovieClip(dead); trace("[" + now + "] " + _root.slot);`;

  assert.deepEqual(await traces(source, 8), [
    "undefined undefined undefined [object Object] undefined",
    "40 0",
    "-2 false false _level0.cover",
    "true true 40",
    "40",
    "31",
    "_level0.twin",
    "[undefined]",
    "300 300 300 300",
    "9 255",
    "0 true true _level0.slot",
    "12",
    "12",
    "true",
    "[] undefined",
  ]);
});

test("a path finds the same clip for a reference as for a string, however siblings come, go, swap and are renamed", async () => {
  // 1,000 references and more, some to a clip another of its name hides (Flash Player 32: 3206 and 998).
  const source = `${BOX}
var seed = 7; function pick(n) { seed = (seed * 1103 + 12345) % 65521; return seed % n; }
var held = new Array(); var wrong = 0; var asked = 0; var hidden = 0;
var holders = [_root, box("h", 1000, 0, _root), box("h", 1001, 0, _root)];
for (var step = 0; step < 400; step++) {
  var what = pick(5);
  if (what < 2) { held[pick(12)] = box("n" + pick(6), 10 + pick(9), step, holders[pick(3)]); }
  else if (what == 2) { held[pick(12)]._name = "n" + pick(6); }
  else if (what == 3) { held[pick(12)].swapDepths(10 + pick(9)); }
  else { held[pick(12)].removeMovieClip(); }
  for (var i = 0; i < 12; i++) {
    var there = eval("" + held[i]);
    if (typeof(there) == "movieclip") {
      asked++; if (there._x != held[i]._x) { hidden++; }
      if (at(held[i]) != there._x + there._parent._x) { wrong++; }
    }
  }
}
trace(wrong + " of " + asked + ", " + hidden + " hidden");`;

  for (const version of [6, 8]) {
    assert.deepEqual(await traces(source, version), ["0 of 3206, 998 hidden"], `SWF ${version}`);
  }
});

test("_droptarget names a clip whose own drawing is under the dragged one", async () => {
  const source = `
var t = createEmptyMovieClip("t", 1);
t.beginFill(0x2266cc); t.moveTo(100, 100); t.lineTo(150, 100); t.lineTo(150, 150); t.lineTo(100, 150); t.endFill();
var d = createEmptyMovieClip("d", 2);
d.beginFill(0xcc2222); d.moveTo(0, 0); d.lineTo(20, 0); d.lineTo(20, 20); d.lineTo(0, 20); d.endFill();
d.onPress = function() { this.startDrag(); };
function dropped() { this.stopDrag(); trace("drop " + this._droptarget); }
d.onRelease = dropped;
d.onReleaseOutside = dropped;`;
  const swf = w.swf({
    version: 8,
    width: 550,
    height: 400,
    frameCount: 1,
    tags: [
      w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  });
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const lines: string[] = [];
  const avm1 = new Avm1(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    audio: null,
  });
  const player = new Player(swf, null, avm1);
  try {
    await player.start();
    player.tick();
    const drag = (from: [number, number], to: [number, number]) => {
      player.pointer?.handle("move", { x: from[0], y: from[1] });
      player.pointer?.handle("down", { x: from[0], y: from[1], button: 0 });
      player.pointer?.handle("move", { x: to[0], y: to[1] });
      player.tick();
      player.pointer?.handle("up", { x: to[0], y: to[1], button: 0 });
      player.tick();
    };
    drag([10, 10], [120, 120]);
    drag([125, 125], [300, 300]);
    assert.deepEqual(lines, ["drop /t", "drop "]);
  } finally {
    player.destroy();
  }
});

test("a clip a script made empty is on frame 0 however it is sent", async () => {
  // As Flash Player 32's debug projector traces it, at SWF 6 and 10; a
  // timeline's clip is on its first frame.
  const lines = await traces(
    `var m = createEmptyMovieClip("m", 1);
    trace(m._currentframe + " " + m._totalframes + " " + m._framesloaded);
    m.gotoAndStop(1);
    m.nextFrame();
    m.gotoAndPlay(2);
    trace(m._currentframe);
    trace(Beta._currentframe);`,
  );
  assert.deepEqual(lines, ["0 1 1", "0", "1"]);
});

test("a clip an image was loaded into is on frame 1, and on 0 again once unloaded", async () => {
  // As the corpus's movieclip_state_values has it.
  const played = await play(
    `var c = createEmptyMovieClip("c", 1);
c.loadMovie("image.png");
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  // unloadMovie takes effect once the frame has played.
  if (frames != 2) {
    trace(c._currentframe + " " + c._totalframes);
  }
  if (frames == 1) {
    c.unloadMovie();
  } else if (frames == 3) {
    delete this.onEnterFrame;
  }
};`,
    {
      fetch: files({
        "image.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      }),
      decodeImage: async () => ({ width: 2, height: 3, rgba: new Uint8Array(24).fill(255) }),
    },
  );

  for (let i = 0; i < 3; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played), ["1 1", "0 0"]);
});

test("a shape test takes a half pixel to the next under a main movie before SWF 8, and to the even one from it on", async () => {
  // The first and last hits along a square at 100 to 120, a hundredth of a pixel at a time; the
  // point is cut to whole twips before. Flash Player 32's projector, each SWF its first: adl's
  // harness, a newer main movie, has the older ones as SWF 8.
  const source = `var c = createEmptyMovieClip("drawn", 1); c.beginFill(0); c.moveTo(100, 100); c.lineTo(120, 100);
c.lineTo(120, 120); c.lineTo(100, 120); c.lineTo(100, 100); c.endFill();
function run(across, shape) {
  var first = 0; var last = 0;
  for (var i = 9900; i < 12200; i++) {
    if (across ? c.hitTest(i / 100, 110, shape) : c.hitTest(110, i / 100, shape)) { if (!first) { first = i; } last = i; }
  }
  return first + " to " + last;
}
trace(run(true, true)); trace(run(false, true)); trace(run(true, false)); trace(run(false, false));`;
  const box = "10000 to 12004";
  const even = ["10055 to 12054", "9950 to 11949", box, box];
  const next = ["10050 to 12049", "9950 to 11949", box, box];
  for (const version of [6, 7]) {
    assert.deepEqual(await traces(source, version), next, `SWF ${version}`);
  }

  assert.deepEqual(await traces(source, 8), even, "SWF 8");
});

/** Boxes, and the first and last twentieths of a pixel that hit `b` across its middle. */
const boxes = `function box(on, depth, x0, y0, x1, y1) {
  var b = on.createEmptyMovieClip("b" + depth, depth); b.beginFill(0); b.moveTo(x0, y0);
  b.lineTo(x1, y0); b.lineTo(x1, y1); b.lineTo(x0, y1); b.lineTo(x0, y0); b.endFill(); return b;
}
function place(d, x, y, scale, turn) { d._x = x; d._y = y; d._xscale = scale; d._rotation = turn; return d; }
function range(b, x, y, down) {
  var first = null; var last = null;
  for (var i = -400; i < 400; i++) {
    if (down ? b.hitTest(x, y + i / 20) : b.hitTest(x + i / 20, y)) { if (first == null) { first = i; } last = i; }
  }
  return first == null ? "none" : (down ? y : x) + first / 20 + " to " + ((down ? y : x) + last / 20);
}
function hits(b, x, y) { return range(b, x, y, false) + ", " + range(b, x, y, true); }`;

test("a test by bounds takes the box in whole pixels from SWF 11 on", async () => {
  // Flash Player 32's projector: a box is placed in quarters of a pixel, the parents' place and
  // its own each rounded to one, and its edges are then cut to pixels toward 0.
  const source = `${boxes}
trace(hits(box(_root, 1, 100.85, 50.9, 110.15, 60.95), 105, 55));
trace(hits(box(_root, 1, -110.85, -60.9, -100.15, -50.95), -105, -55));
trace(hits(place(box(_root, 1, 0.15, 0.4, 10.4, 10.85), 100.65, 50.1, 100, 0), 105, 55));
trace(hits(place(box(_root, 1, 0, 0, 10, 10), 100.35, 50.95, 130, 31), 104, 58));
var h = place(createEmptyMovieClip("h", 2), 60.6, 40.35, 110, 0);
trace(hits(place(box(h, 1, 0.55, 0.55, 10.4, 10.85), 30.6, 10.35, 90, 0), 99, 56));
trace(hits(h, 99, 56));
place(h, 60, 40, 100, 40);
trace(hits(place(box(h, 1, 0, 0, 10, 10), 30.45, 10.9, 100, -40), 82, 72));
place(_root, 3.35, 1.9, 100, 0);
trace(hits(box(_root, 1, 100.15, 50.15, 110.15, 60.15), 105, 55));
place(_root, 40, -20, 150, 20);
trace(hits(box(_root, 1, 100, 50, 120, 70), 110, 60));`;
  const exact = [
    "100.85 to 110.15, 50.9 to 60.95",
    "-110.85 to -100.15, -60.9 to -50.95",
    "100.8 to 111.05, 50.5 to 60.95",
    "95.2 to 111.5, 50.95 to 66.2",
    "94.8 to 104.55, 51.25 to 61.55",
    "94.8 to 104.55, 51.25 to 61.55",
    "76.3 to 86.3, 67.9 to 77.9",
    "100.15 to 110.15, 50.15 to 60.15",
    "97.55 to 122.4, 44.55 to 75.45",
  ];
  const whole = [
    "100 to 110, 51 to 61",
    "-110 to -100, -61 to -51",
    "101 to 111, 50 to 60",
    "95 to 111, 51 to 66",
    "94 to 104, 51 to 61",
    "94 to 104, 51 to 61",
    "76 to 86, 68 to 78",
    "99.65 to 109.65, 50.1 to 60.1",
    "97.55 to 122.4, 44.25 to 75.1",
  ];
  assert.deepEqual(await traces(source, 10), exact, "SWF 10");
  assert.deepEqual(await traces(source, 11), whole, "SWF 11");
  assert.deepEqual(await traces(source, 15), whole, "SWF 15");
});

test("a test by bounds joins the corners of all a clip holds, each through its whole matrix", async () => {
  // Flash Player 32's projector: not the box of a turned clip turned again with the one it is in.
  const source = `${boxes}
function clip(on, n, x, y, turn) { return place(on.createEmptyMovieClip("c" + n, n), x, y, 100, turn); }
var a = clip(_root, 3, 100, 100, 45); var inner = clip(a, 1, 0, 0, 45); box(inner, 1, 0, 0, 20, 10);
trace(hits(a, 95, 110));
var body = clip(_root, 4, 100.35, 100.6, 37); box(clip(body, 1, -5.05, 1.7, 160), 1, -3, -4, 3, 6);
var limb = clip(body, 2, 4.3, -2.15, 71); box(limb, 1, -2, 0, 2, 10);
var hand = clip(limb, 2, 0, 10, -48); var palm = box(hand, 1, -1, 0, 1, 7);
trace(hits(body, 100, 100));
hand._rotation = 20; trace(hits(body, 100, 100));
body._x += 3; trace(hits(body, 100, 100));
palm.clear(); trace(hits(body, 100, 100));
trace(a.hitTest(body) + " " + body.hitTest(a)); body._x += 20; trace(a.hitTest(body) + " " + body.hitTest(a));`;
  const exact = [
    "90 to 100, 100 to 120",
    "89.05 to 105.7, 92.3 to 103.6",
    "89.45 to 105.7, 92.3 to 103.6",
    "92.45 to 108.7, 92.3 to 103.6",
    "94.25 to 108.7, 92.3 to 103.6",
    "true true",
    "false false",
  ];
  const whole = [
    "90 to 100, 100 to 120",
    "89 to 105, 92 to 103",
    "89 to 105, 92 to 103",
    "92 to 108, 92 to 103",
    "94 to 108, 92 to 103",
    "true true",
    "false false",
  ];
  assert.deepEqual(await traces(source, 8), exact, "SWF 8");
  assert.deepEqual(await traces(source, 10), exact, "SWF 10");
  assert.deepEqual(await traces(source, 15), whole, "SWF 15");
});

test("clips touch by their boxes in whole pixels from SWF 11 on", async () => {
  const source = `${boxes}
function touch(right, left) {
  var a = box(_root, 1, 100, 100, right, 110); var b = box(_root, 2, left, 100, 125, 110);
  return right + " " + left + " " + a.hitTest(b) + " " + b.hitTest(a);
}
trace(touch(110, 110)); trace(touch(110, 110.05)); trace(touch(110.85, 110.9)); trace(touch(110.9, 110.95));
trace(touch(110.85, 111)); trace(touch(110.9, 111)); trace(touch(110.9, 111.85)); trace(touch(110.9, 111.9));`;
  const apart = (touching: number) =>
    ["110 110", "110 110.05", "110.85 110.9", "110.9 110.95"]
      .concat(["110.85 111", "110.9 111", "110.9 111.85", "110.9 111.9"])
      .map((edges, i) => `${edges} ${`${((touching >> i) & 1) === 1} `.repeat(2).trim()}`);
  assert.deepEqual(await traces(source, 10), apart(0b00000001), "SWF 10");
  assert.deepEqual(await traces(source, 11), apart(0b01101011), "SWF 11");
});

test("a field given another size is hit by it at once, though its clip was tested before", async () => {
  // Flash Player 32's projector: a clip keeps its box here, and the field's own size is in it.
  const source = `${boxes}
var c = createEmptyMovieClip("holder", 1); c.createTextField("t", 1, 10, 10, 40, 20); var other = box(_root, 2, 140, 0, 170, 40);
function hits() { return [c.hitTest(30, 20), c.hitTest(150, 20), c.hitTest(30, 120), c.hitTest(other)].join(" "); }
trace(hits()); c.t._width = 180; trace(hits()); c.t._height = 160; trace(hits());
c.t._width = 5; trace(hits()); c.t._height = 5; trace(hits());`;
  const expected = [
    "true false false false",
    "true true false true",
    "true true true true",
    "false false false false",
    "false false false false",
  ];
  for (const version of [6, 8, 15]) {
    assert.deepEqual(await traces(source, version), expected, `SWF ${version}`);
  }
});

test("each clip's box is by the version of the SWF it is of, whose code asks aside", async () => {
  // Flash Player 32's projector: a clip a script makes is of its parent's SWF.
  for (const [main, child] of [
    [10, 11],
    [11, 10],
  ]) {
    const played = await play(
      `${boxes}
createEmptyMovieClip("holder", 2).loadMovie("child.swf");
onEnterFrame = function() {
  if (holder.ready) {
    delete onEnterFrame;
    var own = box(_root, 1, 100.5, 50, 110.95, 60); var other = box(holder, 1, 100.5, 50, 110.95, 60);
    trace(own.hitTest(100, 55) + " " + holder.asks(own) + " " + other.hitTest(100, 55) + " " + holder.asks(other));
    own = box(_root, 1, 111, 50, 125, 60); other = box(holder, 1, 100, 50, 110.95, 60);
    trace(own.hitTest(other) + " " + other.hitTest(own));
    own = box(_root, 1, 100, 50, 110.95, 60); other = box(holder, 1, 111, 50, 125, 60);
    trace(own.hitTest(other) + " " + other.hitTest(own));
  }
};`,
      {
        fetch: files({
          "child.swf": movie(
            "function asks(b) { return b.hitTest(100, 55); } ready = true; stop();",
            child,
          ),
        }),
      },
      main,
    );
    await played.deliver();
    played.player.tick();
    assert.deepEqual(
      take(played),
      main === 10
        ? ["false false true true", "true true", "false false"]
        : ["true true false false", "false false", "true true"],
      `SWF ${main} with ${child} in it`,
    );
  }
});

test("a path given as text is read from the clip asked, whichever of its name is measured", async () => {
  // Flash Player 32's projector.
  const source = `${boxes}
var h = createEmptyMovieClip("h", 5);
function mk(d, x, kx) {
  var c = h.createEmptyMovieClip("t" + d, d); c._x = x;
  var k = box(c, 1, 0, 0, 10, 10); k._name = "k"; k._x = kx;
  var o = box(c, 2, 0, 0, 10, 10); o._name = "only" + d; o._x = kx + 7;
  return c;
}
var lower = mk(1, 10, 100); var upper = mk(2, 60, 200); lower._name = "a"; upper._name = "a";
function left(b) { return typeof b == "object" ? Math.round(b.xMin * 10) / 10 : typeof b; }
trace([upper.hitTest("k"), upper.hitTest("only1"), upper.hitTest("only2"), lower.hitTest("only1")].join(" "));
trace([left(upper.getBounds("k")), left(upper.getBounds("only1")), left(upper.getBounds("only2")), left(lower.getBounds("k"))].join(" "));
trace(left(upper.getBounds("_parent")));`;
  const expected = ["false false false true", "-150 undefined -157 0", "110"];
  assert.deepEqual(await traces(source, 6), expected);
  assert.deepEqual(await traces(source, 8), expected);
  assert.deepEqual(
    await traces(
      `${source} trace(left(upper.getRect("k")) + " " + left(upper.getRect("only2")));`,
      8,
    ),
    [...expected, "-150 -157"],
  );
});

test("another main movie in level 0 finds its clips by its own rule of case", async () => {
  // Flash Player 32's projector: the first movie asked for a clip by its path before the second came.
  for (const [main, version, expected] of [
    [6, 8, ["11 21", "1 7"]],
    [8, 6, ["11 11", "7 2"]],
  ] as const) {
    const played = await play(
      `var z = createEmptyMovieClip("z", 1); var p = {x: 0, y: 0}; z.localToGlobal(p); z.hitTest(1, 1);
loadMovieNum("child.swf", 0);`,
      {
        fetch: files({
          "child.swf": movie(
            `var upper = createEmptyMovieClip("A", 1); var lower = createEmptyMovieClip("b", 2); lower._name = "a";
upper._x = 10; lower._x = 20;
function at(c) { var p = {x: 1, y: 0}; c.localToGlobal(p); return p.x; }
trace(at(upper) + " " + at(lower)); lower.swapDepths(7); trace(upper.getDepth() + " " + lower.getDepth());`,
            version,
          ),
        }),
      },
      main,
    );
    await played.deliver();
    played.player.tick();
    played.player.tick();
    assert.deepEqual(take(played), expected, `SWF ${version} in place of ${main}`);
  }
});

test("duplicateMovieClip copies what a script drew, and the copy's drawing goes on from there", async () => {
  const played = await play(`
function size(n, c) { trace(n + " " + c._width + " x " + c._height); }
var a = _root.createEmptyMovieClip("a", 1);
a.beginFill(0xff0000, 100); a.lineTo(100, 0); a.lineTo(100, 50); a.lineTo(0, 50); a.lineTo(0, 0); a.endFill();
a.moveTo(30, 200);
var b = a.duplicateMovieClip("b", 2); size("copy", b);
trace(b.hitTest(50, 25, true) + " " + b.hitTest(50, 80, true));
b.lineStyle(0, 0, 100); b.lineTo(300, 0); size("copy drawn on", b); size("source after", a);
a.clear(); size("source cleared", a); size("copy after", b);
var c = _root.createEmptyMovieClip("c", 3); c.lineStyle(10, 0, 100); c.moveTo(0, 0); c.lineTo(100, 0);
var d = c.duplicateMovieClip("d", 4); size("line", d); d.lineTo(100, 200); size("line goes on", d);
var e = _root.createEmptyMovieClip("e", 5); e.beginFill(0x00ff00, 100); e.lineTo(80, 0); e.lineTo(80, 80);
var f = e.duplicateMovieClip("f", 6); size("open fill", f); f.lineTo(0, 200); f.endFill(); size("open fill goes on", f);
var g = _root.createEmptyMovieClip("g", 7);
g.beginFill(0x00ff00, 100); g.lineTo(80, 0); g.lineTo(80, 80); g.lineTo(0, 0); g.endFill();
duplicateMovieClip("g", "h", 8); size("by action", h);
var i = g.createEmptyMovieClip("i", 1); i.beginFill(0, 100); i.lineTo(400, 0); i.lineTo(400, 400); i.endFill();
var j = g.duplicateMovieClip("j", 9); size("with a child", j); trace(typeof j.i);
var k = _root.createEmptyMovieClip("k", 10); var l = k.duplicateMovieClip("l", 11);
k.beginFill(0, 100); k.lineTo(60, 0); k.lineTo(60, 60); k.endFill(); size("drawn after", l);
j.clear(); size("copy cleared", j); size("its source", g);`);

  // Flash Player 32's.
  assert.deepEqual(take(played), [
    "copy 100 x 50",
    "true false",
    "copy drawn on 300 x 200",
    "source after 100 x 50",
    "source cleared 0 x 0",
    "copy after 300 x 200",
    "line 110 x 10",
    "line goes on 110 x 210",
    "open fill 80 x 80",
    "open fill goes on 80 x 200",
    "by action 80 x 80",
    "with a child 80 x 80",
    "undefined",
    "drawn after 0 x 0",
    "copy cleared 0 x 0",
    "its source 400 x 400",
  ]);
});
