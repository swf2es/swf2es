// loadMovie and unloadMovie in node: a SWF loaded into a clip or a level
// plays its own actions with its own `_url` and `_root`, the clip keeps its
// place and name, and what it showed unloads; an image shows as a bitmap;
// an ActionScript 3 SWF plays with none of its code.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { ClipEvent } from "@swf2es/format";
import type { Avm1Options } from "../../../../packages/player/dist/avm1/options.js";
import {
  type FetchProgress,
  type FetchRequest,
  type FetchResult,
  platformCapabilities,
} from "../../../../packages/player/dist/hosts.js";
import { resolve } from "../../../../packages/player/dist/urls.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import * as w from "../../../swf-writer.ts";
import { actions, files, frames, movie, play, playSwf, take } from "./network.ts";

test("the main SWF's URL query and flashvars are its root's variables before its first frame, the flashvars' names winning", async () => {
  const played = await play(
    `trace(_root.q + "|" + _root.shared + "|" + lang + "|" + typeof _root.empty + "|" + typeof _root.n);`,
    {
      url: "http://example.test/t/test.swf?q=a+b&shared=query&empty#frag",
      parameters: { shared: "flashvars", lang: "en", n: "3" },
    },
  );

  assert.deepEqual(take(played), ["a b|flashvars|en|string|string"]);
});

test("loadMovie fills the clip between frames: it keeps its name and depth, its variables go, the query's come, and the SWF's actions run with its own _url", async () => {
  const asked: FetchRequest[] = [];
  const played = await play(
    `var mc = createEmptyMovieClip("holder", 5);
mc.v = 1;
mc.loadMovie("child.swf?q=a+b");
trace(mc.v + " " + mc._url);`,
    {
      url: "http://example.test/t/test.swf",
      fetch: files(
        {
          "child.swf": movie(
            `trace("child " + this + " " + _url + " " + _root + " " + this.getDepth() + " " + this.v + " " + this.q);`,
          ),
        },
        asked,
      ),
    },
  );

  assert.deepEqual(take(played), ["1 http://example.test/t/test.swf"]);
  assert.deepEqual(
    asked.map((r) => [r.url, r.purpose]),
    [["http://example.test/t/child.swf?q=a+b", "content"]],
  );
  await played.deliver();
  played.player.tick();
  assert.deepEqual(take(played), [
    "child _level0.holder http://example.test/t/child.swf?q=a+b _level0 5 undefined a b",
  ]);
});

test("a load into the reference of a removed clip goes into the clip at its path by now, or by loadVariables into the target, by loadClip nowhere", async () => {
  // Flash Player 32, SWF 8, over HTTP.
  const played = await play(
    `var into = createEmptyMovieClip("slot", 1); var dead = createEmptyMovieClip("gone", 2);
var told = createEmptyMovieClip("told", 3); var loader = new MovieClipLoader();
into.removeMovieClip(); dead.removeMovieClip(); told.removeMovieClip();
createEmptyMovieClip("slot", 4); createEmptyMovieClip("told", 5);
loadVariables("vars.txt", into); loadVariables("vars.txt", dead);
trace(loader.loadClip("child.swf", told) + " " + loader.loadClip("child.swf", dead));
this.onEnterFrame = function () { this.n++; if (this.n == 3) { trace(_root.slot.x + " " + _root.x); } };
this.n = 0;`,
    {
      url: "http://example.test/t/test.swf",
      fetch: files({
        "vars.txt": new TextEncoder().encode("x=5"),
        "child.swf": movie(`trace("child " + this);`, 8),
      }),
    },
  );

  for (let i = 0; i < 4; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played), ["true true", "child _level0.told", "5 5"]);
});

test("a clip that removed itself, or code whose target is no clip, unloads nothing by itself or the empty path, though its paths find others", async () => {
  // As Flash Player 32's projector traces it, the clip's handler made on its own timeline.
  const gone = `stop();
onEnterFrame = function () {
  removeMovieClip(this);
  unloadMovie(this);
  loadMovie("none.swf", this);
};`;
  const played = await play(
    `marker = "root";
_root.createEmptyMovieClip("a", 1).createEmptyMovieClip("kid", 1);
_root.createEmptyMovieClip("b", 2).createEmptyMovieClip("kid", 1);
_root.attachMovie("gone", "self", 3);
tellTarget("/nope") {
  unloadMovie("");
  unloadMovie("/a");
}
_root.createEmptyMovieClip("clock", 4);
clock.frames = 0;
clock.onEnterFrame = function () {
  this.frames++;
  if (this.frames == 3) {
    trace(_root.marker + " " + _root.a.kid + " " + _root.b.kid + " " + _root.self);
  }
};`,
    {},
    8,
    [w.sprite(5, 1, [actions(gone, 8), w.showFrame(), w.end()]), w.exportAssets([[5, "gone"]])],
  );
  for (let i = 0; i < 4; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played), ["root undefined _level0.b.kid undefined"]);
});

test("a loaded SWF's class keeps working after its clip is removed, its methods' calls returning", async () => {
  const played = await play(
    `var a = createEmptyMovieClip("a", 1);
a.loadMovie("lib.swf");
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  if (frames == 2) {
    a.removeMovieClip();
  }
  if (frames == 4) {
    var f = new _global.Foo(7);
    trace(f.twice() + " " + f.x);
    delete this.onEnterFrame;
  }
};`,
    {
      url: "http://example.test/t/test.swf",
      fetch: files({
        "lib.swf": movie(
          `if (!_global.Foo) {
  _global.Foo = function (x) { this.x = this.half(x * 2); };
  _global.Foo.prototype.half = function (n) { return n / 2; };
  _global.Foo.prototype.twice = function () { return this.half(this.x * 4); };
}`,
          9,
        ),
      }),
    },
    9,
  );

  for (let i = 0; i < 6; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played), ["14 7"]);
});

test("a loaded SWF's saved functions find its variables until the frame it is unloaded in ends, then none, and once its clip is gone those of what runs them", async () => {
  // As Flash Player 32's projector traces it: a clip whose method it is runs it on itself, and a
  // native, a getter's read, the focus's events or a timer on level 0.
  const played = await play(
    `marker = "root";
var holder = createEmptyMovieClip("holder", 1);
holder.loadMovie("child.swf");
var other = createEmptyMovieClip("other", 2);
other.marker = "other";
var frames = 0;
this.onEnterFrame = function () {
  if (_global.read == undefined) {
    return;
  }
  frames++;
  if (frames == 2) {
    holder.unloadMovie();
    holder.late = "late";
    trace("asked " + read() + " " + holder.late + " " + holder._totalframes);
  }
  if (frames == 3) {
    trace("unloaded " + read() + " " + holder.late + " " + holder._totalframes);
    holder.loadMovie("child.swf");
    holder.unloadMovie();
    holder.loadMovie("second.swf");
  }
  if (frames == 8) {
    trace("loaded again " + read() + " " + holder.second);
    holder.removeMovieClip();
    other.read = read;
    other.addProperty("got", read, null);
    trace("removed " + read() + " " + other.read() + " " + read.call(other) + " " + other.got);
    var plain = {read: read, toString: read};
    trace(plain.read() + " " + plain);
    createTextField("field", 3, 0, 0, 10, 10);
    other.focusEnabled = true;
    other.onSetFocus = focused;
    other.onKillFocus = focused;
    field.onSetFocus = focused;
    Selection.setFocus(other);
    Selection.setFocus(field);
    Selection.setFocus(null);
    other.told = told;
    _global.timer = setInterval(other, "told", 1);
    delete this.onEnterFrame;
  }
};`,
    {
      fetch: files({
        "child.swf": movie(`marker = "child";
_global.read = function () { return marker; };
_global.told = function () { trace("timer " + marker + " " + this); clearInterval(timer); };
_global.focused = function () { trace("focus " + marker + " " + this); };
this.onUnload = function () { trace("unload " + marker + " " + read()); };`),
        "second.swf": movie(`marker = "second"; second = true;`),
      }),
    },
  );

  for (let i = 0; i < 14; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played), [
    "asked child late 1",
    "unload child child",
    "unloaded undefined undefined 0",
    "loaded again second true",
    "removed root other root root",
    "root root",
    "focus root _level0.other",
    "focus root _level0.other",
    "focus root _level0.field",
    "timer root _level0.other",
  ]);
});

