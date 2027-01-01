import assert from "node:assert/strict";
import { test } from "node:test";
import { configure } from "../../../packages/web/dist/config.js";
import {
  denseSamples,
  fittingSamples,
  Playback,
  stageSamples,
} from "../../../packages/web/dist/playback.js";

test("a canvas takes the most samples whose buffers fit, and 4 at least", () => {
  // A 960x550 stage shown 1.6 times larger, 1080p, 1440p and 4K.
  assert.equal(fittingSamples(1536 * 880), 16);
  assert.equal(fittingSamples(1920 * 1080), 16);
  assert.equal(fittingSamples(2560 * 1440), 8);
  assert.equal(fittingSamples(3840 * 2160), 4);
  // Larger still: as many as before samples could be chosen.
  assert.equal(fittingSamples(7680 * 4320), 4);
});

test("a canvas whose pixels are smaller than the stage's takes fewer samples each", () => {
  // At a pixel a stage pixel or less, as many as the quality asks.
  assert.equal(denseSamples(8, 1), 8);
  assert.equal(denseSamples(16, 0.5), 16);
  assert.equal(denseSamples(4, 3), 4);
  // Finer, as many as cover a stage pixel with as many as at one, 4 at least.
  assert.equal(denseSamples(16, 1.5), 8);
  assert.equal(denseSamples(8, 1.5), 4);
  assert.equal(denseSamples(16, 2), 4);
  assert.equal(denseSamples(8, 2.79), 4);
  assert.equal(denseSamples(16, 3), 4);
});

test("a stage only zoomed keeps its quality's samples; a finer screen takes fewer", () => {
  // A 960x550 stage zoomed 2.48 times into a window on a screen of ratio 1: 8 at high.
  assert.equal(stageSamples("HIGH", 2377 * 1362, 2.48, 1), 8);
  assert.equal(stageSamples("BEST", 2377 * 1362, 2.48, 1), 8);
  assert.equal(stageSamples("MEDIUM", 2377 * 1362, 2.48, 1), 4);
  // The same canvas on a screen of ratio 2.48, or a phone's of 3: 4.
  assert.equal(stageSamples("HIGH", 2377 * 1362, 2.48, 2.48), 4);
  assert.equal(stageSamples("HIGH", 1170 * 2532, 3, 3), 4);
  // A phone shown the stage smaller than its pixels: as many as the stage's ask.
  assert.equal(stageSamples("HIGH", 1170 * 670, 1.2, 3), 8);
  // A zoom on a screen of ratio 1.25: as fine as its pixels.
  assert.equal(stageSamples("BEST", 1600 * 900, 1.6, 1.25), 16);
  assert.equal(stageSamples("BEST", 2400 * 1375, 2.5, 1.25), 8);
  // 4K still fits only 4.
  assert.equal(stageSamples("HIGH", 3840 * 2160, 4, 1), 4);
});

test("the loop reads the clock once more a call only while something hears its frames", (t) => {
  // A playback without a page: only what a call that draws nothing touches.
  const playback = Object.create(Playback.prototype) as Record<string, unknown>;
  Object.assign(playback, {
    onFrame: null,
    stats: { time: 0, frames: 0, frameRate: 0, play: 0, draw: 0, drew: false, shown: false },
    last: null,
    busy: 0,
    dpr: 1,
    quality: "HIGH",
    drawn: 0,
    dirty: false,
    destroyed: false,
    player: { advance: () => 2, undrawn() {}, quality: "HIGH", changes: 0, playRate: 30 },
    textInput: { sync() {} },
  });
  const step = playback.step as (now: number, show: boolean) => void;
  const global = globalThis as { devicePixelRatio?: number };
  global.devicePixelRatio = 1;
  t.after(() => {
    delete global.devicePixelRatio;
  });
  let clock = 0;
  const now = t.mock.method(performance, "now", () => (clock += 5));
  const reads = () => now.mock.callCount();

  step.call(playback, 100, false);
  const unheard = reads();

  const told: unknown[] = [];
  playback.onFrame = (stats: { frames: number; frameRate: number; drew: boolean }) =>
    told.push([stats.frames, stats.frameRate, stats.drew]);
  step.call(playback, 116, false);
  const heard = reads() - unheard;
  assert.equal(heard, unheard + 1);
  assert.deepEqual(told, [[2, 30, false]]);

  // Destroyed by its own frame, as a quit may, it tells nothing and reads no more.
  playback.destroyed = true;
  const before = reads();
  step.call(playback, 132, false);
  assert.equal(reads() - before, unheard);
  assert.equal(told.length, 1);
});

