// flash.net.NetStream from AS3 scripts, through the whole player stepped by
// hand. What is expected of each is what Flash Player 32 told for the same
// calls (its projector), but for the times, which are told by this clock.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../../../oracle/oracle.ts";
import type {
  MovieClip,
  VideoObject,
} from "../../../../../../packages/player/dist/display/display.js";
import type { FetchResult } from "../../../../../../packages/player/dist/hosts.js";
import type { AudioHost, SoundMix } from "../../../../../../packages/player/dist/media/audio.js";
import type { MediaCodecs } from "../../../../../../packages/player/dist/media/codecs.js";
import { loadDecoders } from "../../../../../../packages/player/dist/media/embedded-video.js";
import { Player } from "../../../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";
import { flv, flvTag } from "../../../../../flv-writer.ts";
import { box, mp4 } from "../../../../../mp4-writer.ts";
import { libraryAbcs } from "../../../../../player/libraries.ts";
import { compileScripts } from "../../../../../player/scripts.ts";
import { numbered, scriptTag, streamFile, videoTag } from "../../../../../stream-media.ts";
import * as w from "../../../../../swf-writer.ts";
import { CODED, CODED_MP4, LateCodecs } from "../../../media/stream/late-codecs.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

// Its own: node runs test files at once, and a compile writes its job list into `out`.
const out = fileURLToPath(new URL("../../../../out/player-net-stream/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const cue = (time: number, name: string, ...values: Parameters<typeof scriptTag>[1][]) => ({
  time,
  tag: scriptTag(time, name, ...values),
});

/** 100,000 arrays of AMF0, each the one before's only element. */
const ARRAYS = Array.from({ length: 500_000 }, (_, i) => [0x0a, 0, 0, 0, 1][i % 5]);

/** What a stream may ask for. */
const FILES: Record<string, Uint8Array> = {
  "both.flv": streamFile({ video: 1000, sound: 1100 }),
  "video.flv": streamFile({ video: 1000 }),
  // A picture every 30 ms, where a frame of the SWF is 50.
  "fast.flv": streamFile({ video: 900, frame: 30, key: 300 }),
  "sound.flv": streamFile({ sound: 1000 }),
  "long.flv": streamFile({ video: 9000, sound: 9000, width: 32, height: 16 }),
  "cues.flv": streamFile({
    video: 500,
    more: [
      cue(0, "onXMPData", { data: "x" }),
      cue(200, "onCuePoint", { name: "a", time: 0.2, parameters: { b: [] as never } }),
      cue(300, "onFoo", 1, "two", null, true),
      cue(300, "onStatus", { code: "no" }),
    ],
  }),
  "screen.flv": flv([0, 100, 200].map((time) => videoTag(time, new Uint8Array(9), { codec: 3 }))),
  "coded.flv": CODED,
  "coded.mp4": CODED_MP4,
  "cut.mp4": CODED_MP4.slice(0, 500),
  "foreign.mp4": mp4([{ scale: 1000, entries: [box("hvc1")], samples: [] }]),
  "broken.flv": flv([
    // An object whose second value is cut.
    flvTag(18, [2, 0, 5, ...new TextEncoder().encode("onOdd"), 3, 0, 1, 97, 0, 1, 2]),
    videoTag(0, numbered(1)),
  ]),
  // An array in an array, and so on, deeper than any stack.
  "deep.flv": flv([
    flvTag(18, [2, 0, 5, ...new TextEncoder().encode("onOdd"), ...ARRAYS]),
    videoTag(0, numbered(1)),
    scriptTag(0, "onFoo", 1),
  ]),
  // What would stop the stream that plays it, a client of itself, a tenth of a second in.
  "stops.flv": streamFile({
    video: 500,
    more: ["pause", "close", "seek", "Play", "onStatus"].map((name) => cue(100, name, 0)),
  }),
  "page.html": new TextEncoder().encode("<html>Not here</html>"),
};

/** An Array's or an Object's values by name, those in it too, each Array and class named. */
const TOLD = `
var told:Function = function(value:*):String {
  if (value is ByteArray) { return "bytes " + value.length + " at " + value.position; }
  if (typeof value != "object" || value is Matrix) { return String(value); }
  var all:Array = [];
  for (var name:String in value) { all.push(name + "=" + told(value[name])); }
  all.sort();
  return (value is Array ? "Array" + value.length : "") + "{" + all.join(" ") + "}";
};
`;

/** What every script starts with: a connected stream that tells everything. */
const HEAD = `
var frame:int = 0;
var log:Function = function(...args):void { trace(frame + " " + args.join(" ")); };
addEventListener("enterFrame", function(e:Event):void { frame++; });
// A client that has the names.
var client:Function = function(names:Array):Object {
  var c:Object = {};
  for each (var name:String in names) { c[name] = teller(name); }
  return c;
};
var teller:Function = function(name:String):Function {
  return function(...args):void { log(name, JSON.stringify(args)); };
};
var hook:Function = function(ns:NetStream):void {
  ns.addEventListener("netStatus", function(e:NetStatusEvent):void {
    log(e.info.code.replace("NetStream.", ""), e.info.level == "status" ? "" : e.info.level);
  });
  ns.addEventListener("asyncError", function(e:AsyncErrorEvent):void { log("asyncError", e.text, "|", e.error); });
};
var open:Function = function(names:Array = null):NetStream {
  var nc:NetConnection = new NetConnection();
  nc.connect(null);
  var ns:NetStream = new NetStream(nc);
  hook(ns);
  ns.client = client(names || ["onMetaData", "onPlayStatus"]);
  return ns;
};
var fails:Function = function(what:String, f:Function):void {
  try { f(); log(what, "went well"); } catch (e:Error) { log(what, e); }
};
var after:Function = function(frames:int, f:Function):void {
  addEventListener("enterFrame", function(e:Event):void { if (--frames == 0) { f(); } });
};
`;

