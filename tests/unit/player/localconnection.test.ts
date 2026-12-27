// LocalConnection's observable behavior, including the VM boundary and unloads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { LocalConnections } from "../../../packages/player/dist/localconnection.js";
import { Player } from "../../../packages/player/dist/player.js";
import { Scripting } from "../../../packages/player/dist/scripting.js";
import { flashAssembler, script } from "../../avm1-script.ts";
import { bare } from "../../player/cases.ts";
import { libraryAbcs } from "../../player/libraries.ts";
import { compileScripts } from "../../player/scripts.ts";
import * as w from "../../swf-writer.ts";
import { movie, play, take } from "./avm1/network.ts";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const out = fileURLToPath(new URL("../out/localconnection/", import.meta.url));

test("AVM1 connections snapshot arguments, preserve references and cycles, and deliver status before the method", async () => {
  const played = await play(
    `var r=new LocalConnection(); var s=new LocalConnection();
r.take=function(a,b) {trace("take " + a.x + " " + (a==b) + " " + (a.self==a));};
s.onStatus=function(info) {trace("status " + info.level);};
trace(r.connect("_copy") + " " + new LocalConnection().connect("_COPY"));
var a={x:1};a.self=a;trace(s.send("_copy","take",a,a));a.x=2;
trace(s.send("_copy","send") + " " + s.send("", "take") + " " + s.send(3,"take"));`,
  );
  assert.deepEqual(take(played), ["true false", "true", "false false false"]);
  await played.deliver();
  assert.deepEqual(take(played), ["status status", "take 1 true true"]);
  played.player.destroy();
});

test("an XML takes a place among a message's references, the last argument written first, and none as it is read", async () => {
  // Flash Player 32, AVM1 to AVM1: an object sent twice after an XML argument arrives as
  // itself; after an XML property, the reference lands one object on, as AVM1's reader counts
  // no XML where the writer did (the corpus's amf0_serde_suite's ref_*_is_exact: false).
  // A reference to nothing read is undefined, or as an argument what is in the one after it
  // (its localconnection_xml_reference_slot_behavior).
  const played = await play(
    `var r=new LocalConnection(); var s=new LocalConnection();
r.top=function(x,a,b) {trace("top " + x.firstChild.nodeName + " " + a.v + " " + b.v + " " + (a==b));};
r.nest=function(p) {trace("nest " + p.c.v);};
r.one=function(p) {trace("one " + p.a.firstChild.nodeName + " " + p.b);};
r.before=function(p,x) {trace("before " + (p.a===p) + " " + x);};
r.after=function(x,p) {trace("after " + (x===p) + " " + p.a);};
r.twice=function(x,y) {trace("twice " + x + " " + (x===y));};
r.connect("_xml");
var o={v:1}; var o2={v:2};
trace(s.send("_xml","top",new XML("<root/>"),o,o));
var p=new Object(); p.x=new XML("<root/>"); p.a=o; p.b=o2; p.c=o;
s.send("_xml","nest",p);
var x=new XML("<root/>"); var q=new Object(); q.a=x; q.b=x;
s.send("_xml","one",q); s.send("_xml","before",q,x); s.send("_xml","after",x,q); s.send("_xml","twice",x,x);`,
  );
  assert.deepEqual(take(played), ["true"]);
  await played.deliver();
  assert.deepEqual(take(played), [
    "top root 1 1 true",
    "nest 2",
    "one root undefined",
    "before true <root />",
    "after true <root />",
    "twice <root /> true",
  ]);
  played.player.destroy();
});