test("a load into a level makes it, its _root and _target its own, and unloading it empties it as the frame ends", async () => {
  const played = await play(
    `trace(typeof _level1);
var mcl = new MovieClipLoader();
trace(mcl.loadClip("child.swf", 1.9));
trace(typeof _level1);
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  if (frames == 1) { mcl.unloadClip(1); trace("unloading " + _level1); }
  if (frames == 3) { trace(_level1 + " " + _level1._framesloaded + " " + _level1._url); }
};`,
    {
      fetch: files({
        "child.swf":
          movie(`trace(this + " " + _root + " " + _target + " " + _parent + " " + _level0.getDepth() + " " + this.getDepth());
this.onUnload = function () { trace("unload " + this); };`),
      }),
    },
  );

  assert.deepEqual(take(played), ["undefined", "true", "movieclip"]);
  await played.deliver();
  played.player.tick();
  assert.deepEqual(take(played), [
    "_level1 _level1 / undefined -16384 -16383",
    "unloading _level1",
    "unload _level1",
  ]);
  await played.deliver();
  played.player.tick();
  played.player.tick();
  assert.deepEqual(take(played), ["_level1 0 "]);
});

test("a class registered by the main SWF and MovieClip.prototype's onConstruct are for a level's clips, not its root's nor a SWF 5's", async () => {
  // The level's SWF, of `version`: a clip of the class's symbol and one of another, placed and attached.
  const level = (version: number) =>
    w.swf({
      version,
      width: 10,
      height: 10,
      frameCount: 1,
      tags: [
        w.sprite(1, 1, [w.showFrame(), w.end()]),
        w.sprite(2, 1, [w.showFrame(), w.end()]),
        w.exportAssets([
          [1, "kid"],
          [2, "bare"],
        ]),
        w.place({ depth: 1, character: 1, name: "placed" }),
        w.place({ depth: 2, character: 2, name: "plain" }),
        w.doAction([
          ...script(
            `trace("frame 1 of " + this);
this.attachMovie("kid", "made", 1);
this.attachMovie("bare", "bared", 2);`,
            version,
          )(flashAssembler())
            .end()
            .bytes(),
        ]),
        w.showFrame(),
        w.end(),
      ],
    });
  const constructed = [
    "onConstruct _level1.placed",
    "constructor _level1.placed",
    "onConstruct _level1.plain",
    "frame 1 of _level1",
    "onConstruct _level1.made",
    "constructor _level1.made",
    "onConstruct _level1.bared",
  ];
  // The main SWF's version, the level's, and what Flash Player 32 traces.
  const flash: [number, number, string[]][] = [
    [8, 8, constructed],
    [6, 6, constructed],
    [8, 5, ["frame 1 of _level1"]],
    [6, 5, ["frame 1 of _level1"]],
    [5, 5, ["frame 1 of _level1"]],
  ];
  for (const [main, loaded, expected] of flash) {
    const played = await play(
      `function Kid() { trace("constructor " + this); }
Kid.prototype = new MovieClip();
Object.registerClass("kid", Kid);
MovieClip.prototype.onConstruct = function () { trace("onConstruct " + this); };
loadMovieNum("level.swf", 1);`,
      { fetch: files({ "level.swf": level(loaded) }) },
      main,
    );
    await played.deliver();
    played.player.tick();
    assert.deepEqual(take(played), expected, `SWF ${loaded} loaded by SWF ${main}`);
  }
});

test("a failed load, bytes that are no SWF, and an image leave the clip as Flash's states have them", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const played = await play(
    `createEmptyMovieClip("a", 1).loadMovie("missing.swf");
createEmptyMovieClip("b", 2).loadMovie("text.txt");
createEmptyMovieClip("c", 3).loadMovie("image.png");
this.onEnterFrame = function () {
  var names = ["a", "b", "c"];
  for (var n = 0; n < 3; n++) {
    var c = this[names[n]];
    trace(c._name + " " + c._framesloaded + " " + c._totalframes + " " + c.getBytesLoaded() + " " +
      c.getBytesTotal() + " " + c.getSWFVersion() + " " + c._width + "x" + c._height);
  }
  delete this.onEnterFrame;
};`,
    {
      fetch: files({ "text.txt": new TextEncoder().encode("not a movie"), "image.png": png }),
      decodeImage: async () => ({ width: 2, height: 3, rgba: new Uint8Array(24).fill(255) }),
    },
  );

  await played.deliver();
  played.player.tick();
  assert.deepEqual(take(played), ["a -1 0 0 -1 -1 0x0", "b -1 0 0 -1 -1 0x0", "c 1 1 8 8 -1 2x3"]);
});

test("a SWF 5's clip actions run on as SWF 4 code on a clip whose load failed, once its answer has come", async () => {
  // As Flash Player 32's projector runs them, a 404 coming 600 ms late: `this` and `_root` are
  // nothing to SWF 4 code, nor is `_currentframe`, and true is 1. A later SWF's find them, and so does a SWF 5's while
  // the answer is still to come, the clip on frame 0 by then too.
  for (const [version, failed] of [
    [5, "undefined undefined undefined 1"],
    [6, "movieclip movieclip number true"],
    [8, "movieclip movieclip number true"],
  ] as const) {
    const finds = `typeof this + " " + typeof _root + " " + typeof _currentframe + " " + (1 == 1)`;
    const handler = (source: string) => [
      ...script(source, version)(flashAssembler()).end().bytes(),
    ];
    let answer = (_: FetchResult) => {};
    const played = await play(
      `loadMovie("late.swf", "placed");`,
      {
        fetch: (request) =>
          request.url.endsWith("late.swf")
            ? new Promise((done) => {
                answer = done;
              })
            : files({ "vars.txt": new TextEncoder().encode("told=1") })(request),
      },
      version,
      [
        w.sprite(1, 1, [w.showFrame(), w.end()]),
        w.place({
          depth: 1,
          character: 1,
          name: "placed",
          clipActions: w.clipActions(version, [
            {
              events: ClipEvent.enterFrame,
              actions: handler(
                `trace(${finds}); if (getProperty("", 4) == 0) { loadVariables("vars.txt", "/placed"); }`,
              ),
            },
            { events: ClipEvent.data, actions: handler(`trace("data " + ${finds});`) },
          ]),
        }),
      ],
    );
    try {
      const frame = async () => {
        await played.deliver();
        played.player.tick();
        return take(played);
      };
      played.player.tick();
      assert.deepEqual(
        take(played),
        ["movieclip movieclip number true"],
        `SWF ${version}, waiting`,
      );
      answer({ bytes: null, status: 404, headers: [] });
      assert.deepEqual(
        await frame(),
        ["data movieclip movieclip number true", failed],
        `SWF ${version}, failed`,
      );
      assert.deepEqual(await frame(), [`data ${failed}`, failed], `SWF ${version}, after`);
    } finally {
      played.player.destroy();
    }
  }
});

test("a clip's _lockroot makes it the _root of the SWF loaded into it, and an ActionScript 3 SWF plays none of its code", async () => {
  const played = await play(
    `var a = createEmptyMovieClip("a", 1);
a._lockroot = "yes";
trace(a._lockroot);
a.loadMovie("child.swf");
createEmptyMovieClip("b", 2).loadMovie("as3.swf");`,
    {
      fetch: files({
        "child.swf": movie(`trace(_root + " " + this._lockroot + " " + _level0);`),
        "as3.swf": movie(`trace("as3 code ran");`, 10, true),
      }),
    },
  );

  assert.deepEqual(take(played), ["true"]);
  await played.deliver();
  played.player.tick();
  assert.deepEqual(take(played), ["_level0.a true _level0"]);
});

