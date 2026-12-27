// The prototypes native classes fill in node: what each gives the prototype
// a new object of it gets, once, and what an object of it has of its own
// (the corpus's *_prototype_lazy and lazy_prototype_*, and Flash Player 32).
import assert from "node:assert/strict";
import { test } from "node:test";
import * as w from "../../../swf-writer.ts";
import { actions, frames, play, playSwf, take } from "./network.ts";

const OWN = `function own(o) { var r = []; for (var k in o) { if (o.hasOwnProperty(k)) { r.push(k); } } return r.join(","); }
function count(o) { var n = 0; for (var k in o) { if (o.hasOwnProperty(k)) { n++; } } return n; }
`;

test("a class's properties go to the prototype its new object gets, a subclass's too, once, without it none", async () => {
  const played = await play(`${OWN}
var nc = new NetConnection(); nc.connect(null);
function told(name, C, arg) {
  var first = C.prototype, fresh = {}, before = count(first); C.prototype = fresh;
  var made = new C(arg); var listed = own(fresh);
  for (var k in fresh) { delete fresh[k]; } new C(arg); var again = count(fresh);
  var called = {}; C.prototype = called; C(arg);
  var sup = {}, sub = {}; sup.__constructor__ = C; C.prototype = sup; ASSetPropFlags(sup, "__constructor__", 1);
  sub.__proto__ = sup; sub.__constructor__ = C; ASSetPropFlags(sub, "__constructor__", 1);
  var Sub = function () { super(arg); }; Sub.prototype = sub; new Sub();
  C.prototype = 5; var prim = typeof (new C(arg)).__proto__; C.prototype = first;
  trace(name + ": " + listed + "; again " + again + "; called " + count(called) + "; super " + count(sub) + " " + count(sup) + "; " + prim);
}
told("XML", XML); told("TextFormat", TextFormat, "Arial"); told("Button", Button); told("PrintJob", PrintJob); told("NetStream", NetStream, nc);
var fields = TextField.prototype; TextField.prototype = {}; new TextField(); trace(count(TextField.prototype)); TextField.prototype = fields;
var o = {}; o.__proto__ = {}; o.f = NetStream; o.f(nc); trace(count(o.__proto__));
`);

  assert.deepEqual(take(played), [
    "XML: xmlDecl,status,loaded,ignoreWhite,docTypeDecl,contentType; again 0; called 0; super 6 0; number",
    "TextFormat: letterSpacing,kerning,display,bullet,tabStops,blockIndent,leading,indent,rightMargin,leftMargin,align,underline,italic,bold,target,url,color,size,font; again 0; called 0; super 19 0; number",
    "Button: tabIndex; again 0; called 0; super 1 0; number",
    "PrintJob: orientation,pageWidth,pageHeight,paperWidth,paperHeight; again 0; called 0; super 5 0; number",
    "NetStream: audiocodec,videocodec,decodedFrames,bytesTotal,bytesLoaded,liveDelay,bufferLength,bufferTime,currentFps,time; again 0; called 0; super 10 0; number",
    "30",
    "10",
  ]);
});

test("a prototype is filled once whichever class comes first", async () => {
  const played = await play(`${OWN}
var p = {}; TextFormat.prototype = p; PrintJob.prototype = p; XML.prototype = p; new PrintJob(); new TextFormat(); new XML(); trace(own(p));`);

  assert.deepEqual(take(played), ["orientation,pageWidth,pageHeight,paperWidth,paperHeight"]);
});

test("a placed button's and a created field's and clip's prototypes are their classes' as they are then", async () => {
  const button = [
    w.shape({
      id: 1,
      bounds: [0, 200, 0, 200],
      fills: [0xff0000],
      paths: [{ fill1: 1, commands: [{ move: [0, 0] }, { line: [200, 0] }, { line: [0, 200] }] }],
    }),
    w.button2(2, 1),
  ];
  const source = `${OWN}
if (first == undefined) {
  first = 1; var b = {}, f = {}, c = {}; Button.prototype = b; TextField.prototype = f; MovieClip.prototype = c;
  createTextField("t", 1, 0, 0, 9, 9); createEmptyMovieClip("m", 2);
  var TF = _global.TextField, r = {}; _global.TextField = function () {}; _global.TextField.prototype = r; createTextField("t2", 3, 0, 0, 9, 9);
  trace([t.__proto__ == f, count(f), m.__proto__ == c, t2.__proto__ == r, count(r)]);
}`;
  const played = await playSwf(
    frames(8, [
      [...button, actions(source, 8)],
      [
        w.place({ depth: 1, character: 2, name: "btn" }),
        actions("trace((btn.__proto__ == b) + own(b));", 8),
      ],
    ]),
  );
  played.player.tick();

  assert.deepEqual(take(played), ["true,30,true,true,0", "truetabIndex"]);
});