const SCRIPTS: Record<string, string> = {
  Orders: `var order:Object = {};
var names:Array = ["both", "video", "sound"];
for each (var name:String in names) {
  var ns:NetStream = open();
  order[name] = "";
  ns.client = {
    name: name,
    onMetaData: function(info:Object):void { order[this.name] += "M(" + info.duration + ") "; },
    onPlayStatus: function(info:Object):void { order[this.name] += info.code + "/" + info.level + " "; }
  };
  ns.addEventListener("netStatus", function(e:NetStatusEvent):void {
    order[NetStream(e.target).client.name] += e.info.code.replace(/.*\\./, "") + " ";
  });
  ns.play(name + ".flv");
}
after(59, function():void { for each (var name:String in names) { trace("order", name, order[name]); } });`,
  CodedMp4: `${TOLD}var ns:NetStream = open();
var c:Object = {};
for each (var name:String in ["onMetaData", "onXMPData", "onTextData", "onFoo"]) { c[name] = function(name:String):Function { return function(...args):void { trace(name + " " + told(args)); if (name == "onMetaData") { trace("the same " + (ns.info.metaData === args[0])); } }; }(name); }
c.onPlayStatus = function(info:Object):void {};
ns.client = c;
ns.addEventListener("mediaTypeData", function(e:NetDataEvent):void { trace("data " + e.timestamp + " " + e.info.handler); });
ns.play("coded.mp4");`,
  NoMp4: `open().play("cut.mp4"); open().play("foreign.mp4");`,
  Loop: `var ns:NetStream = open(); var rounds:int = 0;
ns.addEventListener("netStatus", function(e:NetStatusEvent):void { if (e.info.code == "NetStream.Play.Stop" && ++rounds < 4) { ns.seek(0); } });
ns.play("video.flv");`,
  Clients: `var ns:NetStream;
var give:Function = function(name:String, c:Object):void { ns = open(); if (c) { ns.client = c; } log(name, ns.client === c); ns.play("cues.flv"); };
give("plain", {});
after(25, function():void { ns.close(); give("wrong", { onMetaData: 5, onXMPData: null, onCuePoint: function(a:*, b:*):void { log("none"); }, onFoo: function(a:*, b:*, c:*, d:*, e:* = "more"):void { log("foo", a, b, c, d, e); }, onPlayStatus: function(info:Object):void { throw new Error("mine", 77); } }); });
after(50, function():void { ns.close(); var nc:NetConnection = new NetConnection(); nc.connect(null); ns = new NetStream(nc); hook(ns); log("itself", ns.client === ns); ns.play("cues.flv"); });`,
  Itself: `var nc:NetConnection = new NetConnection(); nc.connect(null); var ns:NetStream = new NetStream(nc); hook(ns); ns.play("stops.flv");`,
  Heir: `var nc:NetConnection = new NetConnection(); nc.connect(null); var ns:NetStream = new Own(nc); hook(ns); ns.play("video.flv");`,
  Fast: `var nc:NetConnection = new NetConnection(); nc.connect(null); var ns:NetStream = new NetStream(nc);
ns.client = {}; ns.addEventListener("asyncError", function(e:Event):void {}); ns.play("fast.flv");
var video:Video = new Video(16, 16); video.attachNetStream(ns); addChild(video);`,
  Unheard: `var nc:NetConnection = new NetConnection(); nc.connect(null); var ns:NetStream = new NetStream(nc); ns.play("video.flv");
var none:NetStream = new NetStream(nc); none.play("none.flv");`,
  Refusals: `var nc:NetConnection = new NetConnection();
fails("no connection", function():void { new NetStream(null); });
fails("not connected", function():void { new NetStream(nc); });
nc.connect(null); var ns:NetStream = new NetStream(nc);
for each (var c:* in [null, undefined, 3, true, "abc"]) { fails("client " + c, function():void { ns.client = c; }); }
ns.client = Sprite; log(ns.client);
fails("no name", function():void { ns.play(); });
fails("undefined", function():void { ns.play(undefined); });
fails("true", function():void { ns.play(true); });
fails("append", function():void { ns.appendBytes(new ByteArray()); });
fails("action", function():void { ns.appendBytesAction("resetBegin"); });
fails("play2", function():void { ns.play2(null); });
fails("no stream", function():void { ns.play2(new NetStreamPlayOptions()); });
log(ns.time, ns.bufferTime, ns.bufferLength, ns.bytesLoaded, ns.bytesTotal, ns.currentFPS, ns.decodedFrames, ns.videoCodec, ns.audioCodec, ns.objectEncoding, ns.checkPolicyFile, ns.liveDelay);
log(ns.bufferTimeMax, ns.backBufferTime, ns.backBufferLength, ns.maxPauseBufferTime, ns.useHardwareDecoder, ns.inBufferSeek);
ns.inBufferSeek = true; ns.bufferTimeMax = 5; log(ns.inBufferSeek, ns.bufferTimeMax);
for each (var seconds:Number in [1.9996, -1, NaN, 1e9, 0.3]) { ns.backBufferTime = seconds; ns.maxPauseBufferTime = seconds; ns.bufferTime = seconds; log(ns.backBufferTime, ns.maxPauseBufferTime, ns.bufferTime); }
ns.bufferTime = 0.1;
ns.soundTransform = new SoundTransform(0.333, 0.5);
log(ns.soundTransform.volume, ns.soundTransform.pan, ns.soundTransform.leftToLeft, ns.soundTransform.rightToRight);
ns.soundTransform = null; log(ns.soundTransform.volume);
ns.checkPolicyFile = true; log(ns.checkPolicyFile);
ns.pause(); ns.resume(); ns.togglePause(); ns.seek(1); ns.close(); ns.receiveAudio(false); ns.receiveVideo(false); ns.receiveVideoFPS(5); ns.step(1);
log(new Early(nc).said);`,
  Given: `var ns:NetStream = open(["onMetaData", "onPlayStatus", "onSeekPoint"]);
var video:Video = new Video(16, 16); video.attachNetStream(ns); addChild(video);
ns.addEventListener("mediaTypeData", function(e:NetDataEvent):void { log("data", e.timestamp, e.info.handler); });
var loader:URLLoader = new URLLoader(); loader.dataFormat = "binary"; loader.load(new URLRequest("video.flv"));
loader.addEventListener("complete", function(e:Event):void {
  var bytes:ByteArray = loader.data;
  ns.play(null);
  // In two pieces, the array used again for the second.
  var piece:ByteArray = new ByteArray();
  piece.writeBytes(bytes, 0, 300); ns.appendBytes(piece); log("at", piece.position, piece.length);
  piece.clear(); piece.writeBytes(bytes, 300); ns.appendBytes(piece); piece.clear();
  log(ns.bufferLength, ns.bytesLoaded, ns.bytesTotal, ns.info.byteCount, ns.info.uri, ns.info.videoBufferLength);
  fails("null", function():void { ns.appendBytes(null); });
  for each (var action:* in ["resetbegin", "", null]) { fails("action " + action, function():void { ns.appendBytesAction(action); }); }
  ns.appendBytes(new ByteArray());
  ns.appendBytesAction(NetStreamAppendBytesAction.END_SEQUENCE);
  after(25, function():void {
    log(ns.time, video.videoWidth);
    ns.seek(0.5);
    ns.appendBytesAction(NetStreamAppendBytesAction.RESET_BEGIN);
    // What its client throws comes out of the call, with all the bytes taken.
    ns.client = { onSeekPoint: function(...args):void { throw new Error("mine " + args, 7); }, onMetaData: teller("onMetaData") };
    fails("thrower", function():void { ns.appendBytes(bytes); });
    log(ns.bufferLength);
  });
  after(28, function():void {
    for each (var c:Object in [{}, new Point(), ns, { onSeekPoint: 5 }]) { ns.client = c; ns.appendBytesAction("resetBegin"); fails("client " + getQualifiedClassName(c), function():void { ns.appendBytes(bytes); }); }
    log(ns.bufferLength);
    var options:NetStreamPlayOptions = new NetStreamPlayOptions(); options.streamName = "both.flv"; options.transition = "switch"; options.start = 5;
    ns.client = client(["onMetaData"]);
    ns.play2(options);
    fails("while a file plays", function():void { ns.appendBytes(bytes); });
  });
});`,
  Shown: `var ns:NetStream = open(); var first:Video = new Video(100, 100); var second:Video = new Video(100, 100); addChild(first); addChild(second); second.x = 100;
var size:Function = function(what:String):void { log(what, first.videoWidth, first.videoHeight, second.videoWidth, second.videoHeight, ns.time); };
first.attachNetStream(ns); size("before"); ns.play("long.flv");
ns.client = { onMetaData: function(info:Object):void { size("metadata"); } };
after(10, function():void { size("playing"); second.attachNetStream(ns); size("second"); });
after(12, function():void { second.attachNetStream(null); size("none"); first.attachNetStream(ns); });
after(14, function():void { first.clear(); size("cleared"); });
after(20, function():void { ns.close(); size("closed"); });
after(22, function():void { ns.dispose(); size("disposed"); });`,
  Info: `var ns:NetStream = open(["onMetaData", "onPlayStatus"]); ns.addEventListener("mediaTypeData", function(e:NetDataEvent):void { log("data", e.timestamp, e.info.handler, JSON.stringify(e.info.args)); });
log(ns.info.resourceName, ns.info.metaData); ns.play("both.flv");
after(10, function():void { var i:NetStreamInfo = ns.info; log(i.resourceName, i.metaData.width, i.audioBufferByteLength, i.videoBufferByteLength > 0, i.audioBufferLength.toFixed(1), i.videoBufferLength.toFixed(1), i.playbackBytesPerSecond > 0, i.droppedFrames, i.isLive, i is NetStreamInfo); log(ns.videoCodec, ns.audioCodec, ns.bytesLoaded, ns.bytesTotal, ns.decodedFrames); });
after(30, function():void { ns.close(); log(ns.info.resourceName, ns.info.metaData, ns.videoCodec, ns.audioCodec); });`,
  Data: `var ns:NetStream = open(["onMetaData", "onXMPData", "onCuePoint", "onFoo", "onStatus", "onOdd"]); ns.play("cues.flv");
after(25, function():void { ns.play("broken.flv"); });
after(30, function():void { ns.play("deep.flv"); });`,
  Frames: `var ns:NetStream = open(); addEventListener("exitFrame", function(e:Event):void { log("exit"); });
ns.addEventListener("netStatus", function(e:NetStatusEvent):void { if (e.info.code == "NetStream.Play.Start") { ns.pause(); log("after pause"); ns.resume(); } });
after(3, function():void { log("play"); ns.play("both.flv"); log("played"); });
after(6, function():void { ns.seek(0); log("sought"); });`,
  Failures: `var names:Array = ["none.flv", "page.html", "screen.flv", ""];
for each (var name:String in names) { var ns:NetStream = open(); ns.play(name); }`,
  Coded: `var ns:NetStream = open(); var video:Video = new Video(); video.attachNetStream(ns); addChild(video); ns.play("coded.flv");
after(12, function():void { log(ns.videoCodec, ns.audioCodec, ns.decodedFrames > 5, video.videoWidth, video.videoHeight); });`,
  Mixed: `var ns:NetStream = open(); ns.soundTransform = new SoundTransform(0.5); ns.play("long.flv");
after(10, function():void { SoundMixer.soundTransform = new SoundTransform(0.5, -1); log("mixer"); });
after(12, function():void { ns.soundTransform = new SoundTransform(1); log("own"); });
after(14, function():void { SoundMixer.stopAll(); log("stopped", ns.time > 0); });
after(20, function():void { ns.pause(); ns.resume(); log("again"); });
after(24, function():void { ns.close(); });`,
  Child: `var ns:NetStream = open(["onMetaData"]); ns.play("long.flv"); addEventListener("enterFrame", function(e:Event):void { if (frame % 10 == 0) { trace("child", ns.time); } });`,
  Ends: `var nc:NetConnection = new NetConnection(); nc.connect(null);
var ns:NetStream = new NetStream(nc); hook(ns); ns.play("both.flv");
after(12, function():void { ns.pause(); ns.resume(); ns.seek(0); });`,
  LoadsOld: `var loader:Loader = new Loader(); loader.load(new URLRequest("ends10.swf")); addChild(loader);`,
  LoadsNew: `var loader:Loader = new Loader(); loader.load(new URLRequest("ends32.swf")); addChild(loader);`,
  Parent: `var loader:Loader = new Loader(); loader.load(new URLRequest("child.swf")); addChild(loader);
after(22, function():void { trace("unload"); loader.unloadAndStop(); });`,
  // The listener and the client live on, with all they know; the stream is known to nobody but a Video.
  Dropped: `var videos:Array = []; var hear:Function = function(e:NetStatusEvent):void {}; var hears:Object = client(["onMetaData"]);
var drop:Function = function(pauses:Boolean, video:Video):void {
  var nc:NetConnection = new NetConnection(); nc.connect(null); var ns:NetStream = new NetStream(nc);
  ns.addEventListener("netStatus", hear); ns.client = hears; ns.play("long.flv");
  if (video) { video.attachNetStream(ns); }
  if (pauses) { ns.addEventListener("netStatus", function(e:NetStatusEvent):void { if (e.info.code == "NetStream.Buffer.Full") { ns.pause(); } }); }
};
drop(false, null); drop(true, null); videos.push(new Video()); drop(false, videos[0]); drop(false, new Video());
after(20, function():void { videos[0].attachNetStream(null); });`,
  Unloads: `var loaders:Array = [new Loader(), new Loader()];
for each (var loader:Loader in loaders) { loader.load(new URLRequest("quiet.swf")); addChild(loader); }
after(20, function():void { trace("unload"); loaders[0].unload(); loaders[1].load(new URLRequest("empty.swf")); });`,
  Dead: `var ns:NetStream = open(); ns.play("long.flv");`,
};

