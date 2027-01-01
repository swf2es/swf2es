// The streams of an AVM1 movie: what they sound and show on, when they end,
// and when their events come. What is expected is what Flash Player 32 did
// for the same movies (its projector).
import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { avm1 } from "@swf2es/runtime";
import type { MovieClip, VideoObject } from "../../../../packages/player/dist/display/display.js";
import { videoClip, videoFile, videoTags } from "../../../player/videos.ts";
import { numberOf } from "../../../stream-media.ts";
import * as w from "../../../swf-writer.ts";
import { actions, files, movie, playSwf, take } from "./network.ts";
import { device, FILES, HEAD, type Run, run, trace } from "./streams.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

test("a stream sounds on the root, and on the clip it is attached to", async () => {
  const { audio, take: heard } = device();
  const played = await run(
    `a = open(""); a.onStatus = null; a.onMetaData = null; b = new NetStream(nc);
createEmptyMovieClip("m", 1).createEmptyMovieClip("c", 1); createEmptyMovieClip("n", 2);
var steps = [
  function() { a.play("long.flv"); },
  function() { new Sound(_root).setVolume(50); },
  function() { new Sound(m).setVolume(40); new Sound(m.c).setPan(-100); },
  function() { m.c.attachAudio(a); },
  function() { new Sound().setVolume(50); },
  function() { m.c.attachAudio(); m.c.attachAudio({}); m.c.attachAudio(a); },
  function() { m.c.attachAudio(null); },
  function() { m.attachAudio(a); },
  function() { n.attachAudio(a); m.attachAudio(false); },
  function() { m.attachAudio(a); n.attachAudio(null); },
  function() { m.attachAudio(b); },
  function() { m.c.attachAudio(a); },
  function() { a.close(); a.play("long.flv"); },
  function() { new Sound(m.c).stop(); },
  function() { m.removeMovieClip(); },
  function() { n.attachAudio(a); new Sound(n).setVolume(10); },
  function() { n.unloadMovie(); },
  function() { stopAllSounds(); },
  function() { a.seek(1); },
  function() { a.close(); }
];
frame = 0; onEnterFrame = function() { frame++; if (frame % 5 == 1) { steps[(frame - 1) / 5](); } };`,
    { audio },
  );
  const steps: string[][] = [];
  for (let i = 0; i < 20; i++) {
    await played.tick(5);
    steps.push(heard());
  }

  assert.deepEqual(steps, [
    ["1: 1 1 1"],
    ["1: 0.5 1 1"],
    // Nothing of the clips' yet.
    ["1: 0.5 1 1"],
    ["1: 0.2 1 0"],
    ["1: 0.1 1 0"],
    // What is no stream is passed over, and so is the same one again.
    [],
    ["1: 0.25 1 1"],
    ["1: 0.1 1 1"],
    ["1: 0.25 1 1"],
    ["1: 0.1 1 1"],
    // Another in its clip.
    ["1: 0.25 1 1"],
    ["1: 0.1 1 0"],
    ["1 stops", "2: 0.1 1 0"],
    // A clip's Sound stops none.
    [],
    ["2: 0.1 1 0", "2: 0.25 1 1"],
    ["2: 0.25 1 1", "2: 0.03 1 1"],
    ["2: 0.25 1 1"],
    ["2 stops"],
    ["3: 0.25 1 1"],
    ["3 stops"],
  ]);
  assert.deepEqual(take(played), []);
  played.player.destroy();
});

/** What `log` says of its streams: how many started, and how many of those stopped. */
const counts = (log: string[]): [started: number, stopped: number] => [
  new Set(log.map((line) => Number.parseInt(line, 10))).size,
  log.filter((line) => line.endsWith("stops")).length,
];

