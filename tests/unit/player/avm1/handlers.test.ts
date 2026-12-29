// Which event handlers clips and buttons are remembered to have
// (avm1/handlers.ts), as Flash Player 32's projector was measured to
// remember them at SWF 6 and 8, the avm1-handlers-swf* player cases
// having what adl traces of it: the names that count, what has every clip
// looked at again, what one forgets by, and that nothing goes stale: the
// page's listeners, what natives set, clips made and loaded later.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MovieClip } from "../../../../packages/player/dist/display/display.js";
import * as w from "../../../swf-writer.ts";
import { files, movie, type Played, play, take } from "./network.ts";

const PLACED = [
  w.sprite(1, 1, [w.showFrame(), w.end()]),
  w.shape({
    id: 2,
    fills: [0xff0000],
    bounds: [0, 200, 0, 200],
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
  }),
  w.sprite(3, 1, [w.place({ depth: 1, character: 2 }), w.showFrame(), w.end()]),
  w.exportAssets([
    [1, "classed"],
    [3, "square"],
  ]),
];

/** What each script has: a class with an onPress and an onEnterFrame, of the symbol `classed`. */
const SOURCE = `var r = _root; var z = {}; var c;
function said(what) { return function () { trace(this._name + " " + what); }; }
function K() {}
K.prototype = new MovieClip();
K.prototype.onPress = said("class press");
K.prototype.onEnterFrame = said("class");
Object.registerClass("classed", K);
`;

/** `c`, of the class, given its own of both and forgetting them two frames later, at step 1. */
const FORGET = [
  `c = r.attachMovie("classed", "c", 1); c.onPress = said("press"); c.onEnterFrame = said("own");`,
  "",
  "delete c.onPress; delete c.onEnterFrame;",
  "",
];

/** `steps` run by a clip's onEnterFrame, one a frame from the second, `first` in the first. */
function stepped(steps: string[], version: number, options = {}, first = ""): Promise<Played> {
  const cases = steps.map((step, i) => `if (r.n == ${i + 1}) { ${step} }`).join("\n");
  return play(
    `${SOURCE} ${first} var n = 0;
    r.createEmptyMovieClip("driver", 1000).onEnterFrame = function () { r.n++; ${cases} };`,
    options,
    version,
    PLACED,
  );
}

const child = (p: Played, name: string) =>
  p.player.root.children.find((d) => d.name === name) as MovieClip;
const isButton = (p: Played, name = "c") => p.avm1.input.buttonMode(child(p, name));

/** Whether `c` is a button after each step. */
async function buttons(version: number, ...steps: string[]): Promise<boolean[]> {
  // A LoadVars to decode into, and an onLoad that may not be set.
  const first = `var lv = new LoadVars(); var ro = {onLoad: 1}; ASSetPropFlags(ro, "onLoad", 4);`;
  const p = await stepped(steps, version, {}, first);
  const got = steps.map(() => {
    p.player.tick();
    return isButton(p);
  });
  assert.deepEqual(p.errors, []);
  return got;
}