// What a lock on a clip does to `_root` and `_target`, from the SWF whose
// clip it is and whether a SWF was loaded into it, as Flash Player 32's
// projector traced it. The clip `g` is of the main SWF of version 8.
for (const [version, own] of [
  [6, "_level0.g /g/load/b/d /load"],
  [7, "_level0.g.load.b /g/load/b/d /load"],
  [8, "_level0.g.load.b /d /load"],
] as [number, string][]) {
  test(`SWF ${version}: _target is from the clip that locks the root, as _root is that clip`, async () => {
    const child = movie(
      `createEmptyMovieClip("b", 1);
b.createEmptyMovieClip("d", 1);
function show(p) { trace(p + " " + b.d._root + " " + b.d._target + " " + this._target); }
show("outside");
trace("found " + eval(b.d._target) + " " + _root._target);
b._lockroot = true;
show("its clip");
b._lockroot = false;
this._lockroot = true;
show("itself");`,
      version,
    );
    const played = await play(
      `createEmptyMovieClip("g", 5);
g.createEmptyMovieClip("load", 1);
g._lockroot = true;
g.load.loadMovie("child.swf");`,
      { fetch: files({ "child.swf": child }) },
    );
    await played.deliver();
    played.player.tick();

    assert.deepEqual(take(played), [
      "outside _level0.g /load/b/d /load",
      "found _level0.g.load.b.d /",
      `its clip ${own}`,
      "itself _level0.g.load /b/d /",
    ]);
  });
}

test("a load into one clip arrives without waiting for one into another whose answer has not come", async () => {
  const child = movie(`trace("fast ran");`);
  const played = await play(
    `createEmptyMovieClip("a", 1).loadMovie("slow.swf");
createEmptyMovieClip("b", 2).loadMovie("fast.swf");`,
    {
      // The slow file never answers.
      fetch: (request) =>
        request.url.endsWith("fast.swf")
          ? Promise.resolve({ bytes: child, status: 0, headers: [] })
          : new Promise(() => {}),
    },
  );

  for (let i = 0; i < 20; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  played.avm1.network();
  played.player.tick();
  assert.deepEqual(take(played), ["fast ran"]);
});

test("a SWF loaded into a level has the player's version, level 0's replacement afresh, as Flash's plug-in defines it", async () => {
  const played = await play(
    `$version = "changed";
var mcl = new MovieClipLoader();
mcl.loadClip("level.swf", 1);
createEmptyMovieClip("clip", 1).loadMovie("clip.swf");
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  if (frames == 2) { _level0.loadMovie("replacement.swf"); }
};`,
    {
      fetch: files({
        "level.swf": movie(`trace("level " + $version + " " + getVersion());`),
        "clip.swf": movie(`trace("clip " + $version + " " + getVersion());`),
        "replacement.swf": movie(`trace("replacement " + $version + " " + getVersion());`),
      }),
    },
  );

  for (let i = 0; i < 4; i++) {
    await played.deliver();
    played.player.tick();
  }

  const version = platformCapabilities().version;
  assert.deepEqual(take(played).sort(), [
    "clip undefined changed",
    `level ${version} ${version}`,
    `replacement ${version} ${version}`,
  ]);
});

test("relative loads resolve against base, the children's too, and what loads has as its _url the URL it came from", async () => {
  const asked: string[] = [];
  const child = (name: string) =>
    movie(`trace("${name} " + _url);
createEmptyMovieClip("g", 1).loadMovie("grandchild.swf");
createEmptyMovieClip("s", 2).loadMovie(_url.substring(0, _url.lastIndexOf("/") + 1) + "sibling.swf");`);
  const bytes: Record<string, Uint8Array> = {
    "/page/child.swf": child("child"),
    "/page/sub/child.swf": child("sub child"),
    "/page/grandchild.swf": movie(`trace("grandchild " + _url);`),
    "/page/sibling.swf": movie(`trace("sibling " + _url);`),
    "/page/sub/sibling.swf": movie(`trace("sub sibling " + _url);`),
  };
  const played = await play(
    `createEmptyMovieClip("a", 1).loadMovie("child.swf?q=1");
createEmptyMovieClip("b", 2).loadMovie("sub/child.swf");`,
    {
      url: "http://example.test/swf/main.swf",
      base: "http://example.test/page/index.html",
      fetch: async (request) => {
        const url = new URL(request.url);
        asked.push(url.pathname + url.search);
        const found = bytes[url.pathname];
        return found
          ? { bytes: found, status: 0, headers: [] }
          : { bytes: null, status: 404, headers: [] };
      },
    },
  );

  for (let i = 0; i < 4; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played).sort(), [
    "child http://example.test/page/child.swf?q=1",
    "grandchild http://example.test/page/grandchild.swf",
    "grandchild http://example.test/page/grandchild.swf",
    "sibling http://example.test/page/sibling.swf",
    "sub child http://example.test/page/sub/child.swf",
    "sub sibling http://example.test/page/sub/sibling.swf",
  ]);
  assert.deepEqual(asked.sort(), [
    "/page/child.swf?q=1",
    "/page/grandchild.swf",
    "/page/grandchild.swf",
    "/page/sibling.swf",
    "/page/sub/child.swf",
    "/page/sub/sibling.swf",
  ]);
});

test("a base's query and fragment are no directory: a relative URL replaces its path's last segment", () => {
  assert.equal(
    resolve("https://site.test/play.php?file=/games/a.swf", "child.swf"),
    "https://site.test/child.swf",
  );
  assert.equal(
    resolve("https://site.test/app/#/game/5", "child.swf"),
    "https://site.test/app/child.swf",
  );
  assert.equal(
    resolve("https://site.test/app/?a=1#b/c", "/root.swf"),
    "https://site.test/root.swf",
  );
  assert.equal(resolve("file:///test.swf", "sub/child.swf"), "file:///sub/child.swf");
});

test("a relative URL resolves as a browser resolves it, its characters as they are", () => {
  const base = "http://h.test/p/q/play.php?a=1#top";
  // As new URL(url, base) has them, which getURL's windows take.
  for (const [url, resolved] of [
    ["../c.swf", "http://h.test/p/c.swf"],
    ["../../../c.swf", "http://h.test/c.swf"],
    ["./x/./c.swf", "http://h.test/p/q/x/c.swf"],
    ["x/..", "http://h.test/p/q/"],
    ["//cdn.test/c.swf", "http://cdn.test/c.swf"],
    ["?q=1", "http://h.test/p/q/play.php?q=1"],
    ["#h", "http://h.test/p/q/play.php?a=1#h"],
    ["/r/../c.swf?x=../y", "http://h.test/c.swf?x=../y"],
  ]) {
    assert.equal(resolve(base, url), new URL(url, base).href, url);
    assert.equal(resolve(base, url), resolved, url);
  }

  assert.equal(resolve("http://h.test", "c.swf"), "http://h.test/c.swf");
  assert.equal(resolve("app:/sub/main.swf", "../c.swf"), "app:/c.swf");
  // Its characters left as they are, as before, for the fetch to encode.
  assert.equal(resolve("http://h.test/p/", "a b.swf"), "http://h.test/p/a b.swf");
});

test("a clip placed hidden or with an opaque background is so where the main SWF is of version 11 or later, whatever its own SWF's", async () => {
  // Flash Player 32's projector, the SWFs beside each other.
  const placed = [
    w.sprite(2, 1, [w.showFrame(), w.end()]),
    w.place({ depth: 1, character: 2, name: "a", opaqueBackground: 0xff00ff00 }),
    w.place({ depth: 2, character: 2, name: "b", visible: false }),
  ];
  for (const [root, seen] of [
    [10, ["undefined undefined undefined", "true true true"]],
    [11, ["65280 65280 65280", "false false false"]],
  ] as const) {
    const played = await play(
      `createEmptyMovieClip("h8", 5).loadMovie("8.swf");
createEmptyMovieClip("h11", 6).loadMovie("11.swf");
var n = 0;
_root.onEnterFrame = function() {
  n++;
  if (n == 3) {
    trace(a.opaqueBackground + " " + h8.a.opaqueBackground + " " + h11.a.opaqueBackground);
    trace(b._visible + " " + h8.b._visible + " " + h11.b._visible);
  }
};`,
      { fetch: files({ "8.swf": frames(8, [placed]), "11.swf": frames(11, [placed]) }) },
      root,
      placed,
    );
    for (let i = 0; i < 4; i++) {
      await played.deliver();
      played.player.tick();
    }

    assert.deepEqual(take(played), seen, `under a root of version ${root}`);
  }
});