test("a stream is closed with its connection, once no script has that", async () => {
  const START = `function start(c) { var ns = new NetStream(c); ns.play("long.flv"); return ns; }
var after = function(f) { frame = 0; onEnterFrame = function() { frame++; if (frame == 10) { f(); } }; };
`;
  const cases: [stops: boolean, source: string][] = [
    [true, `c = connect(); ns = start(c); after(function() { c = null; });`],
    [true, `c = connect(); ns = start(c); after(function() { c = connect(); });`],
    [true, `c = connect(); ns = start(c); after(function() { delete c; });`],
    [true, `a = [connect()]; ns = start(a[0]); after(function() { a.pop(); });`],
    [false, `c = connect(); d = {c: c}; ns = start(c); after(function() { c = null; });`],
    [false, `c = connect(); ns = start(c); after(function() { c.close(); });`],
    // Nothing else is counted: Flash plays it on until it collects it.
    [false, `c = connect(); ns = start(c); after(function() { ns = null; });`],
    [false, `ns = start(connect()); after(function() {});`],
  ];
  for (const [stops, source] of cases) {
    const { audio, log } = device();
    const played = await run(START + source, { audio });
    await played.tick(16);
    assert.deepEqual(counts(log), [1, stops ? 1 : 0], source);
    played.player.destroy();
  }

  // It is as closed, with its last picture, and plays again; the connection's onStatus is gone.
  const lines = await trace(
    `${START}ns = start(nc); hear(ns, ""); nc.onStatus = function() { trace("connection"); }; System.onStatus = function() { trace("system"); };
after(function() { nc = null; });
setInterval(function() { n++; if (n == 9) { trace(ns.time + " " + ns.bytesTotal); ns.onStatus = null; ns.pause(); ns.seek(1); ns.play("none.flv"); } if (n == 10) { hear(ns, "again "); ns.play("both.flv"); } if (n == 14) { trace(ns.time > 0); } }, 100); n = 0;`,
    30,
  );
  assert.deepEqual(lines, [
    ...["Play.Start", "Buffer.Full", "meta 32", "0 0", "system"],
    ...["again Play.Start", "again Buffer.Full", "again meta 16", "again Buffer.Flush", "true"],
  ]);
});

test("a clip that goes takes the streams along whose connection only its variables had", async () => {
  const START = `begin = function(o) { o.ns = new NetStream(o.nc); o.ns.play("long.flv"); };
createEmptyMovieClip("m", 1).createEmptyMovieClip("c", 1);
var after = function(f) { frame = 0; onEnterFrame = function() { frame++; if (frame == 10) { f(); } }; };
`;
  const stream = `c = new NetConnection(); c.connect(null); ns = new NetStream(c); ns.onStatus = function() { trace("heard"); }; ns.play("long.flv");`;
  const swfs = {
    "own.swf": movie(stream),
    "global.swf": movie(stream.replace("c = new", "_global.c = new")),
    "empty.swf": movie(""),
  };
  const cases: [stops: boolean, source: string][] = [
    [true, `m.nc = connect(); begin(m); after(function() { m.removeMovieClip(); });`],
    [true, `m.c.nc = connect(); begin(m.c); after(function() { m.removeMovieClip(); });`],
    [true, `m.c.nc = connect(); begin(m.c); after(function() { m.unloadMovie(); });`],
    [false, `m.nc = connect(); kept = m.nc; begin(m); after(function() { m.removeMovieClip(); });`],
    [true, `m.loadMovie("own.swf"); after(function() { m.unloadMovie(); });`],
    [true, `m.loadMovie("own.swf"); after(function() { m.loadMovie("empty.swf"); });`],
    [true, `m.c.loadMovie("own.swf"); after(function() { m.removeMovieClip(); });`],
    [false, `m.loadMovie("global.swf"); after(function() { m.unloadMovie(); });`],
    [true, `loadMovieNum("own.swf", 1); after(function() { unloadMovieNum(1); });`],
    [true, `after(function() { loadMovieNum("empty.swf", 0); }); m.nc = connect(); begin(m);`],
  ];
  for (const [stops, source] of cases) {
    const { audio, log } = device();
    const played = await run(START + source, { audio, swfs });
    await played.tick(20);
    assert.deepEqual(counts(log), [1, stops ? 1 : 0], source);
    played.player.destroy();
  }
});