test("a message's dates and XML are of the classes _global names, a script's constructors run after the method", async () => {
  // The corpus's localconnection_deserialize_* and localconnection_xml_unavailable.
  const send = 's.send("_c","take",{a:new D(1),b:new D(2)},new D(3),x);';
  const cases: [string, string, string[]][] = [
    [
      // One lookup a date, a getter's, the last argument's first.
      `function S(){n++;this.n=n;trace("new "+this.v+" "+arguments.length);} S.prototype.k="s";
add.call(_global,"Date",function(){trace("get");return S;},null);`,
      "o.a.v='a';o.b.v='b';d.v='d';trace(o.a.k+o.a.n+(o.a.getTime==undefined));",
      ["get", "get", "get", "sundefinedtrue", "new a 0", "new b 0", "new d 0"],
    ],
    [
      // One that throws ends those left, and is told as undefined.
      'function S(){n++;trace(n);if(n==2){__op("Throw","x");}} _global.Date=S;',
      "",
      ["1", "2", "Warning: Uncaught exception, undefined"],
    ],
    [
      'function S(){trace("new");} _global.Date=S;',
      '__op("Throw","m");',
      ["Warning: Uncaught exception, m"],
    ],
    ["_global.Date={};", "trace(o.a+' '+d);", ["undefined undefined"]],
    [
      "_global.Date=S;add.call(_global,'Date',function(){__op('Throw','g');},null);",
      "trace(o.a+' '+d);",
      [...new Array(3).fill("Warning: Uncaught exception, g"), "undefined undefined"],
    ],
    [
      "_global.Date=flash.filters.BlurFilter;",
      "trace(o.a.blurX+' '+D.prototype.getTime.call(d));",
      ["4 undefined"],
    ],
    ["ASSetPropFlags(_global,'Date',0x4000);", "trace(D.prototype.getTime.call(d));", ["3"]],
    [
      "_global.XML=undefined;",
      "trace(typeof y+' '+(y instanceof X)+' '+y.toString+' '+y.firstChild);",
      ["object false undefined undefined"],
    ],
    [
      "function S(){trace('new');} S.prototype={k:1,__proto__:X.prototype}; _global.XML=S;",
      "trace(y.k+' '+y);",
      ["1 <a />"],
    ],
  ];
  for (const [change, body, expected] of cases) {
    const played = await play(
      `var D=Date; var X=XML; var x=new XML("<a/>"); var n=0; var add=Object.prototype.addProperty;
var r=new LocalConnection(); var s=new LocalConnection(); r.connect("_c"); r.take=function(o,d,y){${body}}; ${change} ${send}`,
      { warnings: true },
    );
    take(played);
    await played.deliver();
    assert.deepEqual(take(played), expected, change);
    played.player.destroy();
  }
});

test("an XML whose attribute's toString throws is sent whole, no script called after, then the throw goes on", async () => {
  // The corpus's localconnection_serialize_strict_array_xml_stringification_error, an XMLNode
  // that is no document undefined (its localconnection_serialize_xml_node).
  const played = await play(
    `var r=new LocalConnection(); var s=new LocalConnection(); r.connect("_x");
r.take=function(a,b,c){trace(a);trace(b);trace(c);};
var o=new Object(); o.toString=function(){trace("o");return "o";}; var t=new Object(); t.toString=function(){trace("t");__op("Throw","e");};
var a=new XML("<a/>"); var b=new XML("<b/>");
a.firstChild.attributes.o=o; a.firstChild.attributes.p=[1,2]; a.firstChild.attributes.q=new Object(); a.firstChild.attributes.r="r";
b.firstChild.attributes.t=t; b.firstChild.attributes.f=o;
s.send("_x","take",a,b,new XMLNode(1,"c")); trace("not run");`,
    { warnings: true },
  );
  await played.deliver();
  assert.deepEqual(take(played), [
    "o",
    "t",
    "Warning: Uncaught exception, e",
    '<a r="r" q="[object Object]" p="1,2" o="[type Object]" />',
    '<b f="o" t="[type Object]" />',
    "undefined",
  ]);
  played.player.destroy();
});