test("getURL opens what the movie's base names, as its loads load it", async () => {
  const g = globalThis as { open?: unknown; document?: unknown };
  const opened: string[] = [];
  g.open = (url: string) => opened.push(url);
  g.document = {};
  try {
    const played = await play(`this.getURL("next.html?a=1", "_blank");`, {
      url: "http://example.test/swf/main.swf",
      base: "http://example.test/page/index.php?id=2#top",
    });
    played.player.tick();
    assert.deepEqual(opened, ["http://example.test/page/next.html?a=1"]);
  } finally {
    delete g.open;
    delete g.document;
  }
});

test("a MovieClipLoader's load is told a piece at a time where the host tells it as it comes, its target's bytes with it", async () => {
  const child = movie(`trace("child");`);
  // The head, then three pieces, then the end: one a frame.
  const steps: (() => void)[] = [];
  const played = await play(
    `var mcl = new MovieClipLoader();
var l = {};
l.onLoadStart = function (t) { trace("start " + t.getBytesLoaded() + " " + t.getBytesTotal()); };
l.onLoadProgress = function (t, a, b) {
  var p = mcl.getProgress(t);
  trace("progress " + a + " " + b + " " + t.getBytesLoaded() + " " + t.getBytesTotal() + " " + p.bytesLoaded + " " + p.bytesTotal);
};
l.onLoadComplete = function (t, s) { trace("complete " + s); };
l.onLoadInit = function (t) { trace("init"); };
mcl.addListener(l);
mcl.loadClip("child.swf", createEmptyMovieClip("c", 1));`,
    {
      url: "http://example.test/t/test.swf",
      fetch: (_request, _signal, progress) =>
        new Promise((done) => {
          const head = { status: 200, headers: [] };
          const third = Math.ceil(child.length / 3);
          steps.push(() => progress?.open(head, 0));
          for (let at = 0; at < child.length; at += third) {
            const piece = child.slice(at, at + third);
            steps.push(() => progress?.data(piece));
          }

          steps.push(() => done({ ...head, bytes: child }));
        }),
    },
  );
  take(played);
  const frames: string[][] = [];
  for (let i = 0; i < 7; i++) {
    steps.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    played.avm1.network();
    played.player.tick();
    frames.push(take(played));
  }

  // Its length is its header's, from the first piece on, and -1 before that, as Flash's (Flash
  // Player 32 and adl, from a server sending the head, then a piece every 150 ms).
  const n = child.length;
  const third = Math.ceil(n / 3);
  // Each piece is told the frame after it comes.
  assert.deepEqual(frames, [
    ["start 0 -1"],
    [`progress ${third} ${n} ${third} ${n} ${third} ${n}`],
    [`progress ${2 * third} ${n} ${2 * third} ${n} ${2 * third} ${n}`],
    // The end is told with the movie there, and not before.
    [],
    [`progress ${n} ${n} ${n} ${n} ${n} ${n}`, "complete 200", "child", "init"],
    [],
    [],
  ]);
});

/** `swf` as a server sends it compressed. */
function compressed(swf: Uint8Array): Uint8Array {
  const out = new Uint8Array([
    ...swf.subarray(0, 8),
    ...deflateSync(swf.subarray(8), { level: 0 }),
  ]);
  out[0] = 0x43;
  return out;
}

test("a loading clip never has all its bytes before all its frames, however long its movie takes to read", async () => {
  // What Flash Player 32's projector gives over HTTP, a server sending a movie 120 KB at a time:
  // a clip of all its bytes has all its frames, compressed or not, its length told or not. A game
  // that went on by the bytes alone loaded nothing into the clips of the movie.
  const child = movie(`var text = "${"a movie of some length ".repeat(4)}";`);
  const n = child.length;
  const zipped = compressed(child);
  assert.ok(zipped.length > n);
  const plain = Math.ceil(n / 4);
  const zip = Math.ceil(zipped.length / 4);
  // A length told too short, which the third piece passes: what is told never goes back.
  const short = Math.floor(2.2 * zip);
  const inAll = (loaded: number, told: number) => Math.floor((loaded / told) * n);
  for (const [name, sent, told, coming] of [
    ["plain", child, n, [plain, 2 * plain, 3 * plain]],
    ["plain, no length", child, 0, [plain, 2 * plain, 3 * plain]],
    [
      "compressed",
      zipped,
      zipped.length,
      [1, 2, 3].map((pieces) => inAll(pieces * zip, zipped.length)),
    ],
    ["compressed, no length", zipped, 0, [zip, 2 * zip, 3 * zip]],
    [
      "compressed, too short a length",
      zipped,
      short,
      [inAll(zip, short), inAll(2 * zip, short), inAll(2 * zip, short)],
    ],
  ] as const) {
    const steps: (() => void)[] = [];
    const played = await play(
      `this.createEmptyMovieClip("c", 1);
loadMovie("child.swf", "c");
this.onEnterFrame = function () {
  var a = c.getBytesLoaded(), b = c.getBytesTotal();
  trace(a + " " + b + " " + (a >= b && b > 0 ? "all" : "") + (c._framesloaded >= c._totalframes ? "there" : ""));
};`,
      {
        url: "http://example.test/t/test.swf",
        fetch: (_request, _signal, progress) =>
          new Promise((done) => {
            const head = { status: 200, headers: [] };
            const quarter = Math.ceil(sent.length / 4);
            steps.push(() => progress?.open(head, told));
            for (let at = 0; at < sent.length; at += quarter) {
              const piece = sent.slice(at, at + quarter);
              steps.push(() => progress?.data(piece));
            }

            // Its images take frames to decode, all of its bytes there.
            steps.push(
              () => {},
              () => {},
              () => done({ ...head, bytes: sent }),
            );
          }),
      },
    );
    take(played);
    const lines: string[] = [];
    for (let i = 0; i < 10; i++) {
      steps.shift()?.();
      await new Promise((next) => setTimeout(next, 0));
      played.avm1.network();
      played.player.tick();
      lines.push(...take(played));
    }

    const [a, b, c] = coming.map((loaded) => `${loaded} ${n} `);
    const there = `${n} ${n} allthere`;
    assert.deepEqual(lines, ["0 -1 ", a, b, c, c, c, c, there, there, there], name);
  }
});

test("an image whose length is not told has -1 bytes in all until it is there", async () => {
  // Flash Player 32's projector, over HTTP; getProgress gives 0 in all then.
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const steps: (() => void)[] = [];
  const played = await play(
    `this.createEmptyMovieClip("c", 1);
loadMovie("image.png", "c");
var mcl = new MovieClipLoader();
this.onEnterFrame = function () {
  var p = mcl.getProgress(c);
  trace(c.getBytesLoaded() + " " + c.getBytesTotal() + ", " + p.bytesLoaded + " " + p.bytesTotal);
};`,
    {
      url: "http://example.test/t/test.swf",
      fetch: (_request, _signal, progress) =>
        new Promise((done) => {
          const head = { status: 200, headers: [] };
          steps.push(
            () => progress?.open(head, 0),
            () => progress?.data(png.slice(0, 5)),
            () => done({ ...head, bytes: png }),
          );
        }),
    },
  );
  take(played);
  const lines: string[] = [];
  for (let i = 0; i < 4; i++) {
    steps.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    played.avm1.network();
    played.player.tick();
    lines.push(...take(played));
  }

  assert.deepEqual(lines, ["0 -1, 0 0", "5 -1, 5 0", "8 8, 8 8", "8 8, 8 8"]);
});

