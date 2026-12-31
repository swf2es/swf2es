// An AVM1 SWF as a Loader's content: when it comes, from a URL and from
// bytes, what its VM is given of the player's, what the pointer hits, and
// how it and the SWF that loaded it see each other's display list.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { cpuDrawer } from "../../../../packages/player/dist/cpu/index.js";
import type { Container, MovieClip } from "../../../../packages/player/dist/display/display.js";
import { pointerTarget } from "../../../../packages/player/dist/input/hit-test.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-avm1-loads/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

// An AVM1 SWF of version 8: a 10 by 10 square, two frames, and `extra` tags before them.
function avm1Swf(extra: Uint8Array[] = []): Uint8Array {
  const square = w.shape({
    id: 1,
    bounds: [0, 200, 0, 200],
    fills: [0xff0000],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [200, 0] },
          { line: [200, 200] },
          { line: [0, 200] },
          { line: [0, 0] },
        ],
      },
    ],
  });
  return w.swf({
    version: 8,
    width: 30,
    height: 20,
    frameRate: 12,
    frameCount: 2,
    tags: [
      ...extra,
      square,
      w.place({ depth: 1, character: 1 }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** A player of a bare AS3 root and a Loader on it, whose LoaderInfo's events are logged. */
async function avm1Loading(options: ConstructorParameters<typeof Scripting>[1] = {}) {
  const compile = compiler(out);
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
    ...options,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const root = compile(
    "Avm1Root",
    "package { import flash.display.Sprite; public class Avm1Root extends Sprite {} }",
  );
  const player = new Player(bare(root, 1, "Avm1Root"), scripting);
  await player.start();

  const rt = scripting.rt;
  const loader = rt.construct(rt.classNamed("flash.display::Loader")) as avm2.AsObject;
  rt.callProperty(player.root.object, rt.publicName("addChild"), loader);
  const info = rt.getProperty(loader, rt.publicName("contentLoaderInfo")) as avm2.AsObject;
  const events: string[] = [];
  info.$listeners = new Map(
    ["open", "progress", "init", "httpStatus", "complete", "ioError"].map((type) => [
      type,
      [
        {
          fn: {
            $f: (event: avm2.AsObject) => {
              const text = type === "ioError" ? rt.getProperty(event, rt.publicName("text")) : "";
              events.push(text ? `${type} ${text}` : type);
            },
          },
          capture: false,
          priority: 0,
        },
      ],
    ]),
  );
  const content = () => rt.getProperty(loader, rt.publicName("content")) as avm2.AsObject | null;
  const get = (name: string) => rt.getProperty(info, rt.publicName(name));
  const parameter = (name: string) =>
    rt.getProperty(get("parameters") as avm2.AsObject, rt.publicName(name));
  return { scripting, player, rt, loader, info, events, content, get, parameter };
}

test("an AVM1 SWF from a URL comes as an AS3 one's content does, its INIT and COMPLETE at the frame's end", {
  skip,
}, async () => {
  const avm1 = avm1Swf();
  const { scripting, player, rt, loader, events, content, get, parameter } = await avm1Loading({
    fetch: async () => ({ bytes: avm1, status: 200, headers: [] }),
  });
  scripting.loads.requestLoadUrl(loader, "avm1.swf?a=1");

  await scripting.settled();
  player.tick();
  assert.deepEqual(events, ["open", "progress", "progress", "init", "httpStatus", "complete"]);
  const movie = content() as avm2.AsObject;
  assert.equal(rt.traitsOf(movie).name, "flash.display::AVM1Movie");
  assert.deepEqual(
    ["actionScriptVersion", "swfVersion", "frameRate", "width", "height"].map(get),
    [2, 8, 12, 30, 20],
  );
  assert.equal(parameter("a"), "1");

  // Added in the frame's construct phase, as an AS3 SWF's root is (Ruffle),
  // it plays on from the next frame.
  const clip = movie.$display as MovieClip;
  assert.equal(clip.children.length, 1);
  const frames = [clip.currentFrame];
  for (let i = 0; i < 3; i++) {
    player.tick();
    frames.push(clip.currentFrame);
  }

  assert.deepEqual(frames, [1, 2, 1, 2]);
});

for (const bytes of [false, true]) {
  test(`an AVM1 SWF loaded from ${bytes ? "bytes" : "a URL"} draws through the AS3 player's current drawer`, {
    skip,
  }, async () => {
    const lines: string[] = [];
    const actions = script(
      `var d = this.createEmptyMovieClip("paint", 42);
d.beginFill(0x123456);
d.moveTo(0, 0); d.lineTo(8, 0); d.lineTo(8, 8); d.lineTo(0, 8); d.endFill();
function paintFrame() {
  var b = new flash.display.BitmapData(12, 12, true, 0);
  trace("draw " + b.draw(d) + " " + b.getPixel(3, 3) + " " + b.getPixel(10, 10));
}
paintFrame();
this.onEnterFrame = paintFrame;`,
      8,
    )(flashAssembler());
    const inner = avm1Swf([w.doAction([...actions.end().bytes()])]);
    const { scripting, player, loader } = await avm1Loading({
      print: (line) => lines.push(line),
      fetch: async () => ({ bytes: inner, status: 200, headers: [] }),
    });
    const drawer = cpuDrawer();
    try {
      if (bytes) {
        scripting.loads.requestLoad(loader, inner);
        player.tick(); // Attached now, before the host installs its renderer.
      } else {
        scripting.loads.requestLoadUrl(loader, "avm1.swf");
        await scripting.settled();
      }

      scripting.drawer = drawer;
      player.tick();
      assert.deepEqual(lines.splice(0), ["draw 0 1193046 0"]);

      scripting.drawer = null;
      player.tick();
      assert.deepEqual(lines, ["draw 0 0 0"]);
    } finally {
      player.destroy();
      drawer.destroy();
    }
  });

  test(`an AVM1 SWF loaded from ${bytes ? "bytes" : "a URL"} reads the outer player's Stage dimensions and capabilities without a main timeline's $version`, {
    skip,
  }, async () => {
    const lines: string[] = [];
    const actions = script(
      `trace(Stage.width + " " + Stage.height); trace(typeof $version); trace(typeof getVersion());
var c = System.capabilities;
trace(c.version + "|" + c.os + "|" + c.screenResolutionX + "|" + c.isDebugger);`,
      8,
    )(flashAssembler());
    const inner = avm1Swf([w.doAction([...actions.end().bytes()])]);
    const { scripting, player, loader } = await avm1Loading({
      print: (line) => lines.push(line),
      fetch: async () => ({ bytes: inner, status: 200, headers: [] }),
      platform: { version: "WIN 9,0,115,0", os: "Windows XP" },
      screenCapabilities: { screenResolutionX: 1024 },
    });
    if (bytes) {
      scripting.loads.requestLoad(loader, inner);
    } else {
      scripting.loads.requestLoadUrl(loader, "avm1.swf");
      await scripting.settled();
    }

    player.tick();
    if (bytes) {
      assert.deepEqual(lines, []);
      player.tick();
    }

    // The outer player's platform, screen and debugger, as AS3's Capabilities reports them.
    assert.deepEqual(lines, [
      `${player.width} ${player.height}`,
      "undefined",
      "undefined",
      `WIN 9,0,115,0|Windows XP|1024|${scripting.rt.debugger}`,
    ]);
    assert.notDeepEqual([player.width, player.height], [30, 20]);
    player.destroy();
  });
}

test("an AVM1 SWF AS3 loads resolves its loads and getURL's windows against the page's base, as Flash's plug-in did", {
  skip,
}, async () => {
  const asked: string[] = [];
  const opened: string[] = [];
  const actions = script(
    `createEmptyMovieClip("g", 1).loadMovie("grandchild.swf"); this.getURL("next.html", "_blank");`,
    8,
  )(flashAssembler());
  const inner = avm1Swf([w.doAction([...actions.end().bytes()])]);
  const { scripting, player, loader } = await avm1Loading({
    base: "http://example.test/page/index.html?id=1",
    fetch: async (request) => {
      asked.push(request.url);
      return request.url.endsWith("child.swf")
        ? { bytes: inner, status: 200, headers: [] }
        : { bytes: null, status: 404, headers: [] };
    },
    navigate: (request) => opened.push(request.url),
  });
  scripting.loads.requestLoadUrl(loader, "sub/child.swf");
  await scripting.settled();
  for (let i = 0; i < 3; i++) {
    player.tick();
    await scripting.settled();
  }

  // Each time its frame's actions ran.
  assert.deepEqual(
    [...new Set(asked)],
    ["http://example.test/page/sub/child.swf", "http://example.test/page/grandchild.swf"],
  );
  assert.deepEqual([...new Set(opened)], ["http://example.test/page/next.html"]);
  player.destroy();
});

test("an AVM1 SWF from bytes comes at the end of the frame, its context's parameters on it", {
  skip,
}, async () => {
  const { scripting, player, rt, loader, events, content, parameter } = await avm1Loading();
  scripting.loads.requestLoad(loader, avm1Swf(), undefined, new Map([["b", "2"]]));
  assert.deepEqual(events.splice(0), ["progress", "progress"]);
  assert.equal(content(), null);

  // Made in the call, a frame's end away: no settling needed.
  player.tick();
  assert.deepEqual(events, ["init", "complete"]);
  const movie = content() as avm2.AsObject;
  assert.equal(rt.traitsOf(movie).name, "flash.display::AVM1Movie");
  assert.equal(parameter("b"), "2");
  const clip = movie.$display as MovieClip;
  const frames = [clip.currentFrame];
  for (let i = 0; i < 3; i++) {
    player.tick();
    frames.push(clip.currentFrame);
  }

  assert.deepEqual(frames, [1, 1, 2, 1]);
});

test("an AVM1 SWF from bytes with an image comes once it is decoded, or ends in #2124", {
  skip,
}, async () => {
  // DefineBitsJPEG2 holding a PNG's signature, which the decoders below take as an image.
  const png = w.tag(
    21,
    Uint8Array.from([2, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    true,
  );
  const decoded = await avm1Loading({
    decodeImage: async () => ({ width: 1, height: 1, rgba: Uint8Array.from([0, 0, 255, 255]) }),
  });
  decoded.scripting.loads.requestLoad(decoded.loader, avm1Swf([png]));
  decoded.events.splice(0);
  decoded.player.tick();
  assert.deepEqual(decoded.events, []);
  await decoded.scripting.settled();
  decoded.player.tick();
  assert.deepEqual(decoded.events, ["init", "complete"]);
  assert.ok(decoded.content());

  const refused = await avm1Loading({ decodeImage: () => Promise.reject(new Error("no")) });
  refused.scripting.loads.requestLoad(refused.loader, avm1Swf([png]));
  refused.events.splice(0);
  await refused.scripting.settled();
  refused.player.tick();
  assert.deepEqual(refused.events, ["ioError Error #2124: Loaded file is an unknown type."]);
  assert.equal(refused.content(), null);
});

test("an AVM1 SWF from bytes closed or unloaded before the frame's end never comes", {
  skip,
}, async () => {
  const { scripting, player, rt, loader, events, content } = await avm1Loading();
  scripting.loads.requestLoad(loader, avm1Swf());
  rt.callProperty(loader, rt.publicName("close"));
  scripting.loads.requestLoad(loader, avm1Swf());
  rt.callProperty(loader, rt.publicName("unload"));
  events.splice(0);
  player.tick();
  assert.deepEqual(events, []);
  assert.equal(content(), null);
  assert.equal((loader.$display as Container).children.length, 0);
});

test("content unloaded, or its player destroyed, is told to the renderer, which keeps what it drew for others", {
  skip,
}, async () => {
  // A renderer that keeps what it drew of objects off the list for new objects of their characters
  // lets go of it at an unload, which it counts, or it would keep the SWF's characters.
  const { unloads } = await import("../../../../packages/player/dist/display/display.js");
  const { scripting, player, rt, loader, content } = await avm1Loading();
  scripting.loads.requestLoad(loader, avm1Swf());
  player.tick();
  assert.ok(content());
  const before = unloads.count;
  rt.callProperty(loader, rt.publicName("unload"));
  assert.equal(unloads.count, before + 1);
  // Nothing to let go of: not told.
  rt.callProperty(loader, rt.publicName("unload"));
  assert.equal(unloads.count, before + 1);
  player.destroy();
  assert.equal(unloads.count, before + 2);
});

test("the pointer over an AVM1 movie hits its Loader, the AVM1Movie being no InteractiveObject", {
  skip,
}, async () => {
  const { scripting, player, loader } = await avm1Loading();
  scripting.loads.requestLoad(loader, avm1Swf());
  player.tick();

  assert.equal(pointerTarget(player.stage, 5, 5, player.width, player.height), loader.$display);
  // Off the movie's artwork, the stage.
  assert.equal(pointerTarget(player.stage, 15, 15, player.width, player.height), player.stage);
});

// The names of an AVM1 movie an AS3 Loader holds, and its levels, as Flash
// Player 32's Windows debug projector traced scripts/LoadedAvm1Root.as over
// HOSTED_ROOT: its root is `_root`, never `_level0`, no `_levelN` names
// anything, loadMovieNum and a load into the root itself load nothing and
// the Loader keeps one child, while a MovieClipLoader's load into a clip
// comes, its `_root` the movie's; nor does anything load into the root,
// loadVariables or MovieClipLoader's, or unload it, but into its clips. The
// root's depth and the moves out of the Loader were traced so too, with the
// host at SWF 10 and at SWF 9.
const HOSTED_ROOT = `
function show(p) {
  trace(p + " this " + this + " | _root " + _root + " | _level0 " + _level0 + " | _level1 " + _level1 + " | _parent " + _parent);
  trace(p + " a " + a + " | " + a._target + " | " + targetPath(a) + " | " + a.b + " | " + a.b._target + " | " + targetPath(a.b));
  trace(p + " root " + this._target + " | " + targetPath(this) + " | " + eval("_level0") + " | " + eval("/a") + " | " + eval("_root.a") + " | " + _root["_level0"]);
}
var a = createEmptyMovieClip("a", 1);
a.createEmptyMovieClip("b", 1);
show("1");
trace("1 depth " + getDepth() + " " + a.getDepth());
loadMovieNum("level.swf", 1);
loadVariablesNum("vars.txt", 0);
loadVariablesNum("vars.txt", 1);
var mcl = new MovieClipLoader();
trace("1 loadClip " + mcl.loadClip("level.swf", 1) + " " + mcl.loadClip("level.swf", 0));
var c = createEmptyMovieClip("c", 2);
new MovieClipLoader().loadClip("child.swf", c);
this._name = "renamed";
var n = 0;
onEnterFrame = function () {
  n++;
  if (n == 2) {
    this.loadMovie("level.swf");
    this.loadVariables("vars.txt");
    c.loadVariables("vars.txt");
    unloadMovieNum(0);
    _root.unloadMovie();
    _root.loadMovie("");
  }
  if (n == 6) {
    show("6");
    trace("6 level " + _level1 + " " + typeof _level1 + " " + c.getBytesTotal() + " " + v + " " + c.v);
    var ref = a;
    a.removeMovieClip();
    var again = createEmptyMovieClip("a", 3);
    trace("6 ref " + ref + " " + (ref == again) + " " + ref._name);
    delete onEnterFrame;
  }
};`;

/** An AVM1 SWF of version 8 whose one frame runs `source`. */
function avm1Movie(source: string): Uint8Array {
  return w.swf({
    version: 8,
    width: 320,
    height: 240,
    frameCount: 1,
    tags: [
      w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** What scripts/LoadedAvm1Root.as and `root`, its movie, trace in 16 frames under a root of `version`. */
async function hostedRoot(
  version: number,
  root = HOSTED_ROOT,
  child = 'trace("child " + _root + " " + _parent);',
): Promise<string[]> {
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    url: "http://example.test/main.swf",
    // Slow to come, as from a network: settled() waits for the movie's own loads too.
    fetch: async ({ url }) => {
      await new Promise((done) => setTimeout(done, 20));
      if (url.endsWith("vars.txt")) {
        return { bytes: new TextEncoder().encode("v=hello"), status: 200, headers: [] };
      }

      const source = url.endsWith("root.swf")
        ? root
        : url.endsWith("child.swf")
          ? child
          : 'trace("level " + this);';
      return { bytes: avm1Movie(source), status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(
    bare(compiler(out)("LoadedAvm1Root"), 1, "LoadedAvm1Root", 320, 240, version),
    scripting,
  );
  try {
    await player.start();
    for (let i = 0; i < 16; i++) {
      await scripting.settled();
      player.tick();
    }

    return lines;
  } finally {
    player.destroy();
  }
}

test("a loaded AVM1 movie's root is _root, with no levels, as Flash names them", {
  skip,
}, async () => {
  assert.deepEqual(await hostedRoot(10), [
    "1 this _root | _root _root | _level0 undefined | _level1 undefined | _parent undefined",
    "1 a _root.a | /a | _root.a | _root.a.b | /a/b | _root.a.b",
    "1 root / | _root | undefined | _root.a | _root.a | undefined",
    // The Loader's depth, -0xf000, less AVM1's bias (also the corpus's mixed_avm/avm2_loads_avm1).
    "1 depth -77824 1",
    "1 loadClip false false",
    "child _root _root",
    "6 this _root | _root _root | _level0 undefined | _level1 undefined | _parent undefined",
    "6 a _root.a | /a | _root.a | _root.a.b | /a/b | _root.a.b",
    "6 root / | _root | undefined | _root.a | _root.a | undefined",
    "6 level undefined undefined 78 undefined hello",
    "6 ref _root.a true a",
    "as3:children 1 renamed",
    // A root of SWF 10 or later keeps the movie in its Loader, refused before the index is
    // looked at (also the corpus's mixed_avm/avm2_loads_avm1_v10).
    "as3:addChild error 2180, error 2180 1 1",
  ]);
});

test("a step _root of a path in a movie an AS3 Loader holds is the movie's root, whatever clip locks it", {
  skip,
}, async () => {
  // As Flash Player 32's projector traced it: `_root` alone, a `/` first and
  // what comes after a `this` are the locked root.
  const lines = await hostedRoot(
    10,
    `num = "real";
createEmptyMovieClip("c", 3);
c.w = "real";
c._x = 10;
createEmptyMovieClip("g", 5);
g.num = "lock";
g.createEmptyMovieClip("c", 3);
g.c.w = "lock";
g.c._x = 20;
g.createEmptyMovieClip("load", 1);
g._lockroot = true;
g.load.loadMovie("child.swf");`,
    `this.num = "own";
createEmptyMovieClip("b", 1);
b.num = "b";
function all(names) {
  var s = "";
  for (var i = 0; i < names.length; i++) {
    s += " " + eval(names[i]);
  }
  return s;
}
trace("root " + _root + " " + _root.num + " " + this._root.num + " " + b._root.num + all(["_root", "this._root", "b._root"]));
trace("dots" + all(["_root.num", "_root:num", "_root.c.w", "_root.c", "_root._root.num", "b._root.num", "_parent._root.num", "_root.g.load.b.num"]));
trace("slashes" + all(["_root/c:w", "_root/c", "../_root:num", "/_root:num"]));
trace("locked" + all(["/:num", "/c:w", "/c", "this._root.num", "this/_root:num", "this.b._root.num"]));
trace("found again " + eval(String(b) + ".num") + " " + eval(targetPath(b) + ".num") + " " + eval(b._target + ":num"));
trace("properties " + getProperty("_root.c", _x) + " " + getProperty("_root/c", _x) + " " + getProperty("/c", _x) + " " + getProperty("b._root", _x));
set("_root.set", "dots");
set("/:set", "slash");
trace("set " + eval("_root.set") + " " + _root.set);
tellTarget("_root.c") {
  told = w;
}
tellTarget("/c") {
  told = w;
}
trace("told " + eval("_root.c.told") + " " + _root.c.told);`,
  );
  assert.deepEqual(
    lines.filter((line) => !line.startsWith("as3:")),
    [
      "root _root.g lock lock lock _root.g _root.g _root.g",
      "dots real real real _root.c real real real b",
      "slashes real _root.c real real",
      "locked lock lock _root.g.c lock lock lock",
      "found again b b b",
      "properties 10 10 20 0",
      "set dots slash",
      "told real lock",
    ],
  );
});

test("a root of SWF 9 moves a loaded AVM1 movie out of its Loader", { skip }, async () => {
  // An index past the end is #2006 then (also the corpus's mixed_avm/avm2_loads_avm1_v9).
  assert.deepEqual((await hostedRoot(9)).slice(-1), ["as3:addChild error 2006, added 0 2"]);
});

test("an AVM1 child's capture ends at unload, before its final frame, independently of its siblings", {
  skip,
}, async (t) => {
  const signals: AbortSignal[] = [];
  let closed = 0;
  let reads = 0;
  const { scripting, player, rt, loader } = await avm1Loading({
    capture: {
      get cameras() {
        return reads ? [{ id: "fake", name: "Test" }] : [];
      },
      async prepare() {
        reads++;
        return true;
      },
      openCamera(_, __, events, signal) {
        signals.push(signal);
        events.state("granted");
        return {
          close() {
            closed++;
          },
          setMode() {},
        };
      },
    },
  });
  t.after(() => player.destroy());
  const sibling = rt.construct(rt.classNamed("flash.display::Loader"));
  rt.callProperty(player.root.object, rt.publicName("addChild"), sibling);
  const actions = script(
    `
    var cam = Camera.get();
    screen.attachVideo(cam);
    _root.onEnterFrame = function() { screen.attachVideo(cam); };
  `,
    8,
  )(flashAssembler());
  const inner = avm1Swf([
    w.videoStream(7, 10, 10),
    w.place({ character: 7, depth: 7, name: "screen" }),
    w.doAction([...actions.end().bytes()]),
  ]);
  scripting.loads.requestLoad(loader, inner);
  scripting.loads.requestLoad(sibling, inner);
  await scripting.settled();
  player.tick();
  player.tick();
  assert.equal(reads, 1);
  assert.equal(signals.length, 2);
  rt.callProperty(loader, rt.publicName("unload"));
  assert.equal(closed, 1);
  assert.equal(signals.filter((s) => s.aborted).length, 1);
  player.tick();
  assert.equal(signals.length, 2);
  assert.equal(closed, 1);
  scripting.lifecycle.stopAll(player.root);
  assert.equal(closed, 2);
  assert.equal(scripting.captureLifetime.signal.aborted, false);
});
