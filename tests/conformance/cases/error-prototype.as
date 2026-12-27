// Error.prototype is itself an Error, as avmplus' ErrorClass makes it, so
// its name and message are slots: no subclass's prototype inherits them,
// and a for-in over an error finds only its own class's name.
function t(name:String, f:Function):void { try { trace(name + " -> " + f()); } catch (e:*) { trace(name + " threw " + String(e).substr(0, 60)); } }
t("Error.prototype", function() { return Error.prototype; });
t("Error.prototype is", function() { return Error.prototype is Error; });
t("TypeError.prototype", function() { return TypeError.prototype; });
t("TypeError.prototype is", function() { return TypeError.prototype is Error; });
t("TypeError.prototype.message", function() { return TypeError.prototype.message; });
t("call {}", function() { return Error.prototype.toString.call({ name: "n", message: "m" }); });
t("call 5", function() { return Error.prototype.toString.call(5); });
t("own", function() { return [Error.prototype.hasOwnProperty("name"), TypeError.prototype.hasOwnProperty("name"), TypeError.prototype.hasOwnProperty("message"), "message" in TypeError.prototype, "message" in Error.prototype]; });
t("changed", function() { Error.prototype.name = "Mine"; return new Error("a") + " " + new TypeError("b"); });
t("changed 2", function() { TypeError.prototype.name = "Other"; return new Error("a") + " " + new TypeError("b"); });
t("id", function() { return Error.prototype.errorID + " " + Error.prototype.message; });
t("function sub", function() { function F() {} F.prototype = new Error("x"); var f = new F(); return [f.message, f.name, f is Error]; });
class MyError extends Error { function MyError(m) { super(m); } }
t("my", function() { return [new MyError("q"), new MyError("q").name, MyError.prototype.name, String(MyError.prototype)]; });
function keys(o:*):Array { var a:Array = []; for (var k:String in o) a.push(k); return a.sort(); }
for each (var c:Class in [Error, TypeError, RangeError, ArgumentError, Object, Array, Date, RegExp, String, Number, int, uint, Boolean, Namespace, QName, XML, XMLList, Function, Class, Vector.<int>, JSON, Math]) {
  trace(c, keys(c.prototype), keys(c));
}
for each (var o:* in [new Error("a"), new TypeError("b"), [1], new Date(), /a/g, "abc", 5, true, new Namespace("a"), new QName("a"), <a/>, function() {}]) trace(keys(o));