for (const version of [6, 8]) {
  test(`SWF ${version}: a clip that forgot its class's handlers has them back once any is given`, async () => {
    const back = async (source: string) =>
      (await buttons(version, ...FORGET, source, "")).slice(-3).join();

    for (const gives of [
      // Any of the names on anything, whatever its value; the first two letters small.
      ..."onPress onRelease onReleaseOutside onRollOver onRollOut onDragOver onDragOut onLoad onUnload onEnterFrame onMouseMove onMouseDown onMouseUp onKeyDown onKeyUp onData onConstruct onInitialize onPRESS onpress"
        .split(" ")
        .map((name) => `z.${name} = undefined;`),
      "z.onLoad = 1; delete z.onLoad;",
      "var o = [{onLoad: 1}];",
      `r["on" + "Load"] = 1;`,
      `z.addProperty("onLoad", said(""), null);`,
      `z.watch("onLoad", function (name, was, is) { return is; }); z.onLoad = 1;`,
      `r.lv.decode("onLoad=1");`,
      `ASSetPropFlags(MovieClip.prototype, "onX", 0); MovieClip.prototype.onLoad = 1; delete MovieClip.prototype.onLoad;`,
      // A prototype that has one, however it is got.
      "z.__proto__ = K.prototype;",
      "z.__proto__ = {__proto__: K.prototype};",
      "var k = new K();",
      "var x = new XML();",
      `r.attachMovie("classed", "other", 2);`,
    ]) {
      assert.equal(await back(gives), "false,true,true", gives);
    }

    for (const none of [
      "z.press = 1; z.OnPress = 1; z.ONLOAD = 1; z.oNLoad = 1; z.onLoads = 1; z.on = 1;",
      "z.onMouseWheel = 1; z.onSetFocus = 1; z.onKillFocus = 1; z.onChanged = 1; z.onStatus = 1; z.onResize = 1;",
      `ASSetPropFlags(K.prototype, "onPress", 1);`,
      `r.ro.onLoad = 2;`,
      "delete K.prototype.onLoad; delete z.onLoad;",
      "z.__proto__ = MovieClip.prototype; var o = new Object(); var s = new Sound();",
      `z.watch("onLoad", said("")); z.unwatch("onLoad");`,
      `Object.registerClass("nothing", K); function F() {} F.prototype = K.prototype;`,
      `r.createEmptyMovieClip("onPress", 2); r.attachMovie("square", "s", 3); r.s.removeMovieClip();`,
    ]) {
      assert.equal(await back(none), "false,false,false", none);
    }
  });

  test(`SWF ${version}: a clip remembers a prototype's handlers when they or it are gone`, async () => {
    const gone = [`c = r.attachMovie("classed", "c", 1);`, "", "delete K.prototype.onPress;"];
    // Looked at again it still counts; its own deleted, not.
    assert.deepEqual(
      await buttons(version, ...gone, "z.onLoad = 1;", "", "c.onPress = 1; delete c.onPress;", ""),
      [true, true, true, true, true, false, false],
    );
    assert.deepEqual(await buttons(version, gone[0], "", "c.__proto__ = {};", ""), [
      true,
      true,
      true,
      true,
    ]);
    // In the frame that gives it, before it is remembered, it is looked up.
    assert.deepEqual(await buttons(version, `${gone[0]} ${gone[2]}`, ""), [false, false]);
  });

  test(`SWF ${version}: only a delete of its own, by a handler's name, forgets one`, async () => {
    const own = `c = r.attachMovie("square", "c", 1); c.onPress = 1;`;
    assert.deepEqual(await buttons(version, own, "", "delete c.onPress;", ""), [
      true,
      true,
      false,
      false,
    ]);
    // Up to SWF 6 this deletes it, and the clip counts as having it all the same.
    assert.deepEqual(await buttons(version, own, "", "delete c.OnPress;", ""), [
      true,
      true,
      true,
      true,
    ]);
    assert.deepEqual(
      await buttons(version, `${own} ASSetPropFlags(c, "onPress", 2);`, "", "delete c.onPress;"),
      [true, true, true],
    );
  });

  test(`SWF ${version}: what an event calls is settled as it comes, and found as it runs`, async () => {
    // The driver, made after `c`, runs first in each frame.
    const p = await stepped(
      [
        `c.onEnterFrame = said("own");`,
        "",
        `c.onEnterFrame = said("other");`,
        `c.__proto__ = {onEnterFrame: said("prototype")}; delete c.onEnterFrame;`,
        "",
        "delete c.__proto__.onEnterFrame;",
        "",
      ],
      version,
      {},
      `c = r.createEmptyMovieClip("c", 1);`,
    );
    const ran = Array.from({ length: 7 }, () => {
      p.player.tick();
      return take(p).join();
    });
    assert.deepEqual(ran, ["", "c own", "c other", "c prototype", "c prototype", "", ""]);
  });

  test(`SWF ${version}: a load into a clip has it forget`, async () => {
    const p = await stepped(
      [
        `c = r.attachMovie("classed", "c", 1); r.createEmptyMovieClip("d", 2).onPress = 1;`,
        "delete K.prototype.onPress; delete K.prototype.onEnterFrame;",
        `c.loadMovie("inner.swf"); r.d.loadMovie("own.swf");`,
      ],
      version,
      {
        fetch: files({
          "inner.swf": movie("stop();", version),
          "own.swf": movie(
            `this.onRelease = 1; this.onEnterFrame = function () { trace("loaded"); };`,
            version,
          ),
        }),
      },
    );
    p.player.tick();
    p.player.tick();
    assert.deepEqual([isButton(p, "c"), isButton(p, "d")], [true, true]);
    p.player.tick();
    await p.deliver();
    p.player.tick();
    await p.deliver();
    p.player.tick();
    take(p);
    p.player.tick();
    assert.deepEqual([isButton(p, "c"), isButton(p, "d")], [false, true]);
    assert.deepEqual(take(p), ["loaded"]);
  });

  test(`SWF ${version}: the pointer and keys reach what a clip is remembered to have`, async () => {
    const p = await stepped(
      [
        `K.prototype.onMouseDown = said("class down"); delete K.prototype.onEnterFrame;
        c = r.attachMovie("classed", "c", 5); c.attachMovie("square", "s", 1); c.onPress = said("press"); c.onMouseDown = said("down");
        var under = r.attachMovie("square", "under", 2); under.onPress = said("press"); under.onRelease = said("release");
        r.attachMovie("square", "later", 4);`,
        "",
        "delete c.onPress; delete c.onMouseDown;",
        "",
        "r.later.onPress = said('press');",
        "delete r.later.onPress;",
      ],
      version,
    );
    const at = { x: 5, y: 5 };
    const press = () => {
      p.player.pointer?.handle("move", { x: 9.5, y: 9.5 });
      p.player.pointer?.handle("move", at);
      p.player.pointer?.handle("down", { ...at, button: 0 });
      p.player.pointer?.handle("up", { ...at, button: 0 });
      return take(p);
    };

    p.player.tick();
    p.player.tick();
    assert.deepEqual(press(), ["c down", "c press"]);
    p.player.tick();
    p.player.tick();
    // The class's are not back: the pointer passes through to what is under it.
    assert.deepEqual(press(), ["under press", "under release"]);
    // They are, with a handler given another clip.
    p.player.tick();
    assert.deepEqual(press(), ["c class down", "c class press"]);
    p.player.tick();
    assert.deepEqual(press(), ["c class down", "c class press"]);
  });
}

