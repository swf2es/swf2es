// indexOf and lastIndexOf look for no string where they are given null, or
// undefined, which their String parameter makes null: not for "null".
var s = "a null, an undefined";
var typed:String = s;
var none:String = null;
var nothing:* = undefined;

print("untyped", s.indexOf(null), s.indexOf(nothing), s.lastIndexOf(null), s.lastIndexOf(nothing));
print("by name", s["indexOf"](null), s["lastIndexOf"](null, 5));
print("typed", typed.indexOf(none), typed.indexOf(none, 1), typed.lastIndexOf(none), typed.lastIndexOf(none, 9));
print("prototype's", String.prototype.indexOf.call(s, null), String.prototype.lastIndexOf.call(s, null));
print("not given", s.indexOf(), s.lastIndexOf(), typed.indexOf(), typed.lastIndexOf());
print("empty", "".indexOf(none), "".lastIndexOf(none), "".indexOf(""), "".lastIndexOf(""));
print("found", typed.indexOf("null"), typed.lastIndexOf("null"), s.indexOf(String(none)));
