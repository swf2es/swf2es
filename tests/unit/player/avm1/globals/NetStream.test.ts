// NetStream's calls and state from ActionScript 1 and 2. What is expected of
// each is what Flash Player 32 told for the same calls (its projector), but
// for the times, which are told by the test's clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FetchRequest } from "../../../../../packages/player/dist/hosts.js";
import * as w from "../../../../swf-writer.ts";
import { LateCodecs } from "../../media/stream/late-codecs.ts";
import { files, movie, playSwf, take } from "../network.ts";
import { HEAD, run, trace } from "../streams.ts";

test("a file at hand is told in Flash's order, a second Flush before its Stop", async () => {
  for (const version of [6, 7, 8, 9]) {
    const lines = await trace(
      `order = {};
one = function(name) {
  var ns = new NetStream(nc);
  order[name] = "";
  ns.onStatus = function(info) { order[name] += info.code.substr(info.code.lastIndexOf(".") + 1) + " "; };
  ns.onMetaData = function(info) { order[name] += "M(" + info.duration + (this == ns) + arguments.length + ") "; };
  ns.onPlayStatus = function() { order[name] += "never "; };
  ns.play(name + ".flv");
  return ns;
};
a = one("both"); b = one("video"); c = one("sound");
frame = 0;
onEnterFrame = function() { frame++; if (frame == 59) { trace(order.both); trace(order.video); trace(order.sound); } };`,
      60,
      { version },
    );
    assert.deepEqual(lines, [
      "Start Full M(1true1) Flush Flush Stop Empty ",
      "Start Full M(1true1) Flush Flush Stop Full Empty ",
      "Start Full M(0true1) Flush Flush Stop Empty ",
    ]);
  }
});

test("an info has level first, what is about the event, and its code", async () => {
  const lines = await trace(
    `var ns = new NetStream(nc);
ns.onStatus = function(info) { trace(told(info) + (info instanceof Object)); };
ns.seek(1); ns.play("both.flv");
frame = 0; onEnterFrame = function() { frame++; if (frame == 5) { ns.pause(); ns.pause(); ns.seek(0); ns.seek(-2); } if (frame == 9) { ns.seek(5); } };
_root.ns = ns;`,
    12,
  );
  assert.deepEqual(lines, [
    "{level:status,code:NetStream.Play.Start}true",
    "{level:status,code:NetStream.Buffer.Full}true",
    "{level:status,code:NetStream.Buffer.Flush}true",
    "{level:status,code:NetStream.Seek.Failed}true",
    "{level:status,code:NetStream.Seek.Notify}true",
    "{level:status,description:Seek Complete -1,code:NetStream.Seek.Complete}true",
    "{level:status,code:NetStream.Buffer.Full}true",
    "{level:status,code:NetStream.Buffer.Flush}true",
    "{level:error,details:0,code:NetStream.Seek.InvalidTime}true",
    "{level:status,code:NetStream.Buffer.Flush}true",
    "{level:status,code:NetStream.Play.Stop}true",
    "{level:status,code:NetStream.Buffer.Flush}true",
  ]);
});

test("from SWF 12 on a pause and a seek's start are told too, and one Flush fewer", async () => {
  const source = `ns = open(""); ns.play("both.flv");
frame = 0; onEnterFrame = function() { frame++; if (frame == 5) { ns.pause(); ns.pause(); ns.seek(0); } };`;
  const told = async (source: string, version: number, swfs: Record<string, Uint8Array> = {}) =>
    (await trace(source, 40, { version, swfs })).filter(
      (line) => !/^(meta|Buffer.Full)/.test(line),
    );
  const sought = ["Play.Start", "Buffer.Flush", "Seek.Notify", "Seek.Complete", "Buffer.Flush"];
  const over = ["Play.Stop", "Buffer.Empty"];
  const old = [...sought, "Buffer.Flush", ...over];
  assert.deepEqual(await told(source, 10), old);
  assert.deepEqual(await told(source, 11), [...sought, ...over]);
  sought.splice(2, 0, "Pause.Notify", "Unpause.Notify", "SeekStart.Notify");
  const all = [...sought, ...over];
  assert.deepEqual(await told(source, 12), all);

  // By the SWF that made the stream, whatever loads it.
  const load = `createEmptyMovieClip("m", 1).loadMovie("child.swf");`;
  const child = (version: number) => ({ "child.swf": movie(HEAD + source, version) });
  assert.deepEqual(await told(load, 12, child(10)), old);
  assert.deepEqual(await told(load, 10, child(12)), all);
});