/** SWFs without HEAD: one that listens for a frame's events lives on, unloaded or not, and so does its stream. */
const CHILDREN: Record<string, string> = {
  Quiet: `var nc:NetConnection = new NetConnection(); nc.connect(null); var ns:NetStream = new NetStream(nc);
var video:Video = new Video(16, 16); video.attachNetStream(ns); addChild(video);
ns.client = { onMetaData: function(info:Object):void { trace("quiet", ns.time); } };
ns.addEventListener("netStatus", function(e:NetStatusEvent):void { ns.bufferTime = 1; });
ns.play("long.flv");`,
  Empty: `trace("empty");`,
};

const source = (name: string): string => `package {
  import flash.display.*; import flash.events.*; import flash.geom.*; import flash.media.*; import flash.net.*; import flash.utils.*;
  public dynamic class ${name} extends Sprite {
    public function ${name}() {
      ${CHILDREN[name] ?? HEAD + SCRIPTS[name]}
    }
  }
}
import flash.net.*;
class Own extends NetStream {
  public function Own(nc:NetConnection) { super(nc); }
}
class Early extends NetStream {
  public var said:String;
  public function Early(nc:NetConnection) {
    try { pause(); said = "nothing"; } catch (e:Error) { said = String(e); }
    super(nc);
  }
}`;

