// The two sets of AVM1's builtins (docs/avm1.md, "Two sets of builtins"),
// that of the SWFs up to version 6 and that of those from 7: what is of
// which, as Flash Player 32 traced it for the same scripts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MovieClip } from "../../../../packages/player/dist/display/display.js";
import { flashAssembler } from "../../../avm1-script.ts";
import * as w from "../../../swf-writer.ts";
import { actions, files, frames, movie, type Played, playSwf, take } from "./network.ts";

/**
 * On the main timeline: `S8` and `S6`, the sets' `_global`s, the main
 * SWF's own from the start and the other's from the child, and `of`, whose
 * class `name`'s prototype an object has.
 */
const MAIN = `S8 = _global; S6 = _global;
  of = function (o, name) {
    var p = o.__proto__;
    if (p === undefined) { return "none"; }
    return p === S8[name].prototype ? 8 : p === S6[name].prototype ? 6 : "?";
  };`;

/** A SWF of `version` whose frame runs MAIN and `source`, with `others` to load. */
async function two(
  source: string,
  others: Record<string, Uint8Array>,
  version = 8,
  placed: Uint8Array[] = [],
): Promise<Played> {
  const main = frames(version, [[...placed, actions(MAIN + source, version)]]);
  const p = await playSwf(main, { fetch: files(others) });
  await settle(p);
  return p;
}

/** The loads there are, and those they ask for, done. */
async function settle(p: Played): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await p.deliver();
    p.player.tick();
  }
}

/** Loads `child.swf` into the clip `c`, which calls `_level0.go(c)`. */
const LOADS = `createEmptyMovieClip("c", 1); loadMovie("child.swf", "c");`;

test("a movie whose SWFs are all of one kind has one set of builtins", async () => {
  const main = `_global.x = "main's"; Array.prototype.y = "y"; ${LOADS}`;
  const child = `trace(_global.x + " " + [].y + " " + (_global === _level0.S8));`;
  for (const [a, b] of [
    [7, 8],
    [8, 9],
    [6, 5],
  ]) {
    const p = await two(main, { "child.swf": movie(child, b) }, a);
    assert.equal(p.avm1.sets.length, 1);
    assert.equal(take(p).length, 1);
  }

  const p = await two(main, { "child.swf": movie(child, 7) });
  assert.deepEqual(take(p), ["main's y true"]);
});

for (const [main, other] of [
  [8, 6],
  [6, 8],
  [7, 6],
  [6, 7],
]) {
  test(`a SWF ${other} in a SWF ${main} has a _global and classes of its own`, async () => {
    const child = `Object.prototype.theirs = "theirs"; var o = {};
      trace([o.mine, o.theirs, [].theirs, "s".theirs, this.theirs]);
      trace([_level0.o.mine, _level0.o.theirs, _level0.theirs]);
      _level0.go(o);`;
    const p = await two(
      `Object.prototype.mine = "mine"; o = {}; go = function (o) {
         trace([o.mine, o.theirs, this.mine, {}.theirs]);
       }; ${LOADS}`,
      { "child.swf": movie(child, other) },
      main,
    );
    assert.equal(p.avm1.sets.length, 2);
    // Up to SWF 6 undefined is written as nothing.
    assert.deepEqual(
      take(p).map((line) => line.replaceAll("undefined", "")),
      [",theirs,theirs,theirs,theirs", "mine,,", ",theirs,mine,"],
    );
  });
}

test("a SWF 8's classes work in a SWF 4 or 5 root (Ruffle's issue 22395)", async () => {
  const child = `_global.Ship = function () { this.speed = 3; };
    Ship.prototype.go = function () { return "goes " + this.speed; };
    Object.registerClass("ship", Ship); MovieClip.prototype.turn = function () { return "turns"; };
    trace(new Ship().go() + " " + _global.Ship.prototype.go.call({ speed: 4 }) + " " + turn());
    trace(createEmptyMovieClip("e", 1).turn() + " " + (this instanceof MovieClip) + " " + getSWFVersion());
    trace(flash.geom.Point.distance(new flash.geom.Point(0, 0), new flash.geom.Point(3, 4)));`;
  for (const version of [4, 5]) {
    const root = w.doAction([...flashAssembler().getUrl("child.swf", "_level1").end().bytes()]);
    const p = await playSwf(frames(version, [[root]]), {
      fetch: files({ "child.swf": movie(child, 8) }),
    });
    await settle(p);
    assert.deepEqual(take(p), ["goes 3 goes 4 turns", "turns true 8", "5"]);
  }
});