test("a frame that changes nothing drawn is not told as drawn", (t) => {
  // A playback without a page, as above, its view's stage changed or as it shows.
  let unchanged = false;
  let renders = 0;
  let undrawn = 0;
  const player = {
    advance: () => {
      player.changes++;
      return 1;
    },
    undrawn: () => undrawn++,
    focusHighlight: () => null,
    quality: "HIGH",
    changes: 0,
    playRate: 30,
    background: 0,
    stage: {},
  };
  const playback = Object.create(Playback.prototype) as Record<string, unknown>;
  const told: [boolean, boolean][] = [];
  Object.assign(playback, {
    onFrame: (s: { drew: boolean; draw: number }) => told.push([s.drew, s.draw > 0]),
    stats: { time: 0, frames: 0, frameRate: 0, play: 0, draw: 0, drew: false, shown: false },
    last: null,
    busy: 0,
    dpr: 1,
    quality: "HIGH",
    drawn: -1,
    dirty: false,
    destroyed: false,
    look: () => ({ bgcolor: null, wmode: "window" }),
    box: { style: {} },
    player,
    textInput: { sync() {} },
    view: { unchanged: () => unchanged, render: () => renders++ },
  });
  const step = playback.step as (now: number, show: boolean) => void;
  const global = globalThis as { devicePixelRatio?: number };
  global.devicePixelRatio = 1;
  t.after(() => {
    delete global.devicePixelRatio;
  });
  let clock = 0;
  t.mock.method(performance, "now", () => (clock += 5));

  step.call(playback, 0, true);
  unchanged = true;
  step.call(playback, 33, true);
  unchanged = false;
  step.call(playback, 66, true);
  // What the host changed draws a stage the same as it shows.
  unchanged = true;
  playback.dirty = true;
  step.call(playback, 99, true);

  assert.deepEqual(told, [
    [true, true],
    [false, false],
    [true, true],
    [true, true],
  ]);
  assert.equal(renders, 3);
  // Its draw found it as it shows, which settles what a frame not drawn would.
  assert.equal(undrawn, 0);
});

test("a call's time never goes back, an animation frame's after the timer's just ahead of it", (t) => {
  // A playback without a page, as above; the player hears what time it is handed.
  const handed: number[] = [];
  const playback = Object.create(Playback.prototype) as Record<string, unknown>;
  Object.assign(playback, {
    onFrame: null,
    stats: { time: 0, frames: 0, frameRate: 0, play: 0, draw: 0, drew: false, shown: false },
    last: null,
    busy: 0,
    dpr: 1,
    quality: "HIGH",
    drawn: 0,
    dirty: false,
    destroyed: false,
    player: {
      advance: (dt: number) => {
        handed.push(dt);
        return 0;
      },
      undrawn() {},
      quality: "HIGH",
      changes: 0,
      playRate: 30,
    },
    textInput: { sync() {} },
  });
  const step = playback.step as (now: number, show: boolean) => void;
  const global = globalThis as { devicePixelRatio?: number };
  global.devicePixelRatio = 1;
  t.after(() => {
    delete global.devicePixelRatio;
  });
  const times: number[] = [];
  playback.onFrame = (stats: { time: number }) => times.push(stats.time);

  // A frame, the stall timer's call by performance.now(), then the next frame, whose time is
  // when it began, half a millisecond before the timer ran.
  step.call(playback, 1000, true);
  step.call(playback, 1300.5, false);
  step.call(playback, 1300, true);
  step.call(playback, 1316.7, true);
  for (let i = 1; i < times.length; i++) {
    assert.ok(times[i] >= times[i - 1], `time went back at ${i}: ${times}`);
  }

  assert.ok(
    handed.every((dt) => dt >= 0),
    `time handed backwards: ${handed}`,
  );
});

test("extra frames between two go by the rate the frames play at, a stream's too", (t) => {
  // A playback without a page, as above. Only what plays at 30 frames a second or fewer has them.
  const global = globalThis as { devicePixelRatio?: number; document?: unknown };
  global.devicePixelRatio = 1;
  global.document = { visibilityState: "visible" };
  configure({ interpolate: true });
  t.after(() => {
    configure({ interpolate: false });
    delete global.devicePixelRatio;
    delete global.document;
  });
  for (const [frameRate, playRate, extra] of [
    [60, 24, true],
    [24, 60, false],
  ]) {
    const playback = Object.create(Playback.prototype) as Record<string, unknown>;
    Object.assign(playback, {
      onFrame: null,
      stats: {},
      last: null,
      busy: 0,
      dpr: 1,
      quality: "HIGH",
      drawn: 0,
      dirty: false,
      destroyed: false,
      smoothing: null,
      player: { advance: () => 0, undrawn() {}, quality: "HIGH", changes: 0, frameRate, playRate },
      textInput: { sync() {} },
      draw() {},
      drawMotion() {},
    });
    (playback.step as (now: number, show: boolean) => void).call(playback, 0, true);
    assert.equal(playback.smoothing !== null, extra, `${playRate} on a stage of ${frameRate}`);
  }
});