const swfs = new Map<string, Uint8Array>();
if (!skip) {
  const abcs = compileScripts(
    Object.keys({ ...SCRIPTS, ...CHILDREN }).map((name) => ({ name, source: source(name) })),
    out,
  );
  for (const [name, abc] of abcs) {
    swfs.set(
      name,
      w.swf({
        version: 32,
        width: 200,
        height: 100,
        frameRate: 20,
        frameCount: 1,
        tags: [
          w.fileAttributes(true),
          w.doAbc(abc, name),
          w.symbolClass([[0, name]]),
          w.showFrame(),
          w.end(),
        ],
      }),
    );
  }

  await loadDecoders();
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

const players: Player[] = [];
after(() => {
  for (const player of players) {
    player.destroy();
  }
});

interface Run {
  lines: string[];
  warnings: string[];
  uncaught: string[];
  requests: string[];
  player: Player;
  tick(times: number): Promise<void>;
}

/** Plays the script `name` for `ticks` frames of 50 ms. */
async function run(
  name: string,
  ticks: number,
  audio: AudioHost | null = null,
  realTime: (() => number) | null = null,
  version = 32,
  codecs: MediaCodecs | null = null,
): Promise<Run> {
  const lines: string[] = [];
  const warnings: string[] = [];
  const uncaught: string[] = [];
  const requests: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime,
    debugger: true,
    audio,
    codecs,
    url: "http://example.test/app.swf",
    warn: (message) => warnings.push(message),
    onUncaught: (e) =>
      uncaught.push(e instanceof Error ? `${e.stack}` : scripting.rt.toString(e as avm2.Value)),
    async fetch(request): Promise<FetchResult> {
      requests.push(request.url);

      const file = request.url.split("/").at(-1) as string;
      // A number at the end is the version it is to have.
      const swf = /^(.)(.*?)(\d*)\.swf$/.exec(file);
      const bytes = swf ? swfs.get(swf[1].toUpperCase() + swf[2])?.slice() : FILES[file];
      if (bytes && swf?.[3]) {
        bytes[3] = Number(swf[3]);
      }

      return { bytes: bytes ?? new Uint8Array(0), status: bytes ? 200 : 404, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs());
  const swf = (swfs.get(name) as Uint8Array).slice();
  swf[3] = version;
  const player = new Player(swf, scripting);
  players.push(player);
  await player.start();
  const tick = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await scripting.settled();
      player.tick();
    }
  };
  await tick(ticks);
  return { lines, warnings, uncaught, requests, player, tick };
}