test("literals are of the set of the code that runs, and a native's results of its own", async () => {
  const child = `var a = [3, 1, 2];
    make = function () { return { lit: [1], obj: {}, args: arguments, fn: function () {}, made: new Array(1), split: "a,b".split(",") }; };
    slice8 = function () { return _level0.a8.slice(0); };
    _level0.go(this, _global);`;
  const p = await two(
    `a8 = [1, 2]; go = function (c, g) { S6 = g; var m = c.make();
       trace("" + of(m.lit, "Array") + of(m.obj, "Object") + of(m.args, "Array") + of(m.fn, "Function") + of(m.made, "Array") + of(m.split, "Array"));
       trace("" + of(c.slice8(), "Array") + of(c.a.slice(0), "Array") + of(S6.Array.prototype.concat.call(a8, [1]), "Array") + of(Array.prototype.concat.call(c.a, [1]), "Array"));
       trace("" + of(new S6.Object(), "Object") + of(new S6.Color(this).getTransform(), "Object") + of(S6.Array(), "Array"));
     }; ${LOADS}`,
    { "child.swf": movie(child, 6) },
  );
  assert.deepEqual(take(p), ["666666", "8668", "666"]);
});

test("_global is that of the code that asks, whatever clip it asks", async () => {
  const child = `ask = function (m) { return m._global === _global; }; _level0.go(this, _global);`;
  const p = await two(
    `go = function (c, g) { trace((c._global === _global) + " " + (c._global === g) + " " + c.ask(this)); }; ${LOADS}`,
    { "child.swf": movie(child, 6) },
  );
  assert.deepEqual(take(p), ["true false true"]);
});

test("a clip and a button have the classes of the SWF they are in, whoever makes them", async () => {
  const child = `var g = _global; makes = function (m, n) { return m.createEmptyMovieClip(n, 5); }; _level0.go(this);`;
  const p = await two(
    `go = function (c) { S6 = c.g;
       trace("" + of(this, "MovieClip") + of(c, "MovieClip") + of(b, "Button") + of(c.b, "Button") + of(c.f, "TextField"));
       trace("" + of(c.createEmptyMovieClip("d", 4), "MovieClip") + of(c.makes(c, "e"), "MovieClip") + of(c.makes(this, "e"), "MovieClip"));
     }; ${LOADS}`,
    {
      "child.swf": frames(6, [
        [
          ...LIBRARY,
          w.place({ depth: 2, character: 21, name: "b" }),
          w.place({ depth: 3, character: 22, name: "f" }),
          actions(child, 6),
        ],
      ]),
    },
    8,
    [...LIBRARY, w.place({ depth: 2, character: 21, name: "b" })],
  );
  assert.deepEqual(take(p), ["86866", "668"]);
});

const LIBRARY = [
  w.shape({
    id: 20,
    bounds: [0, 100, 0, 100],
    fills: [0xff0000],
    paths: [{ fill1: 1, commands: [{ move: [0, 0] }, { line: [100, 0] }, { line: [0, 0] }] }],
  }),
  w.button2(21, 20),
  w.editText(22, "abc"),
];

test("createTextField's field is of the later set where the main SWF or the clip's is", async () => {
  const child = `var g = _global; createTextField("f", 1, 0, 0, 5, 5); _level0.go(this);`;
  const main = `createTextField("t", 9, 0, 0, 5, 5); go = function (c) { S6 = c.g; c.createTextField("h", 2, 0, 0, 5, 5); trace("" + of(t, "TextField") + of(c.f, "TextField") + of(c.h, "TextField")); };`;
  const eight = await two(main + LOADS, { "child.swf": movie(child, 6) });
  assert.deepEqual(take(eight), ["888"]);
  // S8 is the main SWF 6's own here, and S6 the SWF 8's: "6" is what the SWF 8 has.
  const six = await two(main + LOADS, { "child.swf": movie(child, 8) }, 6);
  assert.deepEqual(take(six), ["866"]);
});