test("a SWF 5's sets have the clips looked at again, though it makes no button itself", async () => {
  const p = await stepped(
    [...FORGET, `r.createEmptyMovieClip("d", 2).loadMovie("five.swf");`, "", ""],
    8,
    { fetch: files({ "five.swf": movie("_root.z.onLoad = 1; this.onPress = 1;", 5) }) },
  );
  const got: boolean[] = [];
  for (let i = 0; i < 7; i++) {
    p.player.tick();
    await p.deliver();
    got.push(isButton(p));
  }

  assert.deepEqual(got, [true, true, false, false, false, true, true]);
  assert.equal(isButton(p, "d"), false);
});

test("the root's onLoad and a loaded movie's are looked up as they run", async () => {
  const p = await play(`this.onLoad = function () { trace("root"); };`);
  assert.deepEqual(take(p), ["root"]);
  // Up to SWF 6 whatever their case.
  assert.deepEqual(take(await play(`this.OnLoad = function () { trace("root"); };`, {}, 6)), [
    "root",
  ]);
  assert.deepEqual(take(await play(`this.OnLoad = function () { trace("root"); };`, {}, 7)), []);
});

test("buttons remember as clips do", async () => {
  const p = await play(
    `Button.prototype.onPress = function () { trace("class"); };
    b.onPress = function () { trace("own"); };
    var n = 0; createEmptyMovieClip("d", 9).onEnterFrame = function () {
      _root.n++; if (_root.n == 2) { delete _root.b.onPress; } if (_root.n == 4) { _root.onLoad = 1; }
    };`,
    {},
    8,
    [...PLACED, w.button(7, 2, []), w.place({ depth: 1, character: 7, name: "b" })],
  );
  const pressed = () => {
    for (const type of ["move", "down", "up"] as const) {
      p.player.pointer?.handle(type, { x: 5, y: 5, button: 0 });
    }

    return take(p);
  };
  p.player.tick();
  assert.deepEqual(pressed(), ["own"]);
  p.player.tick();
  p.player.tick();
  assert.deepEqual(pressed(), []);
  p.player.tick();
  assert.deepEqual(pressed(), ["class"]);
});