/** A device that logs its streams' mixes and stops. */
function device(): { audio: AudioHost; log: string[] } {
  const log: string[] = [];
  const show = ({ volume, leftToLeft, rightToLeft, rightToRight }: SoundMix) =>
    [volume, leftToLeft, rightToLeft, rightToRight].map((n) => Math.round(n * 100) / 100).join(",");
  const audio: AudioHost = {
    decode: () => Promise.reject(new Error("not a stream")),
    stream(mix) {
      log.push(`open ${show(mix)}`);
      return {
        positionMs: 0,
        append: () => {},
        finish: () => {},
        stop: () => log.push("stop"),
        setMix: (mix) => log.push(`mix ${show(mix)}`),
      };
    },
  };
  return { audio, log };
}

/** `lines` without the frame each starts with. */
const bare = (lines: string[]): string[] =>
  lines.map((line) => line.replace(/^\d+ /, "").trimEnd());

test("a file at hand is told in Flash's order: both, pictures alone and sound alone", {
  skip,
}, async () => {
  const { lines, uncaught } = await run("Orders", 60);
  assert.deepEqual(uncaught, []);
  assert.deepEqual(lines.slice(-3), [
    "order both Start Full M(1) Flush Stop NetStream.Play.Complete/status Empty ",
    "order video Start Full M(1) Flush Stop NetStream.Play.Complete/status Full Empty ",
    "order sound Start Full M(0) Flush Stop NetStream.Play.Complete/status Empty ",
  ]);
});

test("seek(0) in Play.Stop's handler plays it again and again", { skip }, async () => {
  const { lines } = await run("Loop", 100);
  const told = bare(lines);
  const count = (what: string) => told.filter((line) => line.startsWith(what)).length;
  assert.deepEqual(
    [
      "Play.Start",
      "onMetaData",
      "Play.Stop",
      "SeekStart.Notify",
      "Seek.Complete",
      "onPlayStatus",
    ].map(count),
    [1, 4, 4, 3, 3, 1],
  );
  assert.deepEqual(told.slice(-4), [
    "Play.Stop",
    'onPlayStatus [{"code":"NetStream.Play.Complete","level":"status"}]',
    "Buffer.Full",
    "Buffer.Empty",
  ]);
});

test("a client without a handler, with none that can be called, or that fails gives an asyncError", {
  skip,
}, async () => {
  const { lines, uncaught } = await run("Clients", 80);
  assert.deepEqual(uncaught, []);
  const [plain, wrong, itself] = bare(lines)
    .join("\n")
    .split(/^(?=plain|wrong|itself)/m)
    .map((part) => part.trim().split("\n"));
  const status = [
    "Play.Start",
    "Buffer.Full",
    "Buffer.Flush",
    "Play.Stop",
    "Buffer.Full",
    "Buffer.Empty",
  ];
  assert.deepEqual(plain, ["plain true", ...status]);
  const failed = (handler: string, error: string) =>
    `asyncError Error #2095: flash.net.NetStream was unable to invoke callback ${handler}. | ${error}`;
  // Which function it was is told by a name the compiler gave it.
  const events = (lines: string[]) =>
    lines
      .filter((line) => !status.includes(line))
      .map((line) => line.replace(/ on \S+\(\)/, " on F()"));
  assert.deepEqual(events(wrong), [
    "wrong true",
    failed("onMetaData", "TypeError: Error #1006: value is not a function."),
    failed("onXMPData", "TypeError: Error #1006: value is not a function."),
    failed(
      "onCuePoint",
      "ArgumentError: Error #1063: Argument count mismatch on F(). Expected 2, got 1.",
    ),
    "foo 1 two  true more",
    failed("onPlayStatus", "Error: mine"),
  ]);
  const missing = (handler: string) =>
    failed(
      handler,
      `ReferenceError: Error #1069: Property ${handler} not found on flash.net.NetStream and there is no default value.`,
    );
  assert.deepEqual(events(itself), [
    "itself true",
    ...["onMetaData", "onXMPData", "onCuePoint", "onFoo", "onPlayStatus"].map(missing),
  ]);
});

test("a file cannot stop the stream that is its own client, nor is that told", {
  skip,
}, async () => {
  const { lines, uncaught } = await run("Itself", 20);
  assert.deepEqual(uncaught, []);
  const missing = (name: string) =>
    `asyncError Error #2095: flash.net.NetStream was unable to invoke callback ${name}. | ReferenceError: Error #1069: Property ${name} not found on flash.net.NetStream and there is no default value.`;
  assert.deepEqual(bare(lines), [
    "Play.Start",
    "Buffer.Full",
    missing("onMetaData"),
    "Buffer.Flush",
    "Play.Stop",
    missing("onPlayStatus"),
    "Buffer.Full",
    "Buffer.Empty",
  ]);
});

test("a call that fails names the stream's own class", { skip }, async () => {
  const { lines } = await run("Heir", 10);
  // As Flash Player 32 does: "FilePrivateNS:Name.Class", where the other errors have it so.
  const [failed] = bare(lines).filter((line) => line.startsWith("asyncError"));
  assert.match(
    failed,
    /^asyncError Error #2095: (\S+Own) was unable to invoke callback onMetaData\. .* onMetaData not found on \1 and /,
  );
});

test("without a listener an asyncError is an uncaught error, and so is a status that is one", {
  skip,
}, async () => {
  const { uncaught } = await run("Unheard", 40);
  const unheard = (handler: string) =>
    `Error #2044: Unhandled AsyncErrorEvent:. text=Error #2095: flash.net.NetStream was unable to invoke callback ${handler}. error=ReferenceError: Error #1069: Property ${handler} not found on flash.net.NetStream and there is no default value.`;
  assert.deepEqual(
    uncaught.map((text) => text.split("\n")[0].replace(/^Error: /, "")).sort(),
    [
      unheard("onMetaData"),
      unheard("onPlayStatus"),
      "Error #2044: Unhandled NetStatusEvent:. level=error, code=NetStream.Play.StreamNotFound",
    ].sort(),
  );
});