test("an array arrives with its holes, its order and its length, as Flash Player 32's", async () => {
  // Each array as made, and as for..in lists it on the other side.
  const cases: [string, string][] = [
    ["var a=[1,2,3];", "3: 2=3 1=2 0=1"],
    ["var a=[];", "0:"],
    ["var a=[];a[3]='s';", "4: 3=s"],
    ["var a=[undefined,undefined,'s'];", "3: 2=s 1=undefined 0=undefined"],
    ["var a=new Array(5);", "5:"],
    ["var a=[1,2];a.length=4;", "4: 1=2 0=1"],
    ["var a=[1,2,3];delete a[1];", "3: 2=3 0=1"],
    ["var a=[1,2,3];delete a[2];", "3: 1=2 0=1"],
    ["var a=[];a[1]='b';a[0]='a';", "2: 0=a 1=b"],
    ["var a=['a','b'];a[0]='c';", "2: 1=b 0=c"],
    ["var a=[1,function(){},3];", "3: 2=3 0=1"],
    ["var a=[1,2];a.x=function(){};", "2: 1=2 0=1"],
    ["var a=[1,2,3];ASSetPropFlags(a,'1',1);", "3: 2=3 0=1"],
    ["var a=[];a[2]=1;a.meta='ok';", "3: meta=ok 2=1"],
    // What a getter was put over, never what it gives.
    ["var a=['a','b'];a.addProperty('1',function(){return 'got';},null);", "2: 1=b 0=a"],
    ["var a=['a'];a.addProperty('1',function(){return 'got';},null);", "2: 1=undefined 0=a"],
    ["var a={x:1,length:0};a.addProperty('x',function(){return 'got';},null);", "0: x=1 length=0"],
    ["var a=[1,2];a.length=-1;", "-1:"],
    ["var a=[];a[2]=1;a=[a,a];a=(a[0]===a[1])?a[1]:null;", "3: 2=1"],
  ];
  const played = await play(
    `var r=new LocalConnection(); var s=new LocalConnection(); r.connect("_holes");
r.take=function(a){var t=a.length + ":"; for(var k in a){t+=" " + k + "=" + a[k];} trace(t);};
r.same=function(o,a){trace((a[0]===a[1]) + " " + (o.a===a[0]) + " " + a[0].length + " " + a[0].hasOwnProperty("0"));};
${cases.map(([made]) => `${made} s.send("_holes","take",a);`).join("\n")}
var a=[];a[1]=1; s.send("_holes","same",{a:a},[a,a]);`,
  );
  await played.deliver();
  for (let i = 0; i < cases.length; i++) {
    played.player.tick();
    await played.deliver();
  }

  assert.deepEqual(take(played), [...cases.map(([, expected]) => expected), "true true 2 false"]);
  played.player.destroy();
});