test("createTextField gives the field for a clip of a SWF 8 alone, whoever calls it", async () => {
  const child = `call = function (m, n) { return typeof m.createTextField(n, 7, 0, 0, 5, 5); }; _level0.go(this);`;
  const p = await two(
    `go = function (c) { trace(typeof c.createTextField("a", 6, 0, 0, 5, 5) + " " + c.call(this, "b") + " " + c.call(c, "d")); }; ${LOADS}`,
    { "child.swf": movie(child, 6) },
  );
  assert.deepEqual(take(p), ["undefined object undefined"]);
});

test("Object.registerClass binds a name for the SWFs of its own set, the earlier in any case", async () => {
  const symbol = [w.sprite(30, 1, [w.showFrame(), w.end()]), w.exportAssets([[30, "Thing"]])];
  const child = `Object.registerClass("THING", function () { trace("six's"); });
    attachMovie("Thing", "a", 1); _level0.go(this, Object);`;
  const p = await two(
    `Object.registerClass("Thing", function () { trace("eight's"); }); Object.registerClass("THING", function () { trace("no"); });
     go = function (c, O) {
       attachMovie("Thing", "a", 2); c.attachMovie("Thing", "b", 3);
       O.registerClass("thing", null); c.attachMovie("Thing", "d", 4); attachMovie("Thing", "e", 5);
     }; ${LOADS}`,
    { "child.swf": frames(6, [[...symbol, actions(child, 6)]]) },
    8,
    symbol,
  );
  assert.deepEqual(take(p), ["six's", "eight's", "six's", "eight's"]);
});

test("an imported clip has the importer's set, by the rules of its own version", async () => {
  const library = frames(6, [
    [
      w.sprite(30, 1, [
        actions(
          `var MiXed = 1; trace((_global === _level0.S8) + " " + mixed + " " + _level0.of([], "Array") + _level0.of(this, "MovieClip"));`,
          6,
        ),
        w.showFrame(),
        w.end(),
      ]),
      w.exportAssets([[30, "Thing"]]),
    ],
  ]);
  const p = await two(`attachMovie("Thing", "a", 1);`, { "lib.swf": library }, 8, [
    w.importAssets("lib.swf", [[40, "Thing"]]),
  ]);
  assert.equal(p.avm1.sets.length, 1);
  assert.deepEqual(take(p), ["true 1 88"]);
});

test("a load gives its clip the set of what it brings, an unload its parent's, a failure none", async () => {
  const p = await two(
    `ready = 0; ticks = 0; go = function (loaded, g) { S6 = g; ready++; if (ready == 2) {
       trace("" + of(c, "MovieClip") + of(d, "MovieClip")); c.unloadMovie(); loadMovie("none.swf", "d");
     } };
     onEnterFrame = function () { if (ready == 2) { ticks++; } if (ticks == 4) {
       trace("" + of(c, "MovieClip") + of(c.createEmptyMovieClip("m", 1), "MovieClip"));
       trace("" + of(d, "MovieClip") + of(d.createEmptyMovieClip("m", 1), "MovieClip"));
     } };
     createEmptyMovieClip("d", 2); loadMovie("child.swf", "d"); ${LOADS}`,
    { "child.swf": movie(`_level0.go(this, _global);`, 6) },
  );
  await settle(p);
  assert.deepEqual(take(p), ["66", "88", "66"]);
});

test("an unloaded clip lets go of the library of what it showed", async () => {
  const child = frames(8, [[...LIBRARY, w.exportAssets([[21, "B"]]), actions("stop();", 8)]]);
  const p = await two(
    `n = 0; onEnterFrame = function () { n++; if (n == 5) { c.unloadMovie(); } }; ${LOADS}`,
    { "child.swf": child },
  );
  const c = () => p.avm1.root.children[0] as MovieClip;
  assert.notEqual(c().library, p.avm1.root.library);
  await settle(p);
  assert.equal(c().library, p.avm1.root.library);
});

test("a clip asked for what it has not as its load starts keeps the prototype it had", async () => {
  const p = await two(
    `n = 0; say = function (name, c, g) { S6 = g; n++; trace(name + of(c, "MovieClip")); };
     asks = { a: function (m) {}, b: function (m) { m.stop(); }, c: function (m) { var x = m.foo; },
       d: function (m) { m._x = 5; m.kept = 1; var x = m.kept; }, e: function (m) { var x = "" + m; } };
     keep = [];
     for (var name in asks) {
       var l = { onLoadStart: asks[name] }; var loader = new MovieClipLoader(); keep.push(l); keep.push(loader);
       loader.addListener(l); loader.loadClip("child.swf", createEmptyMovieClip(name, keep.length));
     }`,
    { "child.swf": movie(`_level0.say(this._name, this, _global);`, 6) },
  );
  assert.deepEqual(take(p).sort(), ["a6", "b8", "c8", "d6", "e6"]);
});