test("an older SWF is told less of a stream, and misses no onPlayStatus: the root's version counts", {
  skip,
}, async () => {
  // The client is the stream itself, which has neither onMetaData nor onPlayStatus.
  const told = async (name: string, version: number): Promise<string[]> => {
    const { lines, uncaught } = await run(name, 80, null, null, version);
    assert.deepEqual(uncaught, []);
    return bare(lines)
      .filter((line) => !/onMetaData|^Buffer.Full/.test(line))
      .map((line) => line.replace(/^asyncError .* (on\w+)\. .*/, "asyncError $1"));
  };
  const sought = ["Play.Start", "Buffer.Flush", "Seek.Notify", "Seek.Complete", "Buffer.Flush"];
  const old = [...sought, "Buffer.Flush", "Play.Stop", "Buffer.Empty"];
  assert.deepEqual(await told("Ends", 10), old);
  assert.deepEqual(await told("LoadsNew", 10), old);
  assert.deepEqual(await told("Ends", 11), [...sought, "Play.Stop", "Buffer.Empty"]);
  sought.splice(2, 0, "Pause.Notify", "Unpause.Notify", "SeekStart.Notify");
  const all = [...sought, "Play.Stop", "asyncError onPlayStatus", "Buffer.Empty"];
  assert.deepEqual(await told("Ends", 12), all);
  assert.deepEqual(await told("LoadsOld", 32), all);
});

test("what a stream refuses, and what it says before it plays", { skip }, async () => {
  const { lines, uncaught } = await run("Refusals", 3);
  assert.deepEqual(uncaught, []);
  assert.deepEqual(bare(lines), [
    "no connection TypeError: Error #2007: Parameter connection must be non-null.",
    "not connected ArgumentError: Error #2126: NetConnection object must be connected.",
    ...["null", "undefined", "3", "true", "abc"].map(
      (client) => `client ${client} TypeError: Error #2004: One of the parameters is invalid.`,
    ),
    "[class Sprite]",
    "no name ArgumentError: Error #2001: Too few arguments were specified; got 0, 1 expected.",
    "undefined went well",
    "true went well",
    "append TypeError: Error #2004: One of the parameters is invalid.",
    "action TypeError: Error #2004: One of the parameters is invalid.",
    "play2 ArgumentError: Error #2001: Too few arguments were specified; got 0, 1 expected.",
    "no stream went well",
    "0 0 0 0 0 0 0 2048 128 3 false 0",
    "0 30 0 600 true false",
    "false 0",
    "1.999 1.999 1.999",
    "0 0 0.1",
    "0 0 4294967.295",
    "3567587.328 3567587.328 4294967.295",
    "0.3 0.3 0.3",
    "0.33 0.51 0.7 1.22",
    "1",
    "true",
    "ArgumentError: Error #2154: The NetStream Object is invalid.  This may be due to a failed NetConnection.",
  ]);
});

test("a script gives a stream the bytes of an FLV it loaded itself, and is told where it may seek to", {
  skip,
}, async () => {
  const { lines, warnings, requests, uncaught } = await run("Given", 40);
  assert.deepEqual([warnings, uncaught], [[], []]);
  assert.equal(requests.length, 2);
  const invalid = "TypeError: Error #2004: One of the parameters is invalid.";
  const given = [
    'onMetaData [{"width":16,"height":16,"duration":1}]',
    "data 0 onMetaData",
    "Buffer.Full",
  ];
  assert.deepEqual(bare(lines), [
    "onSeekPoint [0,97]",
    "at 300 300",
    "0.9 0 0 0  0.9",
    `null ${invalid}`,
    `action resetbegin ${invalid}`,
    `action  ${invalid}`,
    `action null ${invalid}`,
    ...given,
    "Buffer.Flush",
    "Buffer.Full",
    "Buffer.Empty",
    "0.9 16",
    "SeekStart.Notify",
    "thrower Error: mine 0,97",
    "0.9",
    "Seek.Notify",
    ...given,
    // Only a client that has the name hears it, and no asyncError tells of one that has not.
    "client Object went well",
    "client flash.geom::Point went well",
    "client flash.net::NetStream went well",
    "client Object TypeError: Error #1006: onSeekPoint is not a function.",
    "4.4",
    `while a file plays ${invalid}`,
    "Play.Start",
    "Buffer.Full",
    ...given.slice(0, 2),
    "Buffer.Flush",
  ]);
});

test("a stream shows in one Video, whose size is its file's, and close() leaves its last picture", {
  skip,
}, async () => {
  const { lines, uncaught, player, tick } = await run("Shown", 11);
  const shown = () =>
    (player.root as MovieClip).children.map((child) => !!(child as VideoObject).source?.picture);
  const seen = [shown()];
  for (const frames of [2, 2, 5, 2]) {
    await tick(frames);
    seen.push(shown());
  }

  assert.deepEqual(uncaught, []);
  // Attached to the second, to the first again, cleared and playing on, closed, disposed.
  assert.deepEqual(seen, [
    [false, true],
    [true, false],
    [true, false],
    [true, false],
    [false, false],
  ]);
  assert.deepEqual(
    bare(lines)
      .filter((line) => !/^(Play|Buffer|on)/.test(line))
      .map((line) => line.replace(/ [\d.]+$/, "")),
    [
      "before 0 0 0 0",
      "metadata 32 16 0 0",
      "playing 32 16 0 0",
      "second 32 16 32 16",
      "none 32 16 32 16",
      "cleared 32 16 32 16",
      "closed 32 16 32 16",
      "disposed 0 0 32 16",
    ],
  );
});

