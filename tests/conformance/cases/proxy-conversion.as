// What asks a Proxy without naming a property of it: hasOwnProperty of
// Object's goes to hasProperty, as `in` does before the prototypes, and a
// conversion calls valueOf and toString through callProperty, in the
// hint's order, the second where the first gives an object.
package {
import flash.utils.Proxy;
import flash.utils.flash_proxy;
use namespace flash_proxy;
public dynamic class P extends Proxy {
  public var seen:int = 3;
  public var answer:* = undefined;
  public function pub():void {}
  override flash_proxy function hasProperty(name:*):Boolean { trace("  hasProperty", typeof name, name, name is QName); return name == "foobar" || name == "5"; }
  override flash_proxy function getProperty(name:*):* { trace("  getProperty", typeof name, name, name is QName); return undefined; }
  override flash_proxy function setProperty(name:*, v:*):void { trace("  setProperty", typeof name, name, name is QName, v); }
  override flash_proxy function callProperty(name:*, ...rest):* { trace("  callProperty", typeof name, name, name is QName, rest.length); return answer; }
  override flash_proxy function deleteProperty(name:*):Boolean { trace("  deleteProperty", typeof name, name, name is QName); return true; }
}
}
import flash.utils.*;
var U:* = undefined;
function t(name:String, f:Function):void { try { trace(name + " -> " + f()); } catch (e:*) { trace(name + " threw " + String(e).substr(0, 60)); } }
var p:P = new P();
var q:* = p;
var OP:Object = Object.prototype;
t("own foobar", function() { return p.hasOwnProperty("foobar"); });
t("own 123", function() { return q["hasOwnProperty"](123); });
t("own 5", function() { return q.hasOwnProperty(5); });
t("own seen", function() { return q.hasOwnProperty("seen"); });
t("own pub", function() { return q.hasOwnProperty("pub"); });
t("own null", function() { return q.hasOwnProperty(null); });
t("own undefined", function() { return q.hasOwnProperty(U); });
t("OP own", function() { return OP.hasOwnProperty.call(q, "foobar") + " " + OP.hasOwnProperty.call(q, "x"); });
t("enum foobar", function() { return q.propertyIsEnumerable("foobar"); });
t("OP enum foobar", function() { return OP.propertyIsEnumerable.call(q, "foobar"); });
t("OP setEnum", function() { return OP.setPropertyIsEnumerable.call(q, "foobar", false); });
t("in foobar", function() { return "foobar" in q; });
t("in 5", function() { return 5 in q; });
t("in seen", function() { return "seen" in q; });
t("in object", function() { return ({ toString: function():String { return "foobar"; } }) in q; });
t("in a prototype", function() { return "hasOwnProperty" in q; });
t("in none", function() { return "nothing" in q; });
for each (var a:* in ["12", U, new Object(), true, 4.5]) {
  p.answer = a;
  trace("answer", a is Object && !(a is String) && !(a is Boolean) && !(a is Number) ? "object" : a);
  t("String", function() { return String(q); });
  t("var String", function() { var s:String = q; return typeof s + s; });
  t("int", function() { var i:int = q; return i; });
  t("uint", function() { var i:uint = q; return i; });
  t("Number", function() { return Number(q); });
  t("var Number", function() { var n:Number = q; return n; });
  t("int()", function() { return int(q); });
  t("+", function() { return q + 1; });
  t("+ s", function() { return q + "s"; });
  t("*", function() { return q * 2; });
  t("<", function() { return q < 20; });
  t("==", function() { return q == 12; });
  t("== s", function() { return q == "12"; });
  t("unary -", function() { return -q; });
  t("|", function() { return q | 0; });
  t("Boolean", function() { return Boolean(q); });
  t("key", function() { var o:Object = {}; o[q] = 1; for (var k:String in o) return k; return "none"; });
  t("join", function() { return [q].join(); });
  t("isNaN", function() { return isNaN(q); });
}
