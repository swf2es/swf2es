// The stage of an AVM1 movie that plays by itself, laid out by a host as
// Flash Player 32's projector lays it out in full screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MainStage } from "../../../../packages/player/dist/avm1/main-stage.js";
import { play, take } from "./network.ts";

test("noScale is the host's size, told within the setter; the other modes are the SWF's, told nothing", async () => {
  const played = await play(
    `Stage.addListener({ onResize: function () { say("onResize"); } });
function say(what) { trace(what + " " + Stage.width + "x" + Stage.height + " " + Stage.scaleMode + " " + Stage.align); }
this.onEnterFrame = function () {
  Stage.scaleMode = "noscale"; say("noScale");
  Stage.scaleMode = "noScale"; Stage.align = "tl"; say("TL");
  Stage.scaleMode = "exactFit"; say("exactFit");
  Stage.scaleMode = "noScale";
  Stage.scaleMode = "nothing"; say("showAll");
  delete this.onEnterFrame;
};`,
  );
  const stage = played.avm1.mainStage;
  assert.ok(stage);
  // A window of 1920 by 1080, and the SWF's 10 by 10.
  let layouts = 0;
  stage.onStageLayout = () => {
    layouts++;
    const whole = stage.stageScaleMode === "noScale";
    stage.resizeStage(whole ? 1920 : 10, whole ? 1080 : 10);
  };
  played.player.tick();
  assert.deepEqual(take(played), [
    "onResize 1920x1080 noScale ",
    "noScale 1920x1080 noScale ",
    "TL 1920x1080 noScale LT",
    "exactFit 10x10 exactFit LT",
    "onResize 1920x1080 noScale LT",
    "showAll 10x10 showAll LT",
  ]);
  assert.equal(layouts, 5);
});

test("the embedding's scale mode and alignment hold until a script sets its own", () => {
  let resized = 0;
  const stage = new MainStage(10, 20, () => resized++);
  stage.setStageDefaults("noScale", "br");
  assert.deepEqual([stage.scaleMode, stage.align], ["noScale", "BR"]);
  stage.align = "T";
  stage.setStageDefaults("exactFit", "L");
  assert.deepEqual([stage.scaleMode, stage.align], ["exactFit", "T"]);
  stage.scaleMode = "noScale";
  stage.setStageDefaults("showAll", "");
  assert.deepEqual([stage.scaleMode, stage.align], ["noScale", "T"]);

  // A movie of another size: a host's noScale keeps the size it shows, one of its own is the movie's.
  stage.resizeStage(10, 20);
  assert.equal(resized, 0);
  stage.resizeMovie(30, 40);
  assert.deepEqual([stage.stageWidth, stage.stageHeight, resized], [30, 40, 1]);
  stage.onStageLayout = () => stage.resizeStage(300, 200);
  stage.resizeMovie(50, 60);
  stage.resizeMovie(70, 80);
  assert.deepEqual([stage.stageWidth, stage.stageHeight, resized], [300, 200, 2]);
});