test("up to SWF 14 a Video keeps its last picture once its stream is taken off", {
  skip,
}, async () => {
  for (const [version, kept] of [
    [14, true],
    [15, false],
  ] as const) {
    const { player, tick } = await run("Shown", 9, null, null, version);
    const [first, second] = (player.root as MovieClip).children as VideoObject[];
    // The second has it from frame 10 to 12.
    await tick(2);
    assert.deepEqual([first.picture !== null, second.picture !== null], [kept, true]);
    await tick(2);
    assert.deepEqual([first.picture !== null, second.picture !== null], [true, kept]);
  }
});

test("a picture that comes between frames asks for no redraw", { skip }, async () => {
  let now = 0;
  const { player } = await run("Fast", 1, null, () => now);
  const source = () =>
    (player.root as MovieClip).children
      .map((child) => (child as VideoObject).source)
      .find((source) => source);
  let between = 0;
  for (let i = 0; i < 80; i++) {
    const [version, changes] = [source()?.version, player.changes];
    // The files' bytes come by promises.
    await new Promise((done) => setImmediate(done));
    now += 10;
    const played = player.advance(10);
    assert.equal(player.changes, changes + played);
    if (played === 0 && source()?.version !== version) {
      between++;
    }
  }

  assert.ok(between > 5, `${between} pictures between frames`);
});

