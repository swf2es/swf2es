// new Namespace(prefix, uri) of prefixes that are no XML name, null and
// undefined among them, which leave it without one.
var U:* = undefined;
function d(n:*):String { return typeof n.prefix + " " + n.prefix + " " + typeof n.uri + " " + n.uri + " " + n.toString(); }
function t(name:String, f:Function):void { try { trace(name + " -> " + f()); } catch (e:*) { trace(name + " threw " + String(e).substr(0, 60)); } }
t("null,uri", function() { return d(new Namespace(null, "http://a")); });
t("undefined,uri", function() { return d(new Namespace(U, "http://a")); });
t("'',uri", function() { return d(new Namespace("", "http://a")); });
t("'',''", function() { return d(new Namespace("", "")); });
t("null,''", function() { return d(new Namespace(null, "")); });
t("p,''", function() { return d(new Namespace("p", "")); });
t("p,null", function() { return d(new Namespace("p", null)); });
t("null,null", function() { return d(new Namespace(null, null)); });
t("null", function() { return d(new Namespace(null)); });
t("undefined", function() { return d(new Namespace(U)); });
t("none", function() { return d(new Namespace()); });
t("1,uri", function() { return d(new Namespace(1, "http://a")); });
t("a b,uri", function() { return d(new Namespace("a b", "http://a")); });
t("true,uri", function() { return d(new Namespace(true, "http://a")); });
t("obj,uri", function() { return d(new Namespace({}, "http://a")); });
t("obj null,uri", function() { return d(new Namespace({ toString: function():* { return "null"; } }, "http://a")); });
t("'null',uri", function() { return d(new Namespace("null", "http://a")); });
t("ns,uri", function() { return d(new Namespace(new Namespace("q", "u"), "http://a")); });
t("p,ns", function() { return d(new Namespace("p", new Namespace("q", "u"))); });
t("p,qname", function() { return d(new Namespace("p", new QName("u", "local"))); });
t("p,qname null", function() { return d(new Namespace("p", new QName(null, "local"))); });
t("p,1", function() { return d(new Namespace("p", 1)); });
t("p,undefined", function() { return d(new Namespace("p", U)); });
t("null,undefined", function() { return d(new Namespace(null, U)); });
t("undefined,undefined", function() { return d(new Namespace(U, U)); });