test("a LoadVars' bytes are its latest load's as they come, an earlier one's answer heard no more", async () => {
  const steps: (() => void)[] = [];
  const played = await play(
    `var v = new LoadVars();
v.load("a.txt");
v.load("b.txt");
var last = "";
this.onEnterFrame = function () {
  var now = v.getBytesLoaded() + " " + v.getBytesTotal();
  if (now != last) { trace(now); last = now; }
};`,
    {
      url: "http://example.test/t/test.swf",
      // a.txt, 300 bytes, comes a piece at a time and never ends; b.txt, 30, after it.
      fetch: (request, _signal, progress) =>
        new Promise((done) => {
          const a = request.url.endsWith("a.txt");
          const body = new Uint8Array(a ? 300 : 30).fill(65);
          const head = { status: 200, headers: [] };
          steps.push(() => progress?.open(head, body.length));
          for (let at = 0; at < body.length; at += body.length / 3) {
            const piece = body.slice(at, at + body.length / 3);
            steps.push(() => progress?.data(piece));
          }

          if (!a) {
            steps.push(() => done({ ...head, bytes: body }));
          }
        }),
    },
  );
  take(played);
  const lines: string[] = [];
  for (let i = 0; i < 12; i++) {
    steps.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    played.avm1.network();
    played.player.tick();
    lines.push(...take(played));
  }

  assert.deepEqual(lines, ["0 undefined", "0 30", "10 30", "20 30", "30 30"]);
});

test("a LoadVars' total is unknown once more comes than its headers told, and all that came at the end", async () => {
  const steps: (() => void)[] = [];
  const played = await play(
    `var v = new LoadVars();
v.onData = function (s) { trace("data " + v.getBytesLoaded() + " " + v.getBytesTotal()); };
v.load("a.txt");
var last = "";
this.onEnterFrame = function () {
  var now = v.getBytesLoaded() + " " + v.getBytesTotal();
  if (now != last) { trace(now); last = now; }
};`,
    {
      url: "http://example.test/t/test.swf",
      // 30 bytes, though its headers tell 10.
      fetch: (_request, _signal, progress) =>
        new Promise((done) => {
          const body = new Uint8Array(30).fill(65);
          const head = { status: 200, headers: [] };
          steps.push(() => progress?.open(head, 10));
          for (let at = 0; at < 30; at += 10) {
            const piece = body.slice(at, at + 10);
            steps.push(() => progress?.data(piece));
          }

          steps.push(() => done({ ...head, bytes: body }));
        }),
    },
  );
  take(played);
  const lines: string[] = [];
  for (let i = 0; i < 7; i++) {
    steps.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    played.avm1.network();
    played.player.tick();
    lines.push(...take(played));
  }

  assert.deepEqual(lines, ["0 10", "10 10", "20 0", "30 0", "data 30 30", "30 30"]);
});

test("what scripts unloaded goes with the pointer's next button event; a key's, a field's and a listener's alone wait for the frame's end", async () => {
  // As Flash Player 32's projector traces it, at a frame a second and the input between two.
  const played = await play(
    `var n = 0;
ask = function (name) {
  n++;
  var clip = createEmptyMovieClip(name + n, 100 + n);
  clip.onUnload = function () { trace("unload " + name); };
  clip.unloadMovie();
};
var square = function (name, x) {
  var clip = createEmptyMovieClip(name, 1 + x);
  clip.beginFill(0);
  clip.lineTo(9, 0);
  clip.lineTo(9, 9);
  clip.lineTo(0, 9);
  clip._x = x;
  return clip;
};
var asks = square("asks", 0);
asks.onPress = function () { ask("press"); };
asks.onRelease = function () { ask("release"); };
square("idle", 10).onRollOver = function () { trace("over"); };
createTextField("field", 60, 20, 0, 9, 9);
field.type = "input";
field.onSetFocus = function () { ask("focus"); };
Mouse.addListener({onMouseDown: function () { ask("listener"); }});
keyed.tabEnabled = false;
stop();`,
    {},
    8,
    [
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.place({
        depth: 1,
        character: 1,
        name: "keyed",
        clipActions: w.clipActions(8, [
          {
            events: 1 << 17,
            key: 97,
            actions: [...script(`_root.ask("key");`, 8)(flashAssembler()).end().bytes()],
          },
        ]),
      }),
    ],
  );
  const { player } = played;
  const pointer = player.pointer;
  const keyboard = player.keyboard;
  assert.ok(pointer && keyboard);
  player.tick();
  const press = (x: number) => {
    pointer.handle("move", { x, y: 5 });
    take(played);
    pointer.handle("down", { x, y: 5, button: 0 });
    const down = take(played);
    pointer.handle("up", { x, y: 5, button: 0 });
    const up = take(played);
    player.tick();
    return [down, up, take(played)];
  };

  assert.deepEqual(press(5), [["unload listener", "unload press"], ["unload release"], []]);
  assert.deepEqual(press(15), [["unload listener"], [], []], "a clip of no onPress");
  assert.deepEqual(press(25), [[], [], ["unload listener", "unload focus"]], "a field");
  assert.deepEqual(press(35), [[], [], ["unload listener"]], "nothing");

  keyboard.handle("down", { keyCode: 65, charCode: 97 });
  assert.deepEqual(take(played), []);
  player.tick();
  assert.deepEqual(take(played), ["unload key"]);

  // Tab's focus on the first in the order, and Enter's press of it.
  keyboard.handle("down", { keyCode: 9, charCode: 9 });
  keyboard.handle("down", { keyCode: 13, charCode: 13 });
  assert.deepEqual(take(played), []);
  player.tick();
  assert.deepEqual(take(played), ["unload press", "unload release"]);
});

test("a clip a script never got but as a load's or the wheel's argument keeps the path it had then for its references", async () => {
  // As Flash Player 32's projector traces it, for a load that no listener hears too.
  const played = await play(
    `duplicateMovieClip("source", "told", 1);
duplicateMovieClip("source", "untold", 2);
duplicateMovieClip("source", "wheeled", 3);
duplicateMovieClip("source", "unseen", 4);
var saved = {};
var loader = new MovieClipLoader();
loader.addListener({onLoadInit: function (clip) { saved.told = clip; }});
loader.loadClip("child.swf", "_level0.told");
loadMovie("child.swf", "_level0.untold");
setProperty("wheeled", 0, 20);
Mouse.addListener({onMouseWheel: function (delta, clip) { saved.wheeled = clip; }});
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  if (frames == 3) {
    setProperty("told", 13, "told2");
    setProperty("untold", 13, "untold2");
    setProperty("wheeled", 13, "wheeled2");
    setProperty("unseen", 13, "unseen2");
    saved.untold = untold2;
    saved.unseen = unseen2;
  }
  if (frames == 4) {
    var names = ["told", "untold", "wheeled", "unseen"];
    for (var i = 0; i < 4; i++) {
      removeMovieClip(names[i] + "2");
      createEmptyMovieClip(names[i], 10 + i);
      createEmptyMovieClip(names[i] + "2", 20 + i);
      trace(saved[names[i]]);
    }
  }
};`,
    { fetch: files({ "child.swf": movie("stop();") }) },
    8,
    [
      w.shape({
        id: 1,
        bounds: [0, 100, 0, 100],
        fills: [0],
        paths: [
          {
            fill1: 1,
            commands: [
              { move: [0, 0] },
              { line: [100, 0] },
              { line: [100, 100] },
              { line: [0, 100] },
              { line: [0, 0] },
            ],
          },
        ],
      }),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 2, name: "source" }),
    ],
  );

  await played.deliver();
  played.player.tick();
  assert.equal(played.player.pointer?.wheel({ x: 22, y: 2 }, 3), true);
  for (let i = 0; i < 4; i++) {
    played.player.tick();
  }

  assert.deepEqual(take(played), [
    "_level0.told",
    "_level0.untold",
    "_level0.wheeled",
    "_level0.unseen2",
  ]);
});