test("info tells the file, its metadata and what is read ahead", { skip }, async () => {
  const { lines, uncaught } = await run("Info", 35);
  assert.deepEqual(uncaught, []);
  const size = FILES["both.flv"].length;
  const meta = '[{"height":16,"duration":1,"width":16}]';
  const told = bare(lines).filter((line) => !/^(Play|Buffer)/.test(line));
  assert.deepEqual(
    told.map((line) => line.replace(/\[\{"[a-z]+":[\d,"a-z:]+\}\]/, "META")),
    [
      "",
      "onMetaData META",
      "data 0 onMetaData META",
      told[3],
      `2 6 ${size} ${size} 6`,
      'onPlayStatus [{"code":"NetStream.Play.Complete","level":"status"}]',
      "  2 6",
    ],
  );
  assert.equal(meta.length, told[1].length - "onMetaData ".length);
  assert.match(
    told[3],
    /^http:\/\/example\.test\/both\.flv 16 \d+ true 0\.\d 0\.\d true 0 false true$/,
  );
});

test("script tags come at their time with their values, onStatus not, a broken one as far as it goes", {
  skip,
}, async () => {
  const { lines, uncaught } = await run("Data", 40);
  assert.deepEqual(uncaught, []);
  const told = lines.filter((line) => / on(?!Meta)/.test(line));
  assert.deepEqual(
    told.map((line) => line.replace(/^\d+ /, "")),
    [
      'onXMPData [{"data":"x"}]',
      told[1].replace(/^\d+ /, ""),
      'onFoo [1,"two",null,true]',
      "onOdd []",
      "onOdd []",
      "onFoo [1]",
    ],
  );
  assert.match(told[1], /^\d+ onCuePoint \[\{.*"name":"a".*\}\]$/);
  const [cue, foo] = [1, 2].map((i) => Number.parseInt(told[i], 10));
  assert.ok(foo - cue === 2, `two frames of 50 ms between them: ${cue} and ${foo}`);
});

test("events come between frames, none inside a script but those Flash tells in the call", {
  skip,
}, async () => {
  const { lines } = await run("Frames", 9);
  const meta = 'onMetaData [{"width":16,"height":16,"duration":1}]';
  const from = lines.findIndex((line) => line.endsWith("play"));
  assert.deepEqual(bare(lines).slice(from, from + 20), [
    "play",
    "played",
    "exit",
    "Play.Start",
    "Pause.Notify",
    "after pause",
    "Unpause.Notify",
    "Buffer.Full",
    meta,
    "exit",
    "exit",
    "SeekStart.Notify",
    "sought",
    "exit",
    "Seek.Notify",
    "Seek.Complete",
    meta,
    "Buffer.Full",
    "exit",
    "exit",
  ]);
});

test("a file that is none, or in a codec not decoded, is told, and the codec's name once", {
  skip,
}, async () => {
  const { lines, warnings, requests } = await run("Failures", 10);
  assert.deepEqual(
    bare(lines)
      .filter((line) => line.startsWith("Play"))
      .sort(),
    [
      "Play.Failed",
      "Play.Start",
      "Play.Stop",
      "Play.Stop",
      "Play.StreamNotFound error",
      "Play.StreamNotFound error",
      "Play.StreamNotFound error",
    ],
  );
  const lost = "did not load:";
  assert.deepEqual(
    warnings
      .sort()
      .map((line) => line.replace(/ is in Screen Video, not supported yet: .*/, " screen")),
    [
      "swf2es: a NetStream's file screen",
      `swf2es: a NetStream's file without a name ${lost} no answer came, or not all of it`,
      `swf2es: http://example.test/none.flv ${lost} the server answered 404`,
      `swf2es: http://example.test/page.html ${lost} it is no FLV or MP4 file`,
    ],
  );
  assert.deepEqual(
    requests,
    ["none.flv", "page.html", "screen.flv"].map((name) => `http://example.test/${name}`),
  );
});

test("H.264 and AAC are played with the decoders the player is given, and without them unseen", {
  skip,
}, async () => {
  const kit = new LateCodecs();
  const { audio, log } = device();
  const shown = await run("Coded", 30, audio, null, 32, kit.codecs);
  assert.deepEqual(bare(shown.lines), [
    "Play.Start",
    "Buffer.Full",
    "Video.DimensionChange",
    "Buffer.Flush",
    "7 10 true 32 16",
    "Play.Stop",
    'onPlayStatus [{"code":"NetStream.Play.Complete","level":"status"}]',
    "Buffer.Empty",
  ]);
  assert.deepEqual([shown.warnings, log.length > 0], [[], true]);
  assert.equal(kit.decoded.filter((n) => n < 100).join(" "), "0 1 2 3 4 5 6 7");
  assert.ok(kit.decoded.includes(100), "and the sound");

  const unseen = await run("Coded", 30);
  assert.ok(bare(unseen.lines).includes("7 10 false 0 0"), unseen.lines.join("\n"));
  assert.equal(bare(unseen.lines).at(-1), "Buffer.Empty");
  assert.equal(unseen.warnings.length, 1);
  assert.match(
    unseen.warnings[0],
    /is in H\.264, and its pictures are not shown: there is no WebCo/,
  );
});

test("an MP4's client gets what its index says as objects, text and script data at their times", {
  skip,
}, async () => {
  const { lines, warnings } = await run("CodedMp4", 30, null, null, 32, new LateCodecs().codecs);
  const straight = "(a=1, b=0, c=0, d=1, tx=0, ty=0)";
  const track = (length: number, timescale: number, description: string) =>
    `{language=und length=${length} sampledescription=Array1{0={${description}}} timescale=${timescale}}`;
  const meta = [
    ...["aacaot=2", "audiochannels=1", "audiocodecid=mp4a", "audiosamplerate=44100"],
    ...["avclevel=30", "avcprofile=66", "duration=0.8", "height=16", "moovposition=56"],
    ...[`movieHeaderBoxMatrix=${straight}`],
    `seekpoints=Array2{0={offset=N time=0} 1={offset=N time=0.4}}`,
    `tags=Array0{covr=Array1{0=bytes 3 at 0} \xa9nam=A title}`,
    `trackHeaderBoxMatrix=Array1{0=${straight}}`,
    `trackinfo=Array4{0=${track(800, 1000, "sampletype=avc1")} 1=${track(34816, 44100, "sampletype=mp4a")} 2=TEXT 3=${track(800, 1000, "sampletype=amf0")}}`,
    ...["videocodecid=avc1", "videoframerate=10", "width=32"],
  ].join(" ");
  const short = bare(lines).map((line) =>
    line
      .replace(/offset=\d+/g, "offset=N")
      .replace(/2=\{language=und length=800 .*? timescale=1000\}(?= 3=)/, "2=TEXT"),
  );
  assert.deepEqual(short, [
    ...["Play.Start", "Buffer.Full"],
    ...[`onMetaData Array1{0=Array0{${meta}}}`, "the same true", "data 0 onMetaData"],
    ...["onXMPData Array1{0=Array0{data=<x/>}}", "data 0 onXMPData"],
    ...["onTextData Array1{0=Array0{text=A text trackid=2}}", "data 0 onTextData"],
    ...["Buffer.Flush", "onFoo Array2{0=1 1=two}", "data 0.4 onFoo", "Play.Stop", "Buffer.Empty"],
  ]);
  assert.deepEqual(warnings, []);
});

test("an MP4 whose index is not whole, or has nothing that plays, is told as such", {
  skip,
}, async () => {
  const { lines, warnings, uncaught } = await run("NoMp4", 5);
  assert.deepEqual(bare(lines), ["Play.FileStructureInvalid", "Play.NoSupportedTrackFound"]);
  assert.deepEqual([warnings.length, uncaught], [2, []]);
});

test("a stream's volume and the mixer's are its sound's, and stopAll silences it", {
  skip,
}, async () => {
  const { audio, log } = device();
  const { uncaught } = await run("Mixed", 30, audio);
  assert.deepEqual(uncaught, []);
  assert.deepEqual(
    log.filter((line, i) => line !== log[i - 1]),
    [
      "open 0.5,1,0,1",
      "mix 0.25,1.41,0,0",
      "mix 0.5,1.41,0,0",
      "stop",
      "open 0.5,1.41,0,0",
      "stop",
    ],
  );
});

test("a stream ends with the SWF that made it, and with the player", { skip }, async () => {
  const { audio, log } = device();
  const { lines, uncaught, tick } = await run("Parent", 20, audio);
  assert.deepEqual(uncaught, []);
  assert.deepEqual(log, ["open 1,1,0,1"]);
  assert.ok(
    lines.some((line) => /^child [1-9.0]+$/.test(line)),
    lines.join("\n"),
  );
  await tick(20);
  assert.deepEqual([lines.at(-1), log.at(-1)], ["unload", "stop"]);
  await tick(20);
  assert.equal(log.length, 2);

  const dead = device();
  const { player } = await run("Dead", 5, dead.audio);
  assert.equal(dead.log.length, 1);
  player.destroy();
  assert.deepEqual(dead.log, ["open 1,1,0,1", "stop"]);
});

/** What nothing refers to, collected: V8 may want more than one go at it, each in a turn of its own. */
async function collected(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    gc();
    await new Promise((done) => setTimeout(done, 5));
  }
}

test("a stream only its listeners know ends once collected, and one that a Video has plays on", {
  skip,
}, async () => {
  const { audio, log } = device();
  const { player, uncaught, tick } = await run("Dropped", 10, audio);
  const { streams } = player.scripting as Scripting;
  const count = (what: string) => log.filter((line) => line.startsWith(what)).length;
  assert.deepEqual([count("open"), count("stop")], [4, 1], "one is paused");
  await collected();
  await tick(1);
  assert.deepEqual([count("open"), count("stop")], [4, 3], "the Video's plays on");
  assert.equal((streams as unknown as { owners: Map<unknown, unknown> }).owners.size, 1);

  await tick(12);
  await collected();
  await tick(1);
  assert.equal(count("stop"), 4, "until the Video shows it no more");
  assert.deepEqual(uncaught, []);
});

test("the streams of a SWF unloaded or replaced end once that is collected", { skip }, async () => {
  const { audio, log } = device();
  const { lines, uncaught, tick } = await run("Unloads", 18, audio);
  assert.deepEqual(log.splice(0), ["open 1,1,0,1", "open 1,1,0,1"]);
  await tick(8);
  assert.deepEqual(lines, ["quiet 0", "quiet 0", "unload", "empty"]);
  await collected();
  await tick(1);
  assert.deepEqual(log.splice(0), ["stop", "stop"]);
  assert.deepEqual(uncaught, []);
});