test("a function's variables hold a connection once a function or a with was made in it", async () => {
  // Each as Flash Player 32 has it in SWF 6 to 9, `open` a clip's method that has the connection
  // on the clip too. The clip goes at the seventh frame; `then` runs at the 15th.
  const START = `createEmptyMovieClip("m", 1); one = function() { return 1; };
var after = function(f, g) { frame = 0; onEnterFrame = function() { frame++; if (frame == 7) { f(); } if (frame == 15) { g(); } }; };
use = function(c) { start(c); }; useKept = function(c) { start(c); kept = function() {}; };
start = function(c) { ns = new NetStream(c); ns.play("long.flv"); };
`;
  const own = "var c = connect(); this.nc = c; start(c);";
  const nc = "this.nc = connect(); start(this.nc);";
  const cases: [stops: [number, number], open: string, then?: string, versions?: number[]][] = [
    [[1, 1], own],
    [[0, 0], `${own} ns.onStatus = function() {};`],
    [[0, 0], `kept = function() {}; ${own}`],
    [[0, 0], `${own} this.f = function() { return c; };`],
    [[0, 0], `${own} kept = function() {};`, "delete kept;"],
    [[0, 1], `${own} kept = function() { c = null; };`, "kept();"],
    [[0, 0], "var c; kept = function() { c = connect(); }; kept(); this.nc = c; start(c);"],
    // From SWF 7 these variables are in registers, which nothing keeps.
    [[0, 0], `with (_root) { x = 1; } ${own}`, "", [6]],
    [[0, 0], `${own} with (_root) { x = 1; }`, "", [6]],
    [[1, 1], `${own} with (_root) { x = 1; }`, "", [8]],
    [[1, 1], "this.nc = connect(); use(this.nc);"],
    [[0, 0], "this.nc = connect(); useKept(this.nc);"],
    // A function holds the `this` of the DefineFunction it was made in, as up to SWF 6, too.
    [[1, 1], `${nc} this.nc.f = function() { this.x = 1; }; this.nc.f();`],
    [[0, 0], `${nc} this.nc.f = function() { kept = function() {}; }; this.nc.f();`, "", [6]],
    [[1, 1], `${nc} this.nc.f = function() { kept = function() {}; }; this.nc.f();`, "", [8]],
    [[0, 1], `${nc} i = setInterval(one, 99999, this.nc);`, "clearInterval(i);"],
    [[0, 1], `${nc} setTimeout(one, 720, this.nc);`],
    [[1, 1], `${nc} setInterval(this.nc, "no", 99999);`],
    [[0, 0], `${nc} o = {}; o.watch("a", one, this.nc);`, `o.unwatch("a");`],
    [[0, 1], `${nc} o = {}; o.watch("a", one, this.nc);`, `o.watch("a", one, 1);`],
  ];
  for (const [stops, open, then = "", versions = [6, 8]] of cases) {
    for (const version of versions) {
      const { audio, log } = device();
      const played = await run(
        `${START}m.open = function() { ${open} }; m.open(); after(function() { m.removeMovieClip(); }, function() { ${then} });`,
        { audio, version },
      );
      // At the look after the clip went.
      await played.tick(9);
      const first = counts(log)[1];
      await played.tick(17);
      const [started, last] = counts(log);
      assert.deepEqual([started, first, last], [1, ...stops], `${version}: ${open} ${then}`);
      played.player.destroy();
    }
  }
});

test("a stream that played nothing as its connection went plays without it", async () => {
  const START = `after = function(f, g) { frame = 0; onEnterFrame = function() { frame++; if (frame == 5) { f(); } if (frame == 10) { g(); } }; };
c = connect(); ns = new NetStream(c); createEmptyMovieClip("m", 1); go = function() { ns.play("long.flv"); };
`;
  const cases: [started: number, stopped: number, source: string][] = [
    [1, 0, "after(function() { c = null; }, go);"],
    [1, 0, "m.nc = c; c = null; after(function() { m.removeMovieClip(); }, go);"],
    [2, 1, "go(); after(function() { ns.close(); c = null; }, go);"],
    // What plays as it goes is closed, whatever it was about to play.
    [1, 1, 'go(); after(function() { c = null; ns.play("both.flv"); }, null);'],
  ];
  for (const [started, stopped, source] of cases) {
    const { audio, log } = device();
    const played = await run(START + source, { audio });
    await played.tick(24);
    assert.deepEqual(counts(log), [started, stopped], source);
    played.player.destroy();
  }
});