test("level 0's next SWF of the other kind has the other set, and a set lives as long as the player", async () => {
  const p = await playSwf(
    movie(`_global.kept = "8's"; trace("eight " + _global.kept); loadMovieNum("six.swf", 0);`, 8),
    {
      fetch: files({
        "six.swf": movie(
          `trace("six " + _global.kept); _global.kept = "6's"; loadMovieNum("seven.swf", 0);`,
          6,
        ),
        "seven.swf": movie(
          `trace("seven " + _global.kept + " " + (this instanceof MovieClip)); loadMovieNum("five.swf", 0);`,
          7,
        ),
        "five.swf": movie(`trace("five"); loadMovieNum("last.swf", 0);`, 5),
        "last.swf": movie(`trace("last " + _global.kept);`, 6),
      }),
    },
  );
  await settle(p);
  await settle(p);
  assert.deepEqual(take(p), ["eight 8's", "six ", "seven 8's true", "five", "last 6's"]);
});

for (const main of [8, 6]) {
  test(`the listeners of both sets are told, the later's first, in a SWF ${main}`, async () => {
    const said = (kind: string) =>
      `Key.addListener({ onKeyDown: function () { trace("${kind} key " + (_global === ${kind === "main" ? "" : "_level0.c."}g) + " " + Key.getCode()); } });
       Mouse.addListener({ onMouseDown: function () { trace("${kind} mouse"); } });
       Stage.addListener({ onResize: function () { trace("${kind} resize"); } });
       Selection.addListener({ onSetFocus: function (a, b) { trace("${kind} focus " + b); } });`;
    const p = await two(
      `g = _global; Stage.scaleMode = "noScale"; createTextField("t", 9, 0, 0, 5, 5); t.type = "input"; ${said("main")}
       go = function (c) { Selection.setFocus("_level0.t"); }; ${LOADS}`,
      {
        "child.swf": movie(`g = _global; ${said("child")} _level0.go(this);`, main === 8 ? 6 : 8),
      },
      main,
    );
    const order = main === 8 ? ["main", "child"] : ["child", "main"];
    assert.deepEqual(
      take(p),
      order.map((kind) => `${kind} focus _level0.t`),
    );
    p.player.keyboard?.handle("down", { keyCode: 65, charCode: 97 });
    assert.deepEqual(
      take(p),
      order.map((kind) => `${kind} key true 65`),
    );
    p.player.pointer?.handle("move", { x: 9, y: 9 });
    p.player.pointer?.handle("down", { x: 9, y: 9, button: 0 });
    assert.deepEqual(
      take(p).filter((line) => line.includes("mouse")),
      order.map((kind) => `${kind} mouse`),
    );
    p.avm1.stageResized();
    assert.deepEqual(
      take(p),
      order.map((kind) => `${kind} resize`),
    );
  });
}

test("what a clip's place is read as is of the classes of the code that reads it", async () => {
  const p = await two(
    `is = function (o, name) { return o.__proto__ === S8.flash.geom[name].prototype ? 8 : o.__proto__ === S6.flash.geom[name].prototype ? 6 : "?"; };
     go = function (c, g) { S6 = g; c.scrollRect = new flash.geom.Rectangle(0, 0, 5, 5); var t = new S6.flash.geom.Transform(c);
       trace("" + is(c.transform, "Transform") + is(t, "Transform") + is(t.matrix, "Matrix") + is(t.colorTransform, "ColorTransform") + is(t.pixelBounds, "Rectangle"));
       trace("" + is(c.scrollRect, "Rectangle") + is(new S6.flash.display.BitmapData(2, 2).rectangle, "Rectangle"));
       trace("" + is(new S6.flash.geom.Rectangle(0, 0, 5, 5).union(new flash.geom.Rectangle(1, 1, 9, 9)), "Rectangle"));
     }; ${LOADS}`,
    { "child.swf": movie(`_level0.go(this, _global);`, 6) },
  );
  assert.deepEqual(take(p), ["86888", "88", "6"]);
});