test("getTextExtent is each TextFormat's own, listed and a script's to delete, a Date's never", async () => {
  const played = await play(`
var a = new TextFormat(), b = new TextFormat(); createTextField("t", 1, 0, 0, 9, 9);
trace([TextFormat.prototype.getTextExtent, a.hasOwnProperty("getTextExtent"), a.getTextExtent === b.getTextExtent, t.getTextFormat().hasOwnProperty("getTextExtent"), typeof a.getTextExtent("x").width]);
var listed = false; for (var k in a) { if (k == "getTextExtent") { listed = true; } } trace(listed + " " + delete a.getTextExtent + " " + typeof a.getTextExtent);
var on = { __constructor__: TextFormat, make: function () { super("Arial"); } }; on.__proto__ = {};
var d = new Date(2000, 0, 1), was = d.__proto__; d.__proto__ = on; d.make(); d.__proto__ = was;
trace(d.getFullYear() + " " + d.hasOwnProperty("getTextExtent") + " " + on.hasOwnProperty("font"));`);

  assert.deepEqual(take(played), [
    "undefined,true,false,true,number",
    "true true undefined",
    "2000 false false",
  ]);
});

test("a clip's and a button's tabIndex is the int of what is set, none for nothing and -1, a root's what is set before it is read", async () => {
  const source = `var v = [3, "3", 1.7, -1, -2, true, null, undefined, "x"]; createEmptyMovieClip("m", 1); createTextField("t", 2, 0, 0, 9, 9);
var o = [m, btn, t];
for (var i = 0; i < 3; i++) { var r = []; for (var j = 0; j < v.length; j++) { o[i].tabIndex = 9; o[i].tabIndex = v[j]; r.push(o[i].tabIndex); } trace(r.join() + " " + o[i].hasOwnProperty("tabIndex")); }
trace(MovieClip.prototype.hasOwnProperty("tabIndex")); for (var k in m) { trace(k); }
this.tabIndex = "x"; trace(this.tabIndex + " " + this.hasOwnProperty("tabIndex"));
delete this.tabIndex; trace(this.tabIndex); this.tabIndex = "x"; trace(this.tabIndex);`;
  const button = [
    w.shape({ id: 1, bounds: [0, 200, 0, 200], fills: [0xff0000], paths: [] }),
    w.button2(2, 1),
    w.place({ depth: 1, character: 2, name: "btn" }),
  ];
  const played = await playSwf(frames(8, [[...button, actions(source, 8)]]));

  assert.deepEqual(take(played), [
    "3,3,1,undefined,-2,1,undefined,undefined,-2147483648 false",
    "3,3,1,undefined,-2,1,undefined,undefined,-2147483648 false",
    "3,3,1,undefined,4294967294,1,undefined,undefined,0 false",
    "true",
    "x true",
    "undefined",
    "-2147483648",
  ]);
});

test("an XML keeps its own values, read from what scripts stored on its prototypes, each of its type", async () => {
  const played = await play(`
XML.prototype.ignoreWhite = true; XML.prototype.contentType = "a/b"; XML.prototype.status = 7;
function told(x) { trace([x.firstChild.childNodes.length, x.ignoreWhite, x.contentType, x.status, x.loaded, x.hasOwnProperty("ignoreWhite")]); }
told(new XML("<a> <b/> </a>")); told(new XML("<a> <b/> </a>")); var e = new XML(); e.parseXML("<a> <b/> </a>"); told(e);
trace([XML.prototype.ignoreWhite, XML.prototype.contentType]);
var v = ["x", 3.7, null, undefined]; for (var i = 0; i < v.length; i++) {
  e.status = 1; e.status = v[i]; e.contentType = v[i]; e.docTypeDecl = v[i]; e.ignoreWhite = v[i]; e.loaded = v[i];
  trace([e.status, typeof e.contentType, e.contentType, e.docTypeDecl, e.ignoreWhite, e.loaded]);
}`);

  assert.deepEqual(take(played), [
    "1,true,a/b,0,undefined,false",
    "1,true,a/b,0,undefined,false",
    "1,true,a/b,0,undefined,false",
    "undefined,undefined",
    "-2147483648,string,x,x,true,true",
    "3,string,3.7,3.7,true,true",
    "-2147483648,string,null,null,false,false",
    "1,string,null,null,false,false",
  ]);
});

test("what a script stores on XML's prototype holds for no subclass's object, the first neither", async () => {
  const played = await play(`
XML.prototype.ignoreWhite = true; function X() { super(); } X.prototype.__proto__ = XML.prototype; X.prototype.__constructor__ = XML;
function told(x) { x.parseXML("<a> <b/> </a>"); trace(x.ignoreWhite + " " + x.firstChild.childNodes.length); }
told(new X()); told(new X()); told(new XML()); told(new X());`);

  assert.deepEqual(take(played), ["false 3", "false 3", "true 1", "false 3"]);
});

test("an XML's idMap is its own from SWF 8, once it has read an id", async () => {
  const source = `var x = new XML("<a/>"); trace(typeof x.idMap); x.parseXML("<a id='q'/>"); var m = x.idMap;
trace(typeof x.idMap + x.hasOwnProperty("idMap") + x.idMap.q); x.parseXML("<b id='r'/>"); trace((x.idMap == m) + " " + x.idMap.r);
x.idMap = 5; x.parseXML("<b id='r'/>"); trace(x.idMap);`;

  assert.deepEqual(take(await play(source, {}, 8)), [
    "undefined",
    'objecttrue<a id="q" />',
    'true <b id="r" />',
    "5",
  ]);
  assert.deepEqual(take(await play(source, {}, 7)).slice(0, 2), [
    "undefined",
    "undefinedfalseundefined",
  ]);
});