test("streams play on past a limit that disables the movie's actions", async () => {
  const { audio, log } = device();
  const played = await run(
    `ns = open(""); v.attachVideo(ns); ns.play("long.flv"); more = function() { more(); };
frame = 0; onEnterFrame = function() { frame++; trace(frame); if (frame == 6) { more(); } };`,
    { audio, placed: [w.videoStream(1, 32, 16), w.place({ character: 1, depth: 1, name: "v" })] },
  );
  await played.tick(8);
  const lines = take(played);
  assert.equal(lines.at(-1), "6");
  const video = played.player.root.children[0] as VideoObject;
  const shown = video.attached?.version ?? 0;
  await played.tick(20);
  assert.deepEqual(take(played), []);
  assert.deepEqual(counts(log), [1, 0]);
  assert.ok(video.attached && video.attached.version > shown + 5);
  played.player.destroy();
});

/** What nothing refers to, collected: V8 may want more than one go at it, each in a turn of its own. */
async function collected(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    gc();
    await new Promise((done) => setTimeout(done, 5));
  }
}

test("a stream that no script has ends once collected, whatever shows or sounds it", async () => {
  const { audio, log } = device();
  const played = await run(
    `createEmptyMovieClip("m", 1);
var drop = function(clip, video, me) { var ns = open(""); ns.onStatus = null; if (clip) { clip.attachAudio(ns); } if (video) { video.attachVideo(ns); } if (me) { ns.me = ns; } ns.play("long.flv"); };
drop(); drop(m); drop(null, v); drop(null, null, true); kept = open(""); kept.play("long.flv");`,
    {
      audio,
      placed: [w.videoStream(1, 32, 16), w.place({ character: 1, depth: 1, name: "v" })],
    },
  );
  await played.tick(5);
  assert.deepEqual(counts(log), [5, 0]);
  await collected();
  await played.tick(1);
  assert.deepEqual(counts(log), [5, 4]);
  assert.equal(played.avm1.streams.size, 1);
  played.player.destroy();
  assert.deepEqual(counts(log), [5, 5]);
});

test("a movie destroyed or stopped for good ends its streams and their fetches", async () => {
  for (const end of ["destroy", "halt"]) {
    const { audio, log } = device();
    const signals: AbortSignal[] = [];
    const played = await playSwf(
      movie(
        `${HEAD}ns = open(""); ns.play("long.flv"); more = open(""); more.play("never.flv"); paused = open(""); paused.play("long.flv"); paused.pause();`,
      ),
      {
        audio,
        fetch(request, signal) {
          signals.push(signal);
          return request.url.includes("never") ? new Promise(() => {}) : files(FILES)(request);
        },
      },
    );
    for (let i = 0; i < 4; i++) {
      await new Promise((done) => setTimeout(done, 1));
      played.player.tick();
    }

    assert.deepEqual([counts(log), played.avm1.streams.size], [[1, 0], 3]);
    if (end === "destroy") {
      played.player.destroy();
    } else {
      played.avm1.halted = true;
    }

    assert.deepEqual([counts(log), signals[1].aborted], [[1, 1], true], end);
    played.player.destroy();
  }
});

test("a stream's objects are of the builtins of the SWF that made it", async () => {
  const child = (version: number) =>
    movie(
      `nc = new NetConnection(); nc.connect(null); ns = new NetStream(nc);
ns.onStatus = function(info) { if (info.code.indexOf("Start") > 0) { trace((info instanceof Object) + " " + info.LEVEL); } };
ns.onMetaData = function(info) { trace((info instanceof Object) + " " + info.WIDTH + " " + info.width); };
ns.play("both.flv");`,
      version,
    );
  for (const [main, loaded] of [
    [6, 8],
    [8, 6],
  ]) {
    const lines = await trace(`createEmptyMovieClip("m", 1).loadMovie("child.swf");`, 8, {
      version: main,
      swfs: { "child.swf": child(loaded) },
    });
    assert.deepEqual(
      lines,
      loaded < 7 ? ["true status", "true 16 16"] : ["true undefined", "true undefined 16"],
    );
  }
});