test("a load goes into what is at its clip's path as its answer comes, a clip made there since too, and nowhere if none was there as its actions ended", async () => {
  // As Flash Player 32's projector traces it, the answers 300 ms late.
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const served = files({
    "child.swf": movie(`marker = "child"; stop();`),
    "vars.txt": new TextEncoder().encode("marker=vars"),
  });
  const played = await play(
    `var heard = 0;
var loader = new MovieClipLoader();
loader.addListener({onLoadStart: function () { heard++; }});
var make = function (name, depth) {
  createEmptyMovieClip(name, depth).onUnload = function () { };
};
var names = ["again", "later", "taken", "renamed", "lost", "told", "untold"];
for (var i = 0; i < names.length; i++) {
  make(names[i], i + 1);
}
var frames = 0;
this.onEnterFrame = function () {
  frames++;
  if (frames == 2) {
    again.removeMovieClip();
    make("again", 11);
    loader.loadClip("child.swf?ms=300", again);
    later.loadMovie("child.swf?ms=300");
    taken.loadMovie("child.swf?ms=300");
    loader.loadClip("child.swf?ms=300", renamed);
    lost.loadMovie("child.swf?ms=300");
    lost.removeMovieClip();
    told.loadVariables("vars.txt?ms=300");
    untold.loadVariables("vars.txt?ms=300");
    untold.removeMovieClip();
  }
  if (frames == 3) {
    later.removeMovieClip();
    make("later", 12);
    taken._name = "taken2";
    make("taken", 13);
    renamed._name = "renamed2";
    told.removeMovieClip();
    make("told", 14);
  }
  if (frames == 4) {
    make("lost", 15);
    make("untold", 16);
  }
  if (frames == 20) {
    names.push("taken2", "renamed2");
    for (var i = 0; i < names.length; i++) {
      var clip = _root[names[i]];
      trace(names[i] + " " + clip.getDepth() + " " + clip.marker);
    }
    trace(heard);
  }
};`,
    {
      fetch: async (request) => {
        await answered;
        return served(request);
      },
    },
  );
  for (let i = 0; i < 5; i++) {
    played.player.tick();
  }

  answer();
  await played.deliver();
  for (let i = 5; i < 20; i++) {
    played.player.tick();
  }

  assert.deepEqual(take(played), [
    "again 11 child",
    "later 12 child",
    "taken 13 child",
    "renamed undefined undefined",
    "lost 15 undefined",
    "told 14 vars",
    "untold 16 undefined",
    "taken2 3 undefined",
    "renamed2 4 undefined",
    "1",
  ]);
});

/** `source` played with a clip `placed` of two frames and a child, and a `tick` of its own each frame. */
function waiting(source: string, version: number, fetch: Avm1Options["fetch"]) {
  const code = (actions: string) => [...script(actions, version)(flashAssembler()).end().bytes()];

  return play(source, { url: "http://example.test/main.swf", fetch }, version, [
    w.sprite(1, 1, [w.showFrame(), w.end()]),
    w.sprite(2, 2, [
      w.place({ depth: 1, character: 1, name: "inner" }),
      w.doAction(code("stop();")),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ]),
    w.place({
      depth: 1,
      character: 2,
      name: "placed",
      clipActions: w.clipActions(version, [
        { events: ClipEvent.enterFrame, actions: code(`_root.entered = _currentframe;`) },
        { events: ClipEvent.unload, actions: code(`trace("unload " + _root.n);`) },
      ]),
    }),
    w.place({
      depth: 2,
      character: 1,
      name: "driver",
      clipActions: w.clipActions(version, [
        { events: ClipEvent.enterFrame, actions: code(`_root.tick();`) },
      ]),
    }),
  ]);
}

test("a clip shows nothing from the end of the frame that loads into it, waits as an unloaded one, and is the load's once its answer begins", async () => {
  // As Flash Player 32's projector traces it of SWF 5 to 10, from a server that sends the head
  // 120 ms late and the body as late again.
  for (const version of [5, 6, 8, 9]) {
    const child = movie(`mine = "child"; stop();`, version);
    const head = { status: 200, headers: [] };
    let progress: FetchProgress | undefined;
    let answer = (_: FetchResult) => {};
    const played = await waiting(
      `n = 0;
state = function (c) {
  return c._currentframe + "/" + c._totalframes + " " + c._framesloaded + ", " +
    (c.getBytesTotal() > 0 ? "all" : c.getBytesLoaded() + "/" + c.getBytesTotal()) + ", " +
    typeof (c.inner) + ", " + (c.mine == undefined ? "-" : c.mine) + ", " +
    (c.late == undefined ? "-" : c.late) + ", " + c._url.split("/").pop() + ", " + c._x;
};
tick = function () {
  n++;
  if (n == 2) {
    placed.mine = "main";
    placed._x = 7;
    loadMovie("child.swf", "placed");
    trace("asked " + state(placed));
  }
  if (n == 4 || n == 7) {
    trace("waits " + state(placed) + ", " + entered);
    placed.late = "late" + n;
  }
  if (n == 11) {
    trace("ends " + state(placed) + ", " + entered);
  }
};`,
      version,
      (_request, _signal, heard) => {
        progress = heard;
        return new Promise((done) => {
          answer = done;
        });
      },
    );
    const told: string[][] = [];
    for (let i = 1; i <= 11; i++) {
      if (i === 6) {
        progress?.open(head, child.length);
      } else if (i === 9) {
        answer({ ...head, bytes: child });
        await played.deliver();
      }

      await new Promise((next) => setTimeout(next, 0));
      played.player.tick();
      told.push(take(played));
    }

    assert.deepEqual(
      told,
      [
        [],
        ["asked 1/2 2, all, movieclip, main, -, main.swf, 7", "unload 2"],
        [],
        ["waits 0/0 0, 0/0, undefined, -, -, main.swf, 7, 0"],
        [],
        ["unload 5"],
        ["waits 0/0 -1, 0/-1, undefined, -, -, child.swf, 7, 0"],
        [],
        [],
        [],
        ["ends 1/1 1, all, undefined, child, late7, child.swf, 7, 1"],
      ],
      `SWF ${version}`,
    );
    played.player.destroy();
  }
});

test("each load and unload asked of a clip unloads it as the frame's actions end, a level only as the answer begins", async () => {
  // As Flash Player 32's projector traces it, the answers 300 ms late. Its trace goes on as those
  // of all three loads come, where here a later load or unload has replaced the first one.
  const answers: (() => void)[] = [];
  const child = movie(`if (!this.ran) { ran = true; trace(this + " runs"); } stop();`);
  const played = await waiting(
    `n = 0;
loadMovieNum("child.swf?now", 1);
tick = function () {
  n++;
  if (n == 3) {
    _level1.mine = "level";
    loadMovieNum("child.swf", 1);
    placed.loadMovie("child.swf");
    placed.unloadMovie();
    placed.unloadMovie();
    placed.loadMovie("child.swf");
    trace("asked " + placed._totalframes);
  }
  if (n == 5) {
    trace("waits " + placed._totalframes + " " + _level1._totalframes + " " + _level1.mine);
    placed.loadMovie("child.swf");
  }
  if (n == 7) {
    trace("came " + placed._totalframes + " " + _level1._totalframes + " " + _level1.mine);
  }
};`,
    8,
    (request) =>
      new Promise((done) => {
        const answer = () => done({ status: 200, headers: [], bytes: child });
        if (request.url.endsWith("now")) {
          answer();
        } else {
          answers.push(answer);
        }
      }),
  );
  await played.deliver();
  for (let i = 1; i <= 7; i++) {
    if (i === 6) {
      for (const answer of answers) {
        answer();
      }

      await played.deliver();
    }

    played.player.tick();
  }

  assert.deepEqual(take(played), [
    "_level1 runs",
    "asked 2",
    "unload 3",
    "unload 3",
    "unload 3",
    "unload 3",
    "waits 0 1 level",
    "unload 5",
    "unload 5",
    "_level0.placed runs",
    "_level1 runs",
    "came 1 1 undefined",
  ]);
});