test("natives of one set take the other's objects", async () => {
  const child = `var g = _global; x = new XML("<a><b/></a>"); s = new Sound(); d = new Date(0); _level0.go(this);`;
  const p = await two(
    `go = function (c) { S6 = c.g; var x = new XML("<z/>");
       x.appendChild(c.x.firstChild); trace(x + " " + of(x.lastChild, "XMLNode") + of(x.firstChild, "XMLNode") + of(XML.prototype.createElement.call(c.x, "q"), "XMLNode"));
       trace(Date.prototype.getTime.call(c.d) + " " + Sound.prototype.getVolume.call(c.s) + " " + TextField.prototype.getTextFormat.call(c.t));
     }; ${LOADS}`,
    { "child.swf": movie(child, 6) },
  );
  assert.deepEqual(take(p), ["<z /><a><b /></a> 688", "0 100 undefined"]);
});

test("what a native hands to a handler is of the native's set", async () => {
  const p = await two(
    `go = function (c, g) { S6 = g; Net = S6.NetConnection; Doc = S6.XML;
       nc = new Net(); nc.onStatus = function (info) { trace("status " + of(info, "Object")); }; nc.connect(null);
       own = new NetConnection(); own.onStatus = nc.onStatus; own.connect(null);
       x = new Doc(); x.onLoad = function () { trace("xml " + of(this.firstChild, "XMLNode") + (_global === S8)); }; x.load("a.xml");
     }; ${LOADS}`,
    {
      "child.swf": movie(`_level0.go(this, _global);`, 6),
      "a.xml": new TextEncoder().encode("<a/>"),
    },
  );
  await settle(p);
  assert.deepEqual(take(p), ["status 6", "status 8", "xml 6true"]);
});

test("the host gets the policy files that the SWFs of either set name", async () => {
  const names = `trace(System.security.loadPolicyFile(getSWFVersion() + ".xml"));`;
  const asked: string[] = [];
  const p = await playSwf(movie(`${names} ${LOADS}`, 8), {
    fetch: files({ "child.swf": movie(names, 6) }),
    loadPolicyFile: (url) => asked.push(url),
  });
  await settle(p);
  assert.deepEqual(take(p), ["true", "true"]);
  assert.deepEqual(asked, ["file:///t/8.xml", "file:///t/6.xml"]);
});

/** A host's storage, and what it keeps from one movie to the next. */
function storageOf(kept = new Map<string, Uint8Array>()) {
  return {
    kept,
    get: (key: string) => kept.get(key) ?? null,
    set: (key: string, value: Uint8Array) => void kept.set(key, value),
    remove: (key: string) => void kept.delete(key),
  };
}

/** What the SWF 8 `main` and the SWF 6 `child` it loads trace of the file "save" they both open, and then gone. */
async function saving(storage: ReturnType<typeof storageOf>, main = "", child = "") {
  const open = `so = SharedObject.getLocal("save", "/"); trace(so.data.name + " " + so.data.score);`;
  const p = await playSwf(movie(`${open} ${main} ${LOADS}`, 8), {
    storage,
    fetch: files({ "child.swf": movie(`${open} ${child}`, 6) }),
  });
  await settle(p);
  p.player.destroy();
  return take(p);
}

test("SWFs of both sets that save in one file keep each other's data", async () => {
  const flushed = storageOf();
  await saving(
    flushed,
    `onEnterFrame = function () { if (c.ready) { delete onEnterFrame; so.data.name = "Bo"; so.flush(); } };`,
    `so.data.score = 5; so.flush(); ready = 1;`,
  );
  assert.deepEqual(await saving(flushed), ["Bo 5", "Bo 5"]);

  // Nobody flushes: written as the movie closes.
  const closed = storageOf();
  await saving(closed, `so.data.name = "Bo";`, `so.data.score = 5;`);
  assert.deepEqual(await saving(closed), ["Bo 5", "Bo 5"]);

  // The one clears what the other wrote, and neither writes it back.
  await saving(closed, "", `so.clear();`);
  assert.deepEqual(closed.kept.size, 0);
});