test("an array crosses between AVM1 and AS3 with its holes", async () => {
  const registry = new LocalConnections();
  const s = new Scripting(await createCodegen(wasm), {
    url: "file:///t/main.swf",
    localConnections: registry,
    audio: null,
    realTime: null,
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const host = new Player(movie("", 15, true), s);
  await host.start();
  const rt = s.rt;
  const connection = () => rt.construct(rt.classNamed("flash.net::LocalConnection"));
  const taken: unknown[] = [];
  const receiver = connection();
  const client = rt.newObject([
    "take",
    rt.newFunctionObject((a: avm2.AsObject) => {
      const array = a.$a as unknown[];
      taken.push([array.length, Object.entries(array)]);
    }, null),
  ]);
  rt.setProperty(receiver, rt.publicName("client"), client);
  rt.callProperty(receiver, rt.publicName("connect"), "_as3holes");
  const played = await play(
    `var r=new LocalConnection(); r.connect("_avm1holes");
r.take=function(a){var t=a.length + ":"; for(var k in a){t+=" " + k + "=" + a[k];} trace(t);};
var s=new LocalConnection(); var a=[];a[3]="s"; s.send("_as3holes","take",a);
s.send("_as3holes","take",[undefined,"s"]); s.send("_as3holes","take",[1,function(){},3]); s.send("_as3holes","take",new Array(5));`,
    { localConnections: registry },
  );
  await played.deliver();
  assert.deepEqual(taken, [
    [4, [["3", "s"]]],
    [
      2,
      [
        ["0", undefined],
        ["1", "s"],
      ],
    ],
    [
      3,
      [
        ["0", 1],
        ["2", 3],
      ],
    ],
    [5, []],
  ]);

  const sender = connection();
  const send = (array: unknown[]) =>
    rt.callProperty(sender, rt.publicName("send"), "_avm1holes", "take", rt.newArray(array));
  const holes: unknown[] = [1, 2, 3];
  delete holes[1];
  send(holes);
  send([undefined, "s"]);
  send([1, 2]);
  host.tick();
  assert.deepEqual(take(played), ["3: 2=3 0=1", "2: 1=s 0=undefined", "2: 1=2 0=1"]);
  played.player.destroy();
  host.destroy();
});

test("a receiver must exist at send and delivery, and a replacement receives the queued message", async () => {
  const played = await play(
    `var s=new LocalConnection();s.onStatus=function(i){trace(i.level);};
var a=new LocalConnection();var b=new LocalConnection();b.take=function(){trace("replacement");};
s.send("_late","take");a.connect("_late");
a.close();a.connect("_busy");s.send("_busy","take");a.close();b.connect("_busy");
a.connect("_closed");s.send("_closed","take");a.close();`,
  );
  await played.deliver();
  assert.deepEqual(take(played), ["error", "status", "replacement", "error"]);
  played.player.destroy();
});

test("AVM1 domain callbacks gate cross-domain and insecure delivery", async () => {
  const registry = new LocalConnections();
  const receiver = await play(
    `var r=new LocalConnection();r.connect("_gate");
r.take=function(n){trace("take " + n);};
r.allowDomain=function(domain){trace("domain " + domain);return domain=="other.test";};
r.allowInsecureDomain=function(domain){trace("insecure " + domain);return false;};`,
    { url: "https://receiver.test/a.swf", localConnections: registry },
  );
  const secure = await play(
    `var s=new LocalConnection();s.onStatus=function(i){trace(i.level);};s.send("_gate","take",1);`,
    { url: "https://other.test/b.swf", localConnections: registry },
  );
  await secure.deliver();
  assert.deepEqual(take(secure), ["status"]);
  assert.deepEqual(take(receiver), ["domain other.test", "take 1"]);
  const insecure = await play(
    `var s=new LocalConnection();s.onStatus=function(i){trace(i.level);};s.send("_gate","take",2);`,
    { url: "http://other.test/b.swf", localConnections: registry },
  );
  await insecure.deliver();
  assert.deepEqual(take(insecure), ["status"]);
  assert.deepEqual(take(receiver), ["insecure other.test"]);
  receiver.player.destroy();
  secure.player.destroy();
  insecure.player.destroy();
});

test("destroy unregisters receivers and discards queued messages", async () => {
  const registry = new LocalConnections();
  const first = await play(
    `var r=new LocalConnection();trace(r.connect("_cleanup"));r.take=function(){trace("never");};r.send("_cleanup","take");`,
    { localConnections: registry },
  );
  first.player.destroy();
  await first.deliver();
  assert.deepEqual(take(first), ["true"]);
  const second = await play(`trace(new LocalConnection().connect("_cleanup"));`, {
    localConnections: registry,
  });
  assert.deepEqual(take(second), ["true"]);
  second.player.destroy();
});

test("AVM1 rejects oversized UTF-8 strings and arrays without queueing delivery", async () => {
  const played = await play(`var r=new LocalConnection();r.connect("_limit");
r.take=function(value){trace("take " + value.length);};
r.onStatus=function(info){trace(info.level);};
var huge="x";for(var i=0;i<16;i++){huge+=huge;}
var utf="\u20ac";for(var j=0;j<14;j++){utf+=utf;}
var full=[];for(var k=0;k<50000;k++){full.push(1);}
trace(r.send("_limit","take",huge));
trace(r.send("_limit","take",utf));
trace(r.send("_limit","take",full));
trace(r.send("_limit","take",huge.substr(0,10000)));
trace(r.send("_limit","take",new Array(50000)));
full=[];full[2000000]=1;trace(r.send("_limit","take",full));`);
  // An array is no larger than what is in it (Flash Player 32).
  assert.deepEqual(take(played), ["false", "false", "false", "true", "true", "true"]);
  await played.deliver();
  assert.deepEqual(take(played), [
    "status",
    "take 10000",
    "status",
    "take 50000",
    "status",
    "take 2000001",
  ]);
  played.player.destroy();
});

test("AS3 allow lists admit only permitted domains and protocols from AVM1", async () => {
  const registry = new LocalConnections();
  const lines: number[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    url: "https://receiver.test/main.swf",
    localConnections: registry,
    audio: null,
    realTime: null,
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const receiver = s.rt.construct(s.rt.classNamed("flash.net::LocalConnection"));
  s.rt.setProperty(
    receiver,
    s.rt.publicName("client"),
    s.rt.newObject(["take", s.rt.newFunctionObject((n: number) => lines.push(n), null)]),
  );
  s.rt.callProperty(receiver, s.rt.publicName("connect"), "_domains");
  const send = async (url: string, n: number) => {
    const played = await play(`var s=new LocalConnection();s.send("_domains","take",${n});`, {
      url,
      localConnections: registry,
    });
    await played.deliver();
    assert.deepEqual(played.errors, []);
    played.player.destroy();
  };
  await send("https://receiver.test/a.swf", 1);
  await send("https://other.test/a.swf", 2);
  s.rt.callProperty(receiver, s.rt.publicName("allowDomain"), "other.test");
  await send("https://other.test/a.swf", 3);
  await send("http://other.test/a.swf", 4);
  s.rt.callProperty(receiver, s.rt.publicName("allowInsecureDomain"), "other.test");
  await send("http://other.test/a.swf", 5);
  await send("https://unrelated.test/a.swf", 6);
  assert.deepEqual(lines, [1, 3, 5]);
  s.destroy();
});

test("AS3 copies messages and reports size, status and receiver errors through the public API", async () => {
  const source = readFileSync(new URL("./LocalRules.as", import.meta.url), "utf8");
  const abc = compileScripts([{ name: "LocalRules", source }], out).get("LocalRules") as Uint8Array;
  const lines: string[] = [],
    errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    url: "file:///test.swf",
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
    audio: null,
    realTime: null,
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "LocalRules"), s);
  await player.start();
  player.tick();
  assert.deepEqual(errors, []);
  assert.deepEqual(lines, [
    "size 2084",
    "locked 3316",
    "status status",
    "copy 1 true",
    "status status",
    "async receiver",
    "status error",
    "status status",
    "modern 42 root",
    "status status",
    "external 7",
    "status status",
    "copy 3 false",
  ]);
  player.destroy();
});

test("a frame delivers 16 LocalConnection messages at most, the rest in the frames after", async () => {
  const source = `package {
import flash.display.Sprite;import flash.net.LocalConnection;
public class LocalRate extends Sprite {
 public var got:Array = [];
 private var r:LocalConnection = new LocalConnection(); private var s:LocalConnection = new LocalConnection();
 public function LocalRate() {
  r.client = {take: function(n:int):void {got.push(n);}, chain: function(n:int):void {got.push(n);s.send("_rate","chain",n + 1);}};
  r.connect("_rate");
 }
 public function burst():void {for (var i:int = 0; i < 40; i++) {s.send("_rate","take",i);}}
 public function chain():void {got = [];s.send("_rate","chain",0);}
 public function taken():String {return got.length + " " + got[0] + " " + got[got.length - 1];}
}}
`;
  const abc = compileScripts([{ name: "LocalRate", source }], out).get("LocalRate") as Uint8Array;
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    url: "file:///test.swf",
    onUncaught: (error) => errors.push(error),
    audio: null,
    realTime: null,
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "LocalRate"), s);
  await player.start();
  const root = player.root.object as avm2.AsObject;
  const taken = () => s.rt.callProperty(root, s.rt.publicName("taken"));
  // Forty sent at once: sixteen a frame, in the order sent.
  s.rt.callProperty(root, s.rt.publicName("burst"));
  const burst: unknown[] = [];
  for (let i = 0; i < 3; i++) {
    player.tick();
    burst.push(taken());
  }
  assert.deepEqual(burst, ["16 0 15", "32 0 31", "40 0 39"]);
  // A handler that sends again for ever: sixteen hops a frame, the chain carried over.
  s.rt.callProperty(root, s.rt.publicName("chain"));
  const chain: unknown[] = [];
  for (let i = 0; i < 2; i++) {
    player.tick();
    chain.push(taken());
  }
  assert.deepEqual(chain, ["16 0 15", "32 0 31"]);
  assert.deepEqual(errors, []);
  player.destroy();
});