test("a script tag calls the method of its name with its values, but none that would stop the stream", async () => {
  const lines = await trace(
    `var ns = open("");
ns.onCuePoint = function(cue) { trace("cue " + told(cue) + (this == ns)); };
ns.onFoo = function() { trace("foo " + arguments.length + " " + arguments.join(" ")); };
ns.play("cues.flv");
var odd = open("odd "); odd.onOdd = function(n, o) { trace("odd " + n + " " + o + " " + arguments.length); };
odd.play("broken.flv");
_root.kept = [ns, odd];`,
    16,
  );
  assert.deepEqual(
    lines.filter((line) => !/Flush|Full|Empty/.test(line)),
    [
      ...["Play.Start", "meta 16", "odd Play.Start", "odd 5 undefined 1"],
      ...["odd Video.DimensionChange", "odd Play.Stop"],
      "cue {parameters:{b:1},time:0.1,name:a}true",
      "foo 4 1 two null true",
      "Play.Stop",
    ],
  );
});

test("a SWF without handlers hears nothing, and one that throws costs the next nothing", async () => {
  const lines = await trace(
    `mute = new NetStream(nc); mute.onStatus = 5; mute.play("cues.flv");
bad = open("bad "); bad.onMetaData = function() { trace("throws"); throw new Error("mine"); };
NetStream.prototype.onFoo = function(n) { trace("inherited " + n + " " + (this == bad)); };
bad.play("cues.flv");`,
    16,
  );
  assert.deepEqual(
    lines.filter((line) => !/Flush|Full|Empty/.test(line)),
    ["bad Play.Start", "throws", "inherited 1 false", "inherited 1 true", "bad Play.Stop"],
  );
});

test("an error a stream has no handler for goes to its connection, else to System", async () => {
  const lines = await trace(
    `System.onStatus = function(info) { trace("system " + short(info) + " " + info.level + (this == System)); };
nc.onStatus = function(info) { trace("connection " + short(info) + (this == nc)); };
a = new NetStream(nc); a.play("none.flv");
other = connect(); b = new NetStream(other); b.onStatus = 5; b.play("none.flv");
c = new NetStream(other); c.play("video.flv");
d = open("own "); d.play("none.flv");
frame = 0; onEnterFrame = function() { frame++; if (frame == 5) { NetStream.prototype.onStatus = function(info) { trace("inherited " + short(info)); }; a.play("none.flv"); } };`,
    8,
  );
  assert.deepEqual(lines, [
    "connection Play.StreamNotFoundtrue",
    "system Play.StreamNotFound errortrue",
    "own Play.StreamNotFound error",
    "inherited Play.StreamNotFound",
  ]);
});

test("a handler's case counts by the main SWF's version, whatever the stream's own", async () => {
  const child = (version: number) =>
    movie(
      `nc = new NetConnection(); nc.connect(null); ns = new NetStream(nc);
ns.onstatus = function(info) { trace("lower " + info.code + " " + (info instanceof Object) + " " + info.CODE); };
ns.play("video.flv");`,
      version,
    );
  const started = async (main: number, loaded: number) => {
    const lines = await trace(`createEmptyMovieClip("m", 1).loadMovie("child.swf");`, 8, {
      version: main,
      swfs: { "child.swf": child(loaded) },
    });
    return lines.filter((line) => line.includes("Start"));
  };
  assert.deepEqual(await started(6, 7), ["lower NetStream.Play.Start true undefined"]);
  assert.deepEqual(await started(7, 6), []);
  assert.deepEqual(await started(8, 7), []);
});

test("play takes a name alone, and nothing before it is heard", async () => {
  const asked: FetchRequest[] = [];
  const lines = await trace(
    `var ns = open("");
ns.pause(); ns.seek(1); ns.play(); ns.play(null); ns.play(false); ns.play(true); ns.play(5); ns.play(new String("both.flv")); ns.play({});
trace(ns.bufferTime + " " + ns.bytesTotal); ns.play("both.flv"); trace(ns.bufferTime + " " + ns.bytesLoaded + " " + ns.bytesTotal);
empty = open("empty "); empty.play("");
frame = 0; onEnterFrame = function() { frame++; if (frame == 6) { trace((ns.time > 0) + " " + ns.videocodec + " " + ns.audiocodec + " " + (ns.bytesLoaded == ns.bytesTotal)); ns.play(null); trace(ns.time > 0); } };
_root.ns = ns;`,
    8,
    { asked },
  );
  assert.deepEqual(lines, [
    "0 0",
    "0.1 0 -1",
    "Play.Start",
    "Buffer.Full",
    "meta 16",
    "empty Play.StreamNotFound error",
    "Buffer.Flush",
    "true 2 6 true",
    "true",
  ]);
  assert.deepEqual(
    asked.map(({ url, purpose, errorBody }) => [url, purpose, errorBody]),
    [["http://example.test/both.flv", "content", true]],
  );
});

