// XML and XMLNode in node: parseXML's statuses and trees, and toString's
// text, as adl gave them for the same scripts (written to a SharedObject,
// adl tracing nothing of AVM1); and a load through the host's fetch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "../network.ts";

test("parseXML's status, tree and text are Flash's for malformed and odd documents", async () => {
  const cases: [string, string][] = [
    ["<a><b></a>", "-9#1#<a><b /></a>"],
    ["<a><b>x</a>y</a><c/>", "-9#1#<a><b>x</b></a>"],
    ["<a><b><c>x</a><d/>", "-10#1#<a><b><c>x</c></b></a>"],
    ["<a><b>x</A>", "-10#1#<a><b>x</b></a>"],
    ["<a>", "-9#1#<a />"],
    ["<!-- x", "-5#0#"],
    ["<![CDATA[x", "-2#0#"],
    ["<!DOCTYPE x", "-4#0#"],
    ["<?xml version='1.0'", "-3#0#"],
    ["<?pi x?><a/>", "-6#0#"],
    ["<a b=c>", "-6#0#"],
    ["<a b>", "-6#0#"],
    ["</a>", "-10#0#"],
    ["<a></b>", "-10#1#<a />"],
    ["<a b='1", "-8#0#"],
    ["<a", "-6#0#"],
    ["< a/>", "-6#0#"],
    ["<a b='1' b='2'/>", '0#1#<a b="1" />'],
    ["<a b='1'c='2'/>", '0#1#<a b="1" c="2" />'],
    ["<a></a >", "0#1#<a />"],
    ["<!x><a/>", "-9#1#<!x><a /></!x>"],
    ["<a>&&amp; &#x41; &#65; &#X41; &#0;</a>", "0#1#<a>&amp;&amp; A A &amp;#X41; </a>"],
    ["text<a/>tail", "0#3#text<a />tail"],
    ["<?XML version='1.0'?><a/>", "0#1#<?XML version='1.0'?><a />"],
    ["<!doctype a><a/>", "0#1#<!doctype a><a />"],
  ];
  const source = `
function st(s) { var x = new XML(s); trace(x.status + "#" + x.childNodes.length + "#" + x.toString()); }
${cases.map(([xml]) => `st(${JSON.stringify(xml)});`).join("\n")}`;
  const played = await play(source);

  assert.deepEqual(
    take(played),
    cases.map(([, expected]) => expected),
  );
});

test("ignoreWhite drops text written as whitespace, not CDATA nor entities of it", async () => {
  // Flash 32's: the text nodes' character codes with ignoreWhite, then without.
  const cases: [string, string, string][] = [
    ["   ", "", "[32,32,32]"],
    ["\t\n\r ", "", "[9,10,13,32]"],
    [" <!-- c --> ", "", "[32][32]"],
    ["  x  ", "[32,32,120,32,32]", "[32,32,120,32,32]"],
    ["<![CDATA[   ]]>", "[32,32,32]", "[32,32,32]"],
    ["<![CDATA[]]>", "[]", "[]"],
    ["  <![CDATA[ ]]>  ", "[32]", "[32,32][32][32,32]"],
    ["&#32;", "[32]", "[32]"],
    ["&#x20;", "[32]", "[32]"],
    ["  &#32; ", "[32,32,32,32]", "[32,32,32,32]"],
    ["&#0;", "[]", "[]"],
    [" &#0; ", "[32]", "[32]"],
    ["x&#0;y<![CDATA[z]]>", "[120][122]", "[120][122]"],
  ];
  const played = await play(`
function codes(s, white) {
  var x = new XML(); x.ignoreWhite = white; x.parseXML("<a>" + s + "</a>"); var r = "";
  for (var n = x.firstChild.firstChild; n != null; n = n.nextSibling) {
    var c = []; for (var i = 0; i < n.nodeValue.length; i++) { c.push(n.nodeValue.charCodeAt(i)); } r += "[" + c + "]";
  }
  return r;
}
${cases.map(([xml]) => `trace(codes(${JSON.stringify(xml)}, true) + " " + codes(${JSON.stringify(xml)}, false));`).join("\n")}
trace(new XML("<a k='x&#0;y'/>"));`);

  assert.deepEqual(take(played), [
    ...cases.map(([, dropped, kept]) => `${dropped} ${kept}`),
    '<a k="x" />',
  ]);
});