test("an AVM1 handler's queued actions run after it, and an unloaded movie that quits is let go of", async () => {
  const actions = (source: string) =>
    w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]);
  // Two frames: the handler's gotoAndStop enters the second, whose script
  // runs after the handler and in its frame, as adl and Flash Player 32
  // trace it: "go at N", "go after N 2", "frame 2 script at N".
  const child = w.swf({
    version: 8,
    width: 20,
    height: 20,
    frameCount: 2,
    tags: [
      actions(`var ticks = 0;
onEnterFrame = function() { ticks++; };
var r = new LocalConnection();
r.go = function() { trace("go at " + ticks); gotoAndStop(2); trace("go after " + ticks + " " + _currentframe); };
r.quit = function() { fscommand("quit"); };
r.connect("_frames");
stop();`),
      w.showFrame(),
      actions(`trace("frame 2 script at " + ticks);`),
      w.showFrame(),
      w.end(),
    ],
  });
  const source = `package {
import flash.display.Sprite;import flash.display.Loader;import flash.net.LocalConnection;import flash.net.URLRequest;
public class LocalFrames extends Sprite {
 public var loader:Loader = new Loader(); public var s:LocalConnection = new LocalConnection();
 public function LocalFrames() {addChild(loader);loader.load(new URLRequest("child.swf"));}
 public function retake():String {try {new LocalConnection().connect("_frames");return "connected";} catch (e:Error) {return e.message;} return "";}
}}
`;
  const abc = compileScripts([{ name: "LocalFrames", source }], out).get(
    "LocalFrames",
  ) as Uint8Array;
  const lines: string[] = [];
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    url: "https://example.test/main.swf",
    fetch: async () => ({ bytes: child, status: 200, headers: [] }),
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
    audio: null,
    realTime: null,
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "LocalFrames"), s);
  await player.start();
  await s.settled();
  for (let i = 0; i < 3; i++) {
    player.tick();
    await s.settled();
  }

  const root = player.root.object as avm2.AsObject;
  const sender = s.rt.getProperty(root, s.rt.publicName("s"));
  const send = (method: string) =>
    s.rt.callProperty(sender, s.rt.publicName("send"), "_frames", method);
  send("go");
  player.tick();
  const at = /^go at (\d+)$/.exec(lines[0] ?? "")?.[1];
  assert.deepEqual(lines, [`go at ${at}`, `go after ${at} 2`, `frame 2 script at ${at}`]);
  // Unloaded, it keeps its name until fscommand("quit") stops it for good.
  const loader = s.rt.getProperty(root, s.rt.publicName("loader"));
  s.rt.callProperty(loader, s.rt.publicName("unloadAndStop"));
  player.tick();
  assert.match(String(s.rt.callProperty(root, s.rt.publicName("retake"))), /#2082/);
  send("quit");
  player.tick();
  player.tick();
  assert.equal(s.rt.callProperty(root, s.rt.publicName("retake")), "connected");
  assert.deepEqual(errors, []);
  player.destroy();
});