/** The Video `name` of the root. */
const videoOf = ({ player }: Run, name: string): VideoObject =>
  (player.root as MovieClip).children.find((child) => child.name === name) as VideoObject;

/** The number of the picture `video` shows, -1 for none. */
function shown(video: VideoObject): number {
  const { picture } = video;
  return picture && "pixels" in picture ? numberOf(picture.pixels) : -1;
}

test("a Video keeps the last picture until another comes or clear()", async () => {
  const played = await run(
    `ns = open(""); ns.onStatus = null; ns.onMetaData = null; idle = new NetStream(nc);
size = function() { trace(a.width + "x" + a.height + " " + b.width + "x" + b.height); };
var steps = [
  function() { a.attachVideo(ns); size(); ns.play("long.flv"); },
  function() { size(); a.attachVideo(); a.attachVideo({}); a.attachVideo(nc); },
  function() { a.attachVideo(null); size(); },
  function() { a.attachVideo(ns); },
  function() { a.attachVideo(idle); size(); },
  function() { a.attachVideo(ns); b.attachVideo(ns); size(); },
  function() { size(); b.clear(); },
  function() { ns.play("none.flv"); size(); },
  function() { ns.play("both.flv"); size(); },
  function() { size(); ns.pause(); b.clear(); size(); },
  function() { ns.pause(); },
  function() { ns.close(); size(); },
  function() { ns.play("long.flv"); nc = null; }
];
frame = 0; onEnterFrame = function() { frame++; if (frame % 5 == 1) { steps[(frame - 1) / 5](); } };`,
    {
      placed: ["a", "b"].flatMap((name, i) => [
        w.videoStream(i + 1, 32, 16),
        w.place({ character: i + 1, depth: i + 1, name }),
      ]),
    },
  );
  const steps: [a: string, b: string, sizes: string][] = [];
  const [a, b] = [videoOf(played, "a"), videoOf(played, "b")];
  const step = async (ticks: number) => {
    const before = [shown(a), shown(b)];
    await played.tick(ticks);
    const how = [a, b].map((video, i) =>
      shown(video) < 0 ? "none" : shown(video) === before[i] ? "stands" : "plays",
    );
    return [...how, take(played).join(", ")] as [string, string, string];
  };
  for (let i = 0; i < 13; i++) {
    steps.push([...(await step(1)), ...(await step(4))] as never);
  }

  assert.deepEqual(steps, [
    ["none", "none", "0x0 0x0", "plays", "none", ""],
    // None of these is a value to detach it with, nor another stream.
    ["stands", "none", "32x16 0x0", "plays", "none", ""],
    ["plays", "none", "32x16 0x0", "stands", "none", ""],
    ["plays", "none", "", "plays", "none", ""],
    // One without a picture leaves the last one's there, but not its size.
    ["plays", "none", "0x0 0x0", "stands", "none", ""],
    // The one it was in before keeps it as well.
    ["plays", "plays", "32x16 32x16", "stands", "plays", ""],
    ["stands", "none", "32x16 32x16", "stands", "plays", ""],
    ["stands", "stands", "32x16 0x0", "stands", "stands", ""],
    ["stands", "stands", "32x16 0x0", "stands", "plays", ""],
    ["stands", "none", "32x16 16x16, 32x16 16x16", "stands", "none", ""],
    ["stands", "none", "", "stands", "plays", ""],
    ["stands", "plays", "32x16 16x16", "stands", "stands", ""],
    // Closed with its connection.
    ["stands", "stands", "", "stands", "stands", ""],
  ]);
  played.player.destroy();
});