test("the page's listeners are heard on clips with no handler, and once they stop, none", async () => {
  const p = await play(
    `createEmptyMovieClip("c", 1); createEmptyMovieClip("gone", 2);
    createEmptyMovieClip("d", 9).onEnterFrame = function () { trace("frame"); };`,
  );
  p.player.tick();
  p.player.tick();
  take(p);
  const face = (name: string) => child(p, name).avm1 as object;
  const heard: string[] = [];
  const listen = (clip: string, name: string) =>
    p.avm1.external.listen(face(clip), name, () => heard.push(`${clip} ${name}`));
  const stop = [listen("c", "onEnterFrame"), listen("c", "onMouseDown"), listen("c", "onPress")];
  const unload = listen("gone", "onUnload");
  assert.equal(isButton(p), true);
  assert.equal(p.avm1.removals.delays(child(p, "gone")), true);
  p.player.tick();
  p.player.pointer?.handle("down", { x: 1, y: 1, button: 0 });
  assert.deepEqual(heard.splice(0), ["c onEnterFrame", "c onMouseDown"]);

  for (const end of [...stop, unload]) {
    end();
  }

  assert.equal(isButton(p), false);
  assert.equal(p.avm1.removals.delays(child(p, "gone")), false);
  p.player.tick();
  assert.deepEqual(heard, []);
});

test("a cycle of prototypes ends in the walk for a clip's handlers", async () => {
  // Any other lookup up one disables the movie's actions, a set's among them, as in Flash Player 32.
  const p = await stepped(
    [
      `c = r.attachMovie("square", "c", 1); r.a = {}; r.b = {__proto__: r.a};`,
      "r.b.onPress = 1;",
      "r.a.__proto__ = r.b;",
      "c.__proto__ = r.a;",
      "",
    ],
    8,
  );
  const got = Array.from({ length: 5 }, () => {
    p.player.tick();
    return isButton(p);
  });
  assert.deepEqual(got, [false, false, false, true, true]);
});

test("a frame dispatches nothing to clips without handlers, however many", async () => {
  const p = await play(
    `for (var i = 0; i < 50; i++) { createEmptyMovieClip("c" + i, i); }
    var on = _root.c7; on.onEnterFrame = function () { trace("frame"); };`,
  );
  const sent: string[] = [];
  const { events } = p.avm1;
  const dispatch = events.dispatch;
  events.dispatch = (clip, event, methods) => {
    sent.push(clip.name);
    dispatch.call(events, clip, event, methods);
  };
  p.player.tick();
  p.player.tick();
  assert.deepEqual(sent, ["c7", "c7"]);
  assert.deepEqual(take(p), ["frame", "frame"]);
});

test("Enter and Space call what the key's handlers and the press gave the object, and only while it has the focus", async () => {
  const cases: [name: string, setup: string, version: number, expected: string[]][] = [
    [
      "the press gives the release",
      `a.onPress = function () { trace("a press"); this.onRelease = said("release"); };`,
      8,
      ["a press", "a release"],
    ],
    [
      "a Key listener gives the press",
      `a.onRelease = said("release"); var l = {};
      l.onKeyDown = function () { _root.a.onPress = said("press"); }; Key.addListener(l);`,
      8,
      ["a press", "a release"],
    ],
    [
      "the clip's own onKeyDown gives the press",
      `a.onRelease = said("release"); a.onKeyDown = function () { this.onPress = said("press"); };`,
      6,
      ["a press", "a release"],
    ],
    [
      "a Key listener moves the focus",
      `a.onPress = said("press"); b.onPress = said("press"); b.onRelease = said("release");
      var l = {}; l.onKeyDown = function () { Selection.setFocus(_root.b); }; Key.addListener(l);`,
      8,
      ["b press", "b release"],
    ],
    [
      "a Key listener disables the clip",
      `a.onPress = said("press"); var l = {};
      l.onKeyDown = function () { _root.a.enabled = false; }; Key.addListener(l);`,
      8,
      [],
    ],
    [
      "the press disables the clip",
      `a.onPress = function () { trace("a press"); this.enabled = false; };
      a.onRelease = said("release");`,
      8,
      ["a press"],
    ],
  ];
  for (const [name, setup, version, expected] of cases) {
    for (const [keyCode, charCode] of [
      [13, 13],
      [32, 32],
    ]) {
      const p = await play(
        `${SOURCE} var a = attachMovie("square", "a", 1); var b = attachMovie("square", "b", 2);
        b._x = 40; ${setup}`,
        {},
        version,
        PLACED,
      );
      p.player.tick();
      p.avm1.focusTracker.focus(child(p, "a"));
      p.avm1.focusTracker.highlight = "visible";
      take(p);
      p.player.keyboard?.handle("down", { keyCode, charCode });
      assert.deepEqual(take(p), expected, `${name}, key ${keyCode}`);
    }
  }
});