for (const fromBytes of [true, false]) {
  test(`an AS3 Loader's ${fromBytes ? "loadBytes" : "load"} runs AVM1 scripts whose connections outlive unload`, async () => {
    const name = fromBytes ? "LocalMixed" : "LocalMixedURL";
    const child = movie(
      `var r=new LocalConnection();r.connect("_as1");r.shut=function(){r.close();};
r.take=function(a,b,list) {trace("as1 " + a.x + " " + (a==b) + " " + (a.self==a) + " " + list.label + " " + list.length + " " + (list[0]==a));
 var reply=new LocalConnection();var arr=[a];arr.label="reply";reply.send("_as3","answer",new Date(123),new XML("<root/>"),arr,arr);};`,
    );
    const source = `package {
import flash.display.Sprite;import flash.display.Loader;import flash.events.Event;import flash.events.StatusEvent;
import flash.net.LocalConnection;import flash.net.URLRequest;import flash.utils.ByteArray;import flash.system.LoaderContext;import flash.xml.XMLDocument;
public class ${name} extends Sprite {
 private var frames:int=0;
 public var loader:Loader=new Loader(); public var receiver:LocalConnection=new LocalConnection(); public var sender:LocalConnection=new LocalConnection();
 public function ${name}() {
  receiver.client=this;receiver.connect("_as3"); sender.addEventListener(StatusEvent.STATUS,function(e:StatusEvent):void{trace("as3 status " + e.level);});
  loader.contentLoaderInfo.addEventListener(Event.COMPLETE,function(e:Event):void {addEventListener(Event.ENTER_FRAME,sendOnce);});
  addChild(loader);var bytes:ByteArray=new ByteArray();var values:Array=[${[...child].join(",")}];for each(var value:uint in values){bytes.writeByte(value);}bytes.position=0;
  var context:LoaderContext=new LoaderContext();context.allowCodeImport=true;${fromBytes ? "loader.loadBytes(bytes,context);" : 'loader.load(new URLRequest("child.swf"),context);'}
 }
 private function sendOnce(e:Event):void {if(++frames<2){return;}removeEventListener(Event.ENTER_FRAME,sendOnce);again();}
 public function again():void {var a:Object={x:1};a.self=a;var list:Array=[a];list.label="hello";sender.send("_as1","take",a,a,list);a.x=2;}
 public function retake():String {try {new LocalConnection().connect("_as1");return "connected";} catch (e:Error) {return e.message;} return "";}
 public function answer(date:Date,xml:XMLDocument,list:Array,again:Array):void {trace("as3 answer " + date.getTime() + " " + xml.firstChild.nodeName + " " + list.label + " " + list.length + " " + (list[0].self==list[0]) + " " + (again==list));}
}}
`;
    const abc = compileScripts([{ name, source }], out).get(name) as Uint8Array;
    const lines: string[] = [],
      errors: unknown[] = [];
    let audioClosed = 0;
    // A movie destroyed lets go of its blocks' code: what tells it was.
    const codegen = await createCodegen(wasm);
    const releaseActions = codegen.releaseActions.bind(codegen);
    let released = 0;
    codegen.releaseActions = (bytes) => {
      released++;
      releaseActions(bytes);
    };
    const s = new Scripting(codegen, {
      url: "https://example.test/main.swf",
      fetch: async () => ({ bytes: child, status: 200, headers: [] }),
      print: (line) => lines.push(line),
      onUncaught: (error) => errors.push(error),
      realTime: null,
      audio: { decode: () => Promise.reject(new Error("no device")), close: () => audioClosed++ },
    });
    await s.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(bare(abc, 1, name), s);
    await player.start();
    await s.settled();
    for (let i = 0; i < 5; i++) {
      player.tick();
      await s.settled();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(lines, [
      "as3 status status",
      "as1 1 true true hello 1 true",
      "as3 answer 123 root reply 1 true true",
    ]);
    // As Flash Player 32 and adl: the unloaded movie's connection stays,
    // takes messages and answers them, and its name cannot be taken.
    const root = player.root.object as avm2.AsObject;
    const loader = s.rt.getProperty(root, s.rt.publicName("loader"));
    s.rt.callProperty(loader, s.rt.publicName("unloadAndStop"));
    assert.equal(audioClosed, 0);
    lines.length = 0;
    s.rt.callProperty(root, s.rt.publicName("again"));
    player.tick();
    player.tick();
    assert.deepEqual(errors, []);
    assert.deepEqual(lines, [
      "as3 status status",
      "as1 1 true true hello 1 true",
      "as3 answer 123 root reply 1 true true",
    ]);
    assert.match(String(s.rt.callProperty(root, s.rt.publicName("retake"))), /#2082/);
    assert.equal(released, 0);
    // Once it closes its connection it is destroyed, its code let go of, and its name free.
    const sender = s.rt.getProperty(root, s.rt.publicName("sender"));
    s.rt.callProperty(sender, s.rt.publicName("send"), "_as1", "shut");
    player.tick();
    player.tick();
    assert.equal(released > 0, true);
    assert.equal(s.rt.callProperty(root, s.rt.publicName("retake")), "connected");
    player.destroy();
    assert.equal(audioClosed, 1);
    // Destroyed with the player, the host lets go of its own names.
    const endpoint = {
      owner: {},
      domain: "example.test",
      secure: true,
      key: null,
      alive: () => true,
      allows: () => true,
      defer: () => {},
      status: () => {},
      receive: () => {},
    };
    assert.equal(s.localConnections.connect(endpoint, "_as3"), true);
  });
}