test("a file that is none, in a codec not decoded, or with an error's status is told", async () => {
  const played = await run(
    `names = ["none.flv", "page.html", "screen.flv"];
streams = [];
for (i = 0; i < 3; i++) { var ns = open(names[i] + " "); ns.play(names[i]); streams.push(ns); }`,
  );
  const lines = take(await played.tick(8));
  assert.deepEqual(
    ["none.flv", "page.html", "screen.flv"].map((name) =>
      lines.filter((line) => line.startsWith(name)).map((line) => line.slice(name.length + 1)),
    ),
    [
      ["Play.StreamNotFound error"],
      ["Play.StreamNotFound error"],
      ["Play.Start", "Buffer.Full", "Play.Failed", "Play.Stop"],
    ],
  );
  played.player.destroy();
});

test("H.264 and AAC are played with the decoders the movie is given", async () => {
  const kit = new LateCodecs();
  const played = await run(
    `var ns = open(""); video.attachVideo(ns); ns.play("coded.flv"); frame = 0;
onEnterFrame = function() { frame++; if (frame == 12) { trace((ns.decodedFrames > 5) + " " + video.width); } };`,
    {
      codecs: kit.codecs,
      placed: [w.videoStream(1, 16, 16), w.place({ depth: 1, character: 1, name: "video" })],
    },
  );
  await played.tick(30);
  assert.deepEqual(take(played), [
    "Play.Start",
    "Buffer.Full",
    "Video.DimensionChange",
    "Buffer.Flush",
    "true 32",
    "Buffer.Flush",
    "Play.Stop",
    "Buffer.Empty",
  ]);
  // Nothing sounds here: only the pictures are decoded.
  assert.equal(kit.decoded.join(" "), "0 1 2 3 4 5 6 7");
  played.player.destroy();
});

test("an MP4 calls the methods of its handlers, without pictures and matrices", async () => {
  const played = await run(
    `var ns = open(""); var names = ["onMetaData", "onXMPData", "onTextData", "onFoo"];
for (var i = 0; i < 4; i++) { ns[names[i]] = function(name) { return function(o, p) { trace(name + " " + told(o) + " " + p); if (name == "onMetaData") { trace([o instanceof Array, o.length, o.tags instanceof Array, o.tags.length, o.trackinfo.length, o.seekpoints instanceof Array]); } }; }(names[i]); }
ns.play("coded.mp4");`,
    { codecs: new LateCodecs().codecs },
  );
  await played.tick(30);
  const lines = take(played);
  const meta = lines.find((line) => line.startsWith("onMetaData")) as string;
  for (const part of [
    ...["duration:0.8", "moovposition:56", "width:32", "height:16", "videocodecid:avc1"],
    ...["avcprofile:66", "audiocodecid:mp4a", "audiosamplerate:44100", "aacaot:2"],
    ...["1:{offset:\\d+,time:0.4}", "\xa9nam:A title", "covr:0", "sampletype:tx3g"],
  ]) {
    assert.match(meta, new RegExp(`[{,]${part}[,}]`));
  }

  assert.doesNotMatch(meta, /matrix|:undefined/i);
  assert.deepEqual(
    lines.filter((line) => line !== meta),
    [
      ...["Play.Start", "Buffer.Full", "true,0,true,2,4,true"],
      ...["onXMPData {data:<x/>} undefined", "onTextData {trackid:2,text:A text} undefined"],
      ...["Buffer.Flush", "onFoo 1 two", "Buffer.Flush", "Play.Stop", "Buffer.Empty"],
    ],
  );
  played.player.destroy();
});

test("pause toggles, but for true and false, and tells nothing", async () => {
  const lines = await trace(
    `var ns = open(""); ns.play("long.flv");
var steps = [[], [undefined], [true], [true], [1], ["false"], [false], [false], [0], [null]];
frame = 0; last = 0; at = 0;
onEnterFrame = function() {
  frame++;
  if (frame > 4 && frame % 4 == 0) { last = ns.time; }
  if (frame > 4 && frame % 4 == 3) { trace(steps[at - 1] + " " + (ns.time > last ? "plays" : "stands")); }
  if (frame > 4 && frame % 4 == 3) { ns.pause.apply(ns, steps[at]); at++; }
};
_root.ns = ns;`,
    48,
  );
  assert.deepEqual(lines, [
    "Play.Start",
    "Buffer.Full",
    "meta 32",
    "undefined plays",
    " stands",
    "undefined plays",
    "true stands",
    "true stands",
    "1 plays",
    "false stands",
    "false plays",
    "false plays",
    "0 stands",
    "null plays",
  ]);
});

