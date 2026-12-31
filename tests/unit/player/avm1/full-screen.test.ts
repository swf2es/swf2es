// AVM1's Stage.displayState over a host's FullScreenHost. What the scripts
// trace is what Flash Player 32's projector traced for them, which any
// script takes full screen at any time.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FullScreenHost } from "../../../../packages/player/dist/index.js";
import { play, take } from "./network.ts";

/** A host whose box is the screen's as soon as it is asked, and what it was asked. */
function screen(allow = true, grant = true) {
  const asked: string[] = [];
  const host: FullScreenHost = {
    allowed: (interactive) => {
      assert.equal(interactive, false);
      return allow;
    },
    request: () => {
      asked.push("request");
      return grant;
    },
    exit: () => asked.push("exit"),
  };
  return { asked, host };
}

const SAY = `Stage.scaleMode = "noScale";
function say(what) { trace(what + ": " + Stage.displayState + " " + Stage.width); }
l = {};
l.onFullScreen = function (full) { trace("onFullScreen " + full + " " + typeof(full) + " " + arguments.length + " " + Stage.displayState + " " + (this === l)); };
l.onResize = function () { say("onResize"); };
Stage.addListener(l);
Stage.onFullScreen = function () { trace("Stage's own"); };
`;

test("displayState takes full screen by any case, and its listeners hear of it within the setter", async () => {
  for (const version of [6, 8, 9]) {
    const { asked, host } = screen();
    const played = await play(
      `${SAY}say("start");
Stage.displayState = "fullScreen"; say("set");
Stage.displayState = "fullScreen"; Stage.displayState = "fullScreenInteractive"; Stage.displayState = "x"; say("same");
Stage.displayState = "NORMAL"; say("left");
Stage.displayState = 5; Stage.displayState = null; Stage.displayState = undefined; Stage.displayState = true; say("others");
Stage.displayState = {toString: function () { return "FULLscreen"; }}; say("an object");
Stage.displayState = "normal"; Stage.displayState = "normal"; say("end");`,
      { fullScreen: host },
      version,
    );
    // Up to SWF 6 no getter runs within its setter: a listener reads what was set before.
    const [first, second, third, fourth] =
      version > 6
        ? ["fullScreen", "normal", "fullScreen", "normal"]
        : ["", "x", "true", "FULLscreen"];
    assert.deepEqual(take(played), [
      "start: normal 10",
      `onFullScreen true boolean 1 ${first} true`,
      "set: fullScreen 10",
      "same: fullScreen 10",
      `onFullScreen false boolean 1 ${second} true`,
      "left: normal 10",
      "others: normal 10",
      `onFullScreen true boolean 1 ${third} true`,
      "an object: fullScreen 10",
      `onFullScreen false boolean 1 ${fourth} true`,
      "end: normal 10",
    ]);
    assert.deepEqual(asked, ["request", "exit", "request", "exit"]);
    played.player.destroy();
  }
});

test("a host that refuses changes nothing and tells nothing, as one that has no screen", async () => {
  for (const { asked, host } of [screen(false), screen(true, false), { asked: [], host: null }]) {
    const played = await play(`${SAY}Stage.displayState = "fullScreen"; say("asked");`, {
      fullScreen: host,
    });
    assert.deepEqual(take(played), ["asked: normal 10"]);
    assert.ok(asked.length <= 1);
    assert.equal(played.avm1.mainStage?.fullScreen.active, false);
    played.player.destroy();
  }
});

test("the stage is laid out on the way in before and after the listeners, on the way out after", async () => {
  const { host } = screen();
  const played = await play(
    `${SAY}this.onEnterFrame = function () { Stage.displayState = Stage.displayState == "normal" ? "fullScreen" : "normal"; say("set"); };`,
    { fullScreen: host },
  );
  const stage = played.avm1.mainStage;
  assert.ok(stage);
  // A window whose frame goes first and which then covers the screen, as the projector's.
  const widths = [20, 1920, 10];
  stage.onStageLayout = () => stage.resizeStage(widths.shift() ?? 10, 10);
  played.player.tick();
  assert.deepEqual(take(played), [
    "onResize: normal 20",
    "onFullScreen true boolean 1 fullScreen true",
    "onResize: fullScreen 1920",
    "set: fullScreen 1920",
  ]);
  played.player.tick();
  assert.deepEqual(take(played), [
    "onFullScreen false boolean 1 normal true",
    "onResize: normal 10",
    "set: normal 10",
  ]);

  // The user's own way out: told once.
  played.player.tick();
  take(played);
  stage.fullScreen.hostChanged(false);
  stage.fullScreen.hostChanged(false);
  assert.deepEqual(take(played), ["onFullScreen false boolean 1 normal true"]);
  played.player.destroy();
});

test("a key whose listener takes full screen is the SWF's own", async () => {
  const { host } = screen();
  const played = await play(
    `l = {}; l.onKeyDown = function () { if (Key.getCode() == 70) { Stage.displayState = "fullScreen"; } };
Key.addListener(l);`,
    { fullScreen: host },
  );
  const keyboard = played.player.keyboard;
  assert.ok(keyboard);
  assert.equal(keyboard.handle("down", { keyCode: 71, charCode: 103 }), false);
  assert.equal(keyboard.handle("down", { keyCode: 70, charCode: 102 }), true);
  assert.equal(keyboard.handle("up", { keyCode: 70, charCode: 102 }), false);
  played.player.destroy();
});

test("fullScreenSourceRect and the screen's size are SWF 9's, plain names before", async () => {
  const script = `r = {x: "3", y: 4.6, width: 100, height: 50};
trace(Stage.fullScreenSourceRect + " " + Stage.fullScreenWidth + " " + Stage.fullScreenHeight);
Stage.fullScreenSourceRect = r;
s = Stage.fullScreenSourceRect;
trace((s === r) + " " + s.x + " " + s.xMin + " " + s.yMin + " " + s.xMax + " " + s.yMax + " " + (s + ""));
Stage.displayState = "fullScreen";`;
  for (const [version, expected, drawn] of [
    [
      8,
      [
        "undefined undefined undefined",
        "true 3 undefined undefined undefined undefined [object Object]",
      ],
      null,
    ],
    [
      9,
      ["null 1024 768", "false undefined 3 4 103 54 undefined"],
      { x: 3, y: 4, width: 100, height: 50 },
    ],
  ] as const) {
    const played = await play(
      script,
      {
        fullScreen: screen().host,
        screenCapabilities: { screenResolutionX: 1024, screenResolutionY: 768 },
      },
      version,
    );
    assert.deepEqual(take(played), expected);
    const full = played.avm1.mainStage?.fullScreen;
    assert.deepEqual(full?.rect, drawn);
    full?.hostChanged(false);
    assert.equal(full?.rect, null);
    played.player.destroy();
  }
});

test("a for-in of Stage lists its properties in Flash's order", async () => {
  const played = await play(
    `s = ""; ASSetPropFlags(Stage, null, 0, 7); for (k in Stage) { s += k + ","; } trace(s);`,
  );
  assert.match(
    take(played)[0],
    /^_listeners,removeListener,addListener,broadcastMessage,(wmodeGPU,)?fullScreenWidth,fullScreenHeight,fullScreenSourceRect,displayState,showMenu,width,height,scaleMode,align,/,
  );
  played.player.destroy();
});