test("a clip that waits for a load, or is unloaded, takes what its parent's SWF attaches until the answer begins, and has no frame to go to", async () => {
  // As Flash Player 32's projector traces it of SWF 6 and 8, the answer 250 ms late.
  for (const version of [6, 8]) {
    const child = movie(`stop();`, version);
    let answer = (_: FetchResult) => {};
    const played = await play(
      `createEmptyMovieClip("waits", 1).loadMovie("child.swf");
createEmptyMovieClip("empty", 2).unloadMovie();
createEmptyMovieClip("failed", 3).loadMovie("missing.swf");
show = function (text) {
  var clips = [waits, empty, failed];
  for (var i = 0; i < 3; i++) {
    var c = clips[i];
    text += ", " + c._name + " " + c._currentframe + "/" + c._totalframes + " " + c.att._totalframes;
    // One made in a failed load's clip still finds the names of the SWF around it here.
    if (c != failed) {
      text += " " + c.made.att._totalframes;
    }
  }
  trace(text);
};
attach = function (c) {
  c.attachMovie("two", "att", 7);
  c.createEmptyMovieClip("made", 8).attachMovie("two", "att", 1);
  c.gotoAndStop(2);
  c.play();
};
n = 0;
this.onEnterFrame = function () {
  n++;
  if (n == 3) {
    attach(waits);
    attach(empty);
    attach(failed);
    show("attached");
  }
  if (n == 6) {
    show("came");
  }
};`,
      {
        fetch: (request) =>
          request.url.endsWith("missing.swf")
            ? Promise.resolve({ bytes: null, status: 404, headers: [] })
            : new Promise((done) => {
                answer = done;
              }),
      },
      version,
      [w.sprite(1, 2, [w.showFrame(), w.showFrame(), w.end()]), w.exportAssets([[1, "two"]])],
    );
    for (let i = 1; i <= 6; i++) {
      if (i === 5) {
        answer({ bytes: child, status: 200, headers: [] });
        await played.deliver();
      }

      await new Promise((next) => setTimeout(next, 0));
      played.player.tick();
    }

    const none = version < 7 ? "" : "undefined";
    assert.deepEqual(
      take(played),
      [
        `attached, waits 0/0 2 2, empty 0/0 2 2, failed 0/0 ${none}`,
        `came, waits 1/1 ${none} ${none}, empty 0/0 2 2, failed 0/0 ${none}`,
      ],
      `SWF ${version}`,
    );
    played.player.destroy();
  }
});

for (const [version, where, load] of [
  [5, "a level", `loadMovieNum("child.swf", 1);`],
  [8, "a level", `loadMovieNum("child.swf", 1);`],
  [5, "a clip", `loadMovie("child.swf", "mine");`],
  [8, "a clip of _lockroot", `mine._lockroot = true; loadMovie("child.swf", "mine");`],
] as [number, string, string][]) {
  test(`SWF ${version}: a SetTarget of nothing in a movie loaded into ${where} leaves its code on level 0`, async () => {
    // As Flash Player 32's projector traced each.
    const mine = (x: number) =>
      w.place({ depth: 2, character: 1, name: "mine", matrix: { tx: x * 20 } });
    const movieOf = (name: string, x: number, source: string) =>
      frames(version, [
        [w.sprite(1, 1, [w.showFrame(), w.end()]), mine(x), actions(`stop(); ${source}`, version)],
        [actions(`trace("${name} on 2"); stop();`, version)],
        [actions(`trace("${name} on 3"); stop();`, version)],
      ]);
    const child = movieOf(
      "child",
      10,
      `x = "child";
n = 3;
tellTarget ("_root.absent") {
  trace(x + " " + _root + " " + getProperty("mine", _x));
  setProperty("mine", _x, 30);
  gotoAndStop(3);
  nextFrame();
  gotoAndStop(n);
}
trace(x + " " + mine._x + " " + _level0.mine._x);`,
    );
    const main = movieOf("main", 5, `x = "main"; n = 2; ${load}`);
    const played = await playSwf(main, { fetch: files({ "child.swf": child }) });
    for (let i = 0; i < 4; i++) {
      await played.deliver();
      played.player.tick();
    }

    assert.deepEqual(take(played), ["main _level0 5", "child 10 30", "main on 2"]);
  });
}

test("an empty URL loads the directory into a clip of a main movie up to SWF 5, whatever the asking SWF's version", async () => {
  // What Flash Player 32's projector asked an HTTP server for.
  const ask = `loadMovie("", "a");
b.loadMovie("");
c.unloadMovie();
loadVariables("", "d");
loadMovieNum("", 0);
loadVariablesNum("", 0);`;
  const clips = [
    w.sprite(1, 1, [w.showFrame(), w.end()]),
    ...["a", "b", "c", "d", "kid"].map((name, i) => w.place({ depth: i + 1, character: 1, name })),
  ];
  for (const [main, child, directories] of [
    [5, 5, 5],
    [5, 8, 5],
    [6, 5, 1],
    [8, 5, 1],
    [8, 8, 1],
  ]) {
    const asked: FetchRequest[] = [];
    const swf = frames(child, [[...clips, actions(ask, child)]]);
    const played = await play(
      `loadMovie("child.swf", "kid");`,
      { url: "http://h.test/p/main.swf?q=1", fetch: files({ "child.swf": swf }, asked) },
      main,
      clips,
    );
    await played.deliver();
    played.player.tick();
    await played.deliver();
    assert.deepEqual(
      asked.map(({ url }) => url),
      ["http://h.test/p/child.swf", ...Array(directories).fill("http://h.test/p/")],
      `SWF ${child} in ${main}`,
    );
    played.player.destroy();
  }
});

const scriptBytes = (source: string, version: number) => [
  ...script(source, version)(flashAssembler()).end().bytes(),
];

/** Clips a, b, c and one the newest, `last`, which ends each frame's line of the events they tell. */
const telling = (version: number, first: string, each: string) => {
  const events = (name: string) =>
    w.clipActions(version, [
      { events: ClipEvent.load, actions: scriptBytes(`_root.s += "${name}l ";`, version) },
      {
        events: ClipEvent.enterFrame,
        actions: scriptBytes(
          `_root.s += "${name}" + _currentframe + "/" + _totalframes + " ";`,
          version,
        ),
      },
    ]);
  const placed = ["a", "b", "c"].map((name, i) =>
    w.place({ depth: i + 1, character: 1, name, clipActions: events(name) }),
  );
  const last = w.clipActions(version, [
    {
      events: ClipEvent.enterFrame,
      actions: scriptBytes(`with (_root) { n++; ${each} trace(n + ": " + s); s = ""; }`, version),
    },
  ]);
  return frames(version, [
    [
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      actions(`n = 0; s = ""; ${first}`, version),
      ...placed,
      w.place({ depth: 9, character: 1, name: "last", clipActions: last }),
    ],
  ]);
};

test("a loaded movie's first frame comes with its clip's load and enterFrame events, before what it runs", async () => {
  // As Flash Player 32's projector traces them, SWF 5 to 9.
  for (const version of [5, 6, 8]) {
    const child = (stops: string) =>
      frames(
        version,
        [1, 2, 3].map((n) => [actions(`_level0.s += "[${n}] "; ${n === 1 ? stops : ""}`, version)]),
      );
    const played = await playSwf(
      telling(
        version,
        "",
        `if (n == 2) { loadMovie("plays.swf", "_root.a"); loadMovie("stops.swf", "_root.b"); }`,
      ),
      { fetch: files({ "plays.swf": child(""), "stops.swf": child("stop();") }) },
    );
    for (let i = 0; i < 7; i++) {
      if (i > 2) {
        await played.deliver();
      }

      played.player.tick();
    }

    assert.deepEqual(
      take(played),
      [
        "1: al bl cl ",
        "2: c1/1 b1/1 a1/1 ",
        // Emptied to wait for their loads, each now plays before `last`.
        "3: c1/1 b1/1 a1/1 b0/0 a0/0 ",
        "4: c1/1 al bl b1/3 [1] a1/3 [1] ",
        "5: c1/1 b1/3 a2/3 [2] ",
        "6: c1/1 b1/3 a3/3 [3] ",
        "7: c1/1 b1/3 a1/3 [1] ",
      ],
      `SWF ${version}`,
    );
    played.player.destroy();
  }
});