test("a shared object is one for both sets, of the one that asks first", async () => {
  const child = `get = function (n) { return SharedObject.getLocal(n, "/"); };
    remote = function () { return SharedObject.getRemote("r", "rtmp://h/x", false); };
    one = get("one"); one.data.c = "c"; two = get("two"); two.data.c = "c"; own = SharedObject.getLocal("one");
    _level0.go(this, _global);`;
  const p = await two(
    `one = SharedObject.getLocal("one", "/"); one.data.m = "m";
     kinds = function (o) { return "" + of(o, "SharedObject") + of(o.data, "Object"); };
     go = function (c, g) { S6 = g;
       var two = SharedObject.getLocal("two", "/"); var six = S6.SharedObject.prototype;
       trace(kinds(one) + (one === c.one) + " " + kinds(two) + (two === c.two));
       trace(one.data.c + c.one.data.m + " " + (one.getSize() === six.getSize.call(one)) + " " + six.flush.call(one) + c.two.flush());
       two.clear(); trace("cleared " + c.two.data.c + " " + c.two.getSize());
       trace("own " + (SharedObject.getLocal("one") === c.own) + (c.own === c.one));
       var r = SharedObject.getRemote("r", "rtmp://h/x"); r.data.q = 1;
       trace("remote " + kinds(r) + (r === c.remote()) + c.remote().data.q
         + (r === SharedObject.getRemote("r", "rtmp://h/y")) + (r === SharedObject.getRemote("r", "rtmp://h/x", true)));
       S6.SharedObject.prototype.clear.call(r); trace("cleared " + r.data.q);
     }; ${LOADS}`,
    { "child.swf": movie(child, 6) },
  );
  assert.deepEqual(take(p), [
    "88true 66true",
    "cm true truetrue",
    "cleared undefined 0",
    "own falsefalse",
    "remote 88true1falsefalse",
    "cleared undefined",
  ]);
});

test("a save names the classes registered in the set whose method writes it, a class in the last alone", async () => {
  const p = await two(
    `K8 = function () {}; Object.registerClass("T8", K8); so = SharedObject.getLocal("one", "/");
     go = function (c, g) {
       sizes = function (o) { so.data.x = o; return so.getSize() + " " + g.SharedObject.prototype.getSize.call(so); };
       trace(sizes({})); trace(sizes(new K8())); trace(sizes(new c.K6()));
       Object.registerClass("LongName8", c.K6); trace(sizes(new c.K6()));
       g.Object.registerClass("VeryLongName6", K8); trace(sizes(new K8()));
     }; ${LOADS}`,
    {
      "child.swf": movie(
        `K6 = function () {}; Object.registerClass("Type6", K6); _level0.go(this, _global);`,
        6,
      ),
    },
  );
  const lines = take(p).map((line) => line.split(" ").map(Number));
  const plain = lines[0][0];
  assert.deepEqual(
    lines.map((sizes) => sizes.map((size) => size - plain)),
    [
      [0, 0],
      ["T8".length + 2, 0],
      [0, "Type6".length + 2],
      ["LongName8".length + 2, 0],
      [0, "VeryLongName6".length + 2],
    ],
  );
});

test("settings of the player are common to both sets, those of its own SWFs are not", async () => {
  const p = await two(
    `go = function (c, g) {
       var T8 = flash.text.TextRenderer; var T6 = g.flash.text.TextRenderer;
       trace(typeof System.useCodepage + g.System.useCodepage);
       System.useCodepage = "x"; trace(System.useCodepage + " " + g.System.useCodepage + " " + c.codepage());
       g.System.useCodepage = 0; trace(System.useCodepage);
       T8.displayMode = "lcd"; T8.maxLevel = 7; trace(T6.displayMode + T6.maxLevel);
       T6.displayMode = "crt"; T6.maxLevel = 3; trace(T8.displayMode + T8.maxLevel);
       trace("exact " + System.exactSettings + g.System.exactSettings);
       System.exactSettings = false; g.System.exactSettings = true; trace("exact " + System.exactSettings);
     }; ${LOADS}`,
    {
      "child.swf": movie(
        `codepage = function () { return System.useCodepage; }; _level0.go(this, _global);`,
        6,
      ),
    },
  );
  assert.deepEqual(take(p), [
    "booleanfalse",
    "true true true",
    "false",
    "lcd7",
    "crt3",
    "exact truefalse",
    "exact false",
  ]);
});