test("events come between frames, all of one look, then the timers due, then what they queued", async () => {
  let now = 0;
  const swf = w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameRate: 2,
    frameCount: 3,
    tags: [
      actions(
        `${HEAD}ns = open(""); tell = ns.onStatus;
ns.onStatus = function(info) { tell(info); gotoAndStop(info.code == "NetStream.Play.Start" ? 2 : 3); trace("frame " + _currentframe); };
trace("asked"); ns.play("both.flv"); trace("playing");
setInterval(function() { trace("timer"); }, 100); onEnterFrame = function() { trace("enter"); };
stop();`,
        8,
      ),
      w.showFrame(),
      actions(`trace("actions of 2");`, 8),
      w.showFrame(),
      actions(`trace("actions of 3");`, 8),
      w.showFrame(),
      w.end(),
    ],
  });
  const played = await playSwf(swf, { realTime: () => now, fetch: files(FILES) });
  assert.deepEqual(take(played), ["asked", "playing"]);
  await played.avm1.settled();
  assert.deepEqual(take(played), [], "nothing is told as it comes");

  now += 110;
  played.player.advance(110);
  assert.deepEqual(take(played), [
    ...["Play.Start", "frame 2", "Buffer.Full", "frame 3", "meta 16"],
    ...["timer", "actions of 2", "actions of 3"],
  ]);

  // The page reads and calls between the looks, which tells nothing, nor does a look with
  // nothing to tell run what that queued.
  now += 60;
  assert.equal(
    avm1.get(played.player.root.avm1 as avm1.Avm1Object, "ns", 8) instanceof avm1.Avm1Object,
    true,
  );
  (played.player.root as MovieClip).gotoFrame(2);
  now += 10;
  played.player.advance(70);
  assert.deepEqual(take(played), []);
  // A frame is due: the events come before its clips play.
  now += 490;
  played.player.advance(490);
  assert.deepEqual(take(played), [
    "Buffer.Flush",
    "frame 3",
    "actions of 2",
    "actions of 3",
    "timer",
    "enter",
  ]);
  played.player.destroy();
});

test("a stream shows over the frames of a Video's own, and a later one of those over its picture", async () => {
  const lit = videoFile("lit");
  const played = await run(
    `clip.gotoAndStop(1); ns = open(""); ns.onStatus = null; ns.onMetaData = null;
size = function() { trace(clip.v.width + "x" + clip.v.height); };
var steps = [
  function() { size(); clip.v.attachVideo(ns); size(); },
  function() { ns.play("long.flv"); },
  function() { size(); ns.pause(); clip.gotoAndStop(3); size(); },
  function() { ns.pause(); },
  function() { ns.close(); clip.v.attachVideo(null); size(); },
  function() { clip.gotoAndStop(4); size(); },
  function() { clip.v.attachVideo(ns); clip.v.clear(); },
  function() { clip.gotoAndStop(5); },
  function() { ns.play("long.flv"); },
  function() { clip.gotoAndStop(2); },
  function() { clip.v.attachVideo(ns); }
];
frame = 0; onEnterFrame = function() { frame++; if (frame % 4 == 1) { steps[(frame - 1) / 4](); } };`,
    {
      placed: [
        ...videoTags(1, lit, 80, 48),
        videoClip(2, 1, [0, 1, 2, 3, 4, 5]),
        w.place({ character: 2, depth: 1, name: "clip" }),
      ],
    },
  );
  const [clip] = (played.player.root as MovieClip).children as MovieClip[];
  const steps: string[] = [];
  for (let i = 0; i < 11; i++) {
    await played.tick(4);
    const [video] = clip.children as VideoObject[];
    const { picture } = video;
    const what = picture ? (picture.width === 32 ? "stream" : `own ${video.frame}`) : "none";
    steps.push([what, ...take(played)].join(" "));
  }

  assert.deepEqual(steps, [
    "own 0 80x48 0x0",
    "stream",
    "own 2 32x16 32x16",
    "stream",
    "stream 32x16",
    "own 3 80x48",
    "none",
    "own 4",
    "stream",
    // Back is another Video, which has no stream.
    "own 1",
    "stream",
  ]);
  played.player.destroy();
});