test("XML's documents, nodes and their properties are Flash's", async () => {
  const played = await play(`
var u = new XML(undefined);
trace(u.childNodes.length + "[" + u + "]");
var d = new XML("<?xml version='1.0'?><!DOCTYPE a><a/>");
trace(d.xmlDecl + " " + d.docTypeDecl + " " + d);
var at = new XML("<a x='1' y='2' z='3'/>");
var ks = []; for (var k in at.firstChild.attributes) { ks.push(k); } trace(ks.join(","));
at.firstChild.attributes.w = 4;
trace(at + " " + at.firstChild.cloneNode(true));
var r = new XML("<p><x/><y/><z/></p><q/>");
var p = r.firstChild; var y = p.childNodes[1]; var kids = p.childNodes;
r.lastChild.appendChild(y);
trace(p.firstChild.nextSibling.nodeName + " " + kids.length + " " + y.previousSibling + " " + r);
var s = new XML("<a/>"); s.firstChild.appendChild(s.firstChild); s.firstChild.appendChild(s); trace(s);
var e = new XML("<a>x</a>");
e.firstChild.firstChild.nodeValue = "<&>'"; e.firstChild.attributes.k = '"';
trace(e);
var n = new XMLNode(1, "n");
trace(n + " " + n.nodeType + " " + new XMLNode(3).nodeValue + " " + new XMLNode().nodeType + " " + new XMLNode(8, "c"));
var w = new XML(" <a> <b/> </a> "); w.ignoreWhite = true; w.parseXML(" <a> <b/> </a> ");
trace(w + " " + w.firstChild.firstChild.parentNode.nodeName);
var ids = new XML("<a id='one'><b id='two'/></a>"); trace(ids.idMap.two.nodeName);
var ns = new XML("<r xmlns:f='urn:f'><f:a/></r>").firstChild.firstChild;
trace(ns.prefix + " " + ns.localName + " " + ns.namespaceURI + " " + ns.getPrefixForNamespace("urn:f"));
var keys = []; for (var k2 in new XMLSocket()) { keys.push(k2); } trace(keys.length);
`);

  assert.deepEqual(take(played), [
    "0[]",
    "<?xml version='1.0'?> <!DOCTYPE a> <?xml version='1.0'?><!DOCTYPE a><a />",
    "x,y,z",
    '<a w="4" x="1" y="2" z="3" /> <a w="4" x="1" y="2" z="3" />',
    "z 2 null <p><x /><z /></p><q><y /></q>",
    "<a />",
    '<a k="&quot;">&lt;&amp;&gt;&apos;</a>',
    "<n /> 1 undefined undefined c",
    "<a><b /></a> a",
    "b",
    "f a urn:f f",
    "0",
  ]);
});

test("the default namespace is the one xmlns declares, or a name Flash takes for it, never a prefix's", async () => {
  // Flash 32's, SWF 5 to 15 alike: the URI for no prefix, for p, and the prefix of the URI u.
  const cases: [string, string][] = [
    ["xmlns:p='prefixed'", "null prefixed null"],
    ["xmlns:p='prefixed' xmlns='plain'", "plain prefixed null"],
    ["xmlns:p='u' xmlns='plain'", "plain u p"],
    ["xmlns='u' xmlns:p='u'", "u u "],
    // As far as the shorter of the name and xmlns goes, the first written of them.
    ["x='u'", "u null "],
    ["xmln='u'", "u null "],
    ["xmlnsx='a' xmlns='u'", "a null "],
    ["xmlns_p='u'", "u null "],
    ["xmlns1:p='u'", "u null "],
    ["xmlns:='u'", "u null "],
    ["xmlnz='u'", "null null null"],
    ["xml:lang='u'", "null null null"],
    ["XMLNS='u' xmln:p='u' axmlns:p='u'", "null null null"],
    ["xmlns:p:p='u' xmlns:P='u' xmlns:pp='u'", "null null p:p"],
    // An empty one is none, and hides the outer.
    ["xmlns='' xmlns:p=''", "null null null"],
  ];
  const played = await play(`
function asked(n) { return n.getNamespaceForPrefix("") + " " + n.getNamespaceForPrefix("p") + " " + n.getPrefixForNamespace("u"); }
${cases.map(([attributes]) => `trace(asked(new XML("<a><b ${attributes}><c/></b></a>").firstChild.firstChild.firstChild));`).join("\n")}
var inner = new XML("<a xmlns='outer' xmlns:p='P'><b xmlns='' xmlns:p=''/></a>").firstChild.firstChild; trace(asked(inner) + " " + (inner.getPrefixForNamespace("") === "") + " " + inner.getPrefixForNamespace("outer"));
trace(inner.getNamespaceForPrefix() + " " + inner.getPrefixForNamespace() + " " + inner.getNamespaceForPrefix(undefined));
inner.attributes.xmlns = 5; trace(inner.getNamespaceForPrefix("") === "5");`);

  assert.deepEqual(take(played), [
    ...cases.map(([, expected]) => expected),
    "null null null true ",
    "null null null",
    "true",
  ]);
});