test("setBufferTime and seek take what their version makes a number of", async () => {
  const source = `var ns = open(""); var out = [];
give = function(args) { ns.setBufferTime(3); ns.setBufferTime.apply(ns, args); out.push(ns.bufferTime); };
give([]); give([0]); give([-1]); give(["2.5"]); give([true]); give([0.12345]); give([10000000000]); give(["x"]); give([undefined]); give([null]);
trace(out.join(" ")); ns.bufferTime = 9; ns.setBufferTime(0.1); ns.time = 5; trace(ns.bufferTime + " " + ns.time);
ns.onStatus = function(info) { if (info.code == "NetStream.Seek.Failed") { trace("failed"); } };
ns.play("long.flv");
var tries = [[undefined], [null], [], ["x"], [{}], [-2], [-0.0001], ["1"], [true]];
frame = 0; onEnterFrame = function() { frame++; if (frame > 5 && tries.length > 0) { trace("seek " + tries[0]); ns.seek.apply(ns, tries.shift()); } };
_root.ns = ns;`;
  const LEAST = "3 0.1 0.1 2.5 1 0.123 4294967.295 4294967.295";
  const never = ["seek x", "failed", "seek [object Object]", "failed", "seek -2", "failed"];
  const well = ["seek -0.0001", "seek 1", "seek true"];
  const lines = (version: number) =>
    trace(source, 16, { version }).then((lines) =>
      lines.filter((line) => !line.startsWith("meta")),
    );
  assert.deepEqual(await lines(6), [
    `${LEAST} 0.1 0.1`,
    "0.1 0",
    ...["seek ", "seek null", "seek "],
    ...never,
    ...well,
  ]);
  assert.deepEqual(await lines(8), [
    `${LEAST} 4294967.295 4294967.295`,
    "0.1 0",
    ...["seek undefined", "failed", "seek null", "failed", "seek ", "failed"],
    ...never,
    ...well,
  ]);
});

test("close leaves nothing to tell, in a handler too, and the file can play again", async () => {
  const lines = await trace(
    `state = function() { return ns.time + " " + ns.bufferTime + " " + ns.bufferLength + " " + ns.bytesLoaded + " " + ns.bytesTotal + " " + ns.currentFps + " " + ns.decodedFrames + " " + ns.videocodec + " " + ns.audiocodec; };
ns = open(""); ns.setBufferTime(1); told = ns.onStatus;
ns.onStatus = function(info) { told(info); if (closes) { ns.close(); trace(state()); } };
closes = true; ns.play("both.flv");
frame = 0; onEnterFrame = function() { frame++;
  if (frame == 5) { closes = false; ns.seek(0); ns.pause(); trace(state()); ns.play("both.flv"); }
  if (frame == 10) { trace(ns.time > 0); ns.close(); trace(state()); }
};`,
    14,
  );
  const closed = "0 1 0 0 0 0 0 2048 128";
  assert.deepEqual(lines, [
    ...["Play.Start", closed, closed],
    ...["Play.Start", "Buffer.Full", "meta 16", "Buffer.Flush", "true", closed],
  ]);
});

test("a stream plays on a connection that is local as it is made, and has no state on others", async () => {
  const lines = await trace(
    `var never = new NetConnection(); var closed = connect(); closed.close(); var http = new NetConnection(); http.connect("http://example.test/x");
var streams = [new NetStream(), new NetStream({}), new NetStream(never), new NetStream(closed), new NetStream(http)];
var server = new NetConnection(); server.connect("rtmp://example.test/x"); hear(new NetStream(server), "server ").play("both.flv"); server.onStatus = null;
for (var i = 0; i < 5; i++) { hear(streams[i], i + " "); streams[i].play("both.flv"); streams[i].pause(); streams[i].setBufferTime(2); trace(streams[i].time + " " + streams[i].bufferTime + " " + streams[i].checkPolicyFile); }
later = connect(); late = hear(new NetStream(later), "late "); later.close(); late.play("both.flv");
called = {}; called.f = NetStream; trace(typeof called.f(nc));
_root.streams = streams;`,
    3,
  );
  assert.deepEqual(lines, [
    ...Array.from({ length: 5 }, () => "undefined undefined undefined"),
    "undefined",
    ...["late Play.Start", "late Buffer.Full", "late meta 16"],
  ]);
});

test("checkPolicyFile asks the host for the policy of the file's server", async () => {
  const asked: string[] = [];
  const swf = movie(
    `nc = new NetConnection(); nc.connect(null); ns = new NetStream(nc); trace(ns.checkPolicyFile);
ns.play("a.flv"); ns.checkPolicyFile = 1; trace(ns.checkPolicyFile); ns.play("http://other.test/b/c.flv"); ns.play("");`,
  );
  const played = await playSwf(swf, {
    url: "http://example.test/app.swf",
    fetch: files({}),
    loadPolicyFile: (url) => asked.push(url),
  });
  assert.deepEqual(take(played), ["false", "true"]);
  assert.deepEqual(asked, ["http://other.test/crossdomain.xml"]);
  played.player.destroy();
});