test("a clip that is loaded into or unloaded plays before those there, a level loaded again in its place", async () => {
  // As Flash Player 32's projector orders them, SWF 6 and 8.
  const child = movie(`onEnterFrame = function () { _level0.s += "[" + this + "] "; }; stop();`);
  const played = await playSwf(
    telling(
      8,
      `loadMovieNum("child.swf", 1);`,
      `if (n == 3) { loadMovie("child.swf", a); }
if (n == 5) { loadMovieNum("child.swf", 1); }
if (n == 7) { unloadMovie(b); loadMovieNum("child.swf", 2); }`,
    ),
    { fetch: files({ "child.swf": child }) },
  );
  for (let i = 0; i < 10; i++) {
    await played.deliver();
    played.player.tick();
  }

  assert.deepEqual(take(played), [
    "1: al bl cl ",
    "2: c1/1 b1/1 a1/1 [_level1] ",
    "3: c1/1 b1/1 a1/1 [_level1] ",
    "4: c1/1 b1/1 a1/1 al a1/1 [_level1] ",
    "5: c1/1 b1/1 a1/1 [_level0.a] [_level1] ",
    "6: c1/1 b1/1 a1/1 [_level0.a] ",
    "7: c1/1 b1/1 a1/1 [_level0.a] [_level1] ",
    "8: c1/1 b1/1 b0/0 a1/1 [_level0.a] [_level1] ",
    "9: c1/1 [_level2] b0/0 a1/1 [_level0.a] [_level1] ",
    "10: c1/1 [_level2] b0/0 a1/1 [_level0.a] [_level1] ",
  ]);
});

test("a SWF in level 0 brings its size and frame rate, and the first with a background gives the stage's", async () => {
  // As Flash Player 32's projector has it: `size` in pixels, `rate` frames a second.
  const swf = (size: number, rate: number, color: number | null, source: string) =>
    w.swf({
      version: 8,
      width: size,
      height: 2 * size,
      frameRate: rate,
      frameCount: 1,
      tags: [
        ...(color === null ? [] : [w.backgroundColor(color)]),
        actions(source, 8),
        w.showFrame(),
        w.end(),
      ],
    });
  const size = `Stage.width + "x" + Stage.height`;
  const cases: [string, number | null, number | null, string, string[]][] = [
    [
      `loadMovieNum("b.swf", 0);`,
      0x112233,
      0x445566,
      "20x40 at 6, 112233",
      ["a 10x20", "resized 20x40", "b 20x40"],
    ],
    [
      `loadMovie("b.swf", _root);`,
      null,
      0x445566,
      "20x40 at 6, 445566",
      ["a 10x20", "resized 20x40", "b 20x40"],
    ],
    [
      `_global.loader = new MovieClipLoader();
loader.addListener({ onLoadStart: function () { trace("start " + ${size}); } });
loader.loadClip("b.swf", 0);`,
      0x112233,
      null,
      "20x40 at 6, 112233",
      ["a 10x20", "resized 20x40", "start 20x40", "b 20x40"],
    ],
    // Elsewhere it brings a colour alone, where none before it has one.
    [`loadMovieNum("b.swf", 1);`, null, 0x445566, "10x20 at 24, 445566", ["a 10x20", "b 10x20"]],
    [
      `createEmptyMovieClip("c", 1).loadMovie("b.swf");`,
      null,
      0x445566,
      "10x20 at 24, 445566",
      ["a 10x20", "b 10x20"],
    ],
    [
      `createEmptyMovieClip("c", 1).loadMovie("b.swf");`,
      null,
      null,
      "10x20 at 24, ffffff",
      ["a 10x20", "b 10x20"],
    ],
  ];
  for (const [load, first, second, stage, lines] of cases) {
    const played = await playSwf(
      swf(
        10,
        24,
        first,
        `trace("a " + ${size}); Stage.scaleMode = "noScale";
Stage.addListener({ onResize: function () { trace("resized " + ${size}); } });
${load}`,
      ),
      { fetch: files({ "b.swf": swf(20, 6, second, `trace("b " + ${size});`) }) },
    );
    await played.deliver();
    // Its first frame's timers go by its rate, before a tick tells it.
    assert.equal(played.avm1.frameRate, played.player.frameRate, load);
    played.player.tick();
    const { width, height, frameRate, background } = played.player;
    const color = background.toString(16).padStart(6, "0");
    assert.equal(`${width}x${height} at ${frameRate}, ${color}`, stage, load);
    assert.deepEqual(take(played), lines, load);
    played.player.destroy();
  }
});

test("an image in level 0 is the stage's size, and the rate stays", async () => {
  // Flash Player 32: 100 by 50 by onLoadStart, of a SWF of 400 by 300.
  const played = await play(
    `_global.say = function (what) { trace(what + " " + Stage.width + "x" + Stage.height); };
_global.loader = new MovieClipLoader();
loader.addListener({ onLoadStart: function () { say("start"); }, onLoadInit: function () { say("init"); } });
say("a"); loader.loadClip("image.png", 0);`,
    {
      fetch: files({
        "image.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      }),
      decodeImage: async () => ({ width: 100, height: 50, rgba: new Uint8Array(20000).fill(255) }),
    },
  );
  const rate = played.player.frameRate;
  await played.deliver();
  played.player.tick();
  assert.deepEqual(take(played), ["a 10x10", "start 100x50", "init 100x50"]);
  assert.deepEqual([played.player.width, played.player.height], [100, 50]);
  assert.equal(played.player.frameRate, rate);
  played.player.destroy();
});

test("a SWF whose end never came plays without the tag it ends inside, and the movie plays on", async () => {
  // Flash Player 32's projector: the child's cut DoAction never runs, its onLoadInit comes, and
  // what loads after it does too.
  const warnings: string[] = [];
  const whole = movie(`trace("whole " + this._name);`);
  const played = await play(
    `var listener = { onLoadInit: function (clip) { trace("init " + clip._name); } };
    _global.load = function (name, url) {
      var loader = new MovieClipLoader();
      _root["loader" + name] = loader;
      loader.addListener(listener);
      loader.loadClip(url, _root.createEmptyMovieClip(name, _root.getNextHighestDepth()));
    };
    load("a", "cut.swf");
    load("b", "whole.swf");
    _root.onEnterFrame = function () {
      delete this.onEnterFrame;
      load("c", "whole.swf");
    };`,
    {
      fetch: files({ "cut.swf": whole.slice(0, whole.length - 12), "whole.swf": whole }),
      warn: (message) => warnings.push(message),
    },
  );
  for (let i = 0; i < 4; i++) {
    await played.avm1.settled();
    played.player.tick();
  }

  assert.deepEqual(take(played), ["whole b", "init b", "init a", "whole c", "init c"]);
  assert.equal(played.avm1.halted, false);
  assert.deepEqual(warnings, [
    `swf2es: file:///t/cut.swf came cut short: ${whole.length - 12} of its ${whole.length} bytes`,
  ]);
});

test("the host's log is told of each load that brought nothing, and of a SWF stopped for good", async () => {
  const warnings: string[] = [];
  // ActionPush of more bytes than the tag has, which stops the SWF in Flash too.
  const unreadable = w.doAction([0x96, 0xff, 0x7f, 0x00, 0x41]);
  const played = await play(
    `for (var i = 1; i <= 3; i++) {
      createEmptyMovieClip("c" + i, i);
    }
    c1.loadMovie("missing.swf");
    c2.loadMovie("busy.swf");
    c3.loadMovie("image.png");
    this.onEnterFrame = function () {
      loadMovie("unreadable.swf", c1);
      delete this.onEnterFrame;
    };`,
    {
      fetch: files({
        "busy.swf": new TextEncoder().encode("<html>busy</html>"),
        "image.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        "unreadable.swf": frames(8, [[unreadable]]),
      }),
      decodeImage: async () => null,
      warn: (message) => warnings.push(message),
    },
  );
  for (let i = 0; i < 4; i++) {
    await played.avm1.settled();
    played.player.tick();
  }

  assert.deepEqual(warnings, [
    "swf2es: file:///t/missing.swf did not load: the server answered 404",
    "swf2es: file:///t/busy.swf did not load: its 17 bytes are no SWF or image",
    "swf2es: file:///t/image.png did not load: its image cannot be decoded",
    "swf2es: file:///t/test.swf stopped at actions that Flash cannot read either",
  ]);
  assert.equal(played.avm1.halted, true);
});