test("a node keeps its namespaceURI from the first read until it is renamed", async () => {
  const played = await play(`
var a = new XML("<a xmlns='one' xmlns:p='P'><b/><c/></a>").firstChild; var b = a.firstChild;
trace(b.namespaceURI);
a.attributes.xmlns = "two"; trace(b.namespaceURI + " " + b.getNamespaceForPrefix("") + " " + a.lastChild.namespaceURI + " " + b.cloneNode(true).namespaceURI + "]");
b.removeNode(); trace(b.namespaceURI);
b.nodeName = "b"; trace(b.namespaceURI + "]");
a.appendChild(b); trace(b.namespaceURI + "]");
b.nodeName = "p:b"; trace(b.namespaceURI);
var none = new XML("<p:x xmlns='d'/>").firstChild; trace(none.namespaceURI === "");
none.attributes["xmlns:p"] = "late"; trace(none.namespaceURI === "");
trace(new XML("<x xmlns='d'>t</x>").firstChild.firstChild.namespaceURI);`);

  assert.deepEqual(take(played), [
    "one",
    "one two two ]",
    "one",
    "]",
    "]",
    "P",
    "true",
    "true",
    "null",
  ]);
});

test("load fetches the URL against the SWF's, then onData parses it and onLoad says so", async () => {
  const asked: string[] = [];
  const played = await play(
    `var x = new XML(); x.ignoreWhite = true;
x.onLoad = function (ok) { trace("load " + ok + " " + this.loaded + " " + this.firstChild.nodeName + " " + this.getBytesLoaded()); };
x.onHTTPStatus = function (s) { trace("status " + s); };
trace(x.load("data/a.xml") + " " + x.getBytesLoaded() + " " + x.getBytesTotal());
var post = new XML("<q/>"); var answer = new XML();
answer.onLoad = function (ok) { trace("answer " + ok); };
post.sendAndLoad("send.php", answer);
trace(x.load(null));`,
    {
      url: "http://example.test/games/test.swf",
      fetch: async (request) => {
        asked.push(
          `${request.method} ${request.url} ${request.body ? new TextDecoder().decode(request.body) : ""}`,
        );
        return request.method === "GET"
          ? { bytes: new TextEncoder().encode("<doc> <x/> </doc>"), status: 200, headers: [] }
          : { bytes: null, status: 404, headers: [] };
      },
    },
  );

  assert.deepEqual(take(played), ["true 0 undefined", "false"]);
  await played.deliver();
  assert.deepEqual(take(played), ["status 200", "load true true doc 17", "answer false"]);
  assert.deepEqual(asked, [
    "GET http://example.test/games/data/a.xml ",
    "POST http://example.test/games/send.php <q />",
  ]);
});

test("send goes as sendToURL does, and gives true where allowNetworking internal sends nothing", async () => {
  const sent: string[] = [];
  const source = `trace(new XML("<a/>").send("log.php") + " " + new XML().send());`;
  const fetch = async (request: { method: string; url: string }) => {
    sent.push(`${request.method} ${request.url}`);
    return { bytes: null, status: 200, headers: [] };
  };

  const open = await play(source, { fetch });
  assert.deepEqual(take(open), ["true false"]);
  assert.deepEqual(sent.splice(0), ["POST file:///t/log.php"]);

  const internal = await play(source, { fetch, allowNetworking: "internal" });
  assert.deepEqual(take(internal), ["true false"]);
  assert.deepEqual(sent, []);
});

test("a deep or a wide document parses, prints, clones and sends in linear time, without the stack", async () => {
  const n = 100_000;
  const deep = `${"<a>".repeat(n)}x${"</a>".repeat(n)}`;
  const wide = `<r>${"<b/>".repeat(n)}</r>`;
  const documents = [deep, wide];
  const sent: number[] = [];
  const played = await play(
    `var d = new XML(); var w = new XML();
d.onLoad = function (ok) {
  var c = this.cloneNode(true);
  trace(ok + " " + this.status + " " + this.toString().length + " " + c.toString().length);
  this.send("echo.php");
};
w.onLoad = function (ok) {
  var kids = this.firstChild.childNodes;
  trace(ok + " " + this.status + " " + kids.length + " " + this.toString().length);
  this.parseXML("<z/>");
  trace(kids.length + " " + this.firstChild.nodeName);
};
d.load("deep.xml"); w.load("wide.xml");`,
    {
      fetch: async (request) => {
        if (request.body) {
          sent.push(request.body.length);
          return { bytes: null, status: 200, headers: [] };
        }

        return { bytes: new TextEncoder().encode(documents.shift()), status: 0, headers: [] };
      },
    },
  );

  const started = performance.now();
  await played.deliver();
  const elapsed = performance.now() - started;

  const wideText = `<r>${"<b />".repeat(n)}</r>`.length;
  assert.deepEqual(take(played), [
    `true 0 ${deep.length} ${deep.length}`,
    `true 0 ${n} ${wideText}`,
    `${n} z`,
  ]);
  assert.deepEqual(sent, [deep.length]);
  assert.ok(elapsed < 5000, `${Math.round(elapsed)} ms`);
});
