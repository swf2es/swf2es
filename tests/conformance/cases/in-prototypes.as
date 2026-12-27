// `in` looks an object's own names up, then its prototypes', XML's too:
// a method of XML.prototype is there beside the children and attributes.
// hasOwnProperty looks at no prototype.
var a:XML = <a val="1"><item>2</item></a>;
var l:XMLList = a.item;
var names:Array = ["val", "item", "@val", "@item", "a", 0, 1, "0", "1", "propertyIsEnumerable", "hasOwnProperty", "toString", "valueOf", "children", "attributes", "length", "nothing", "constructor", "toXMLString", "comments", "setPropertyIsEnumerable", "isPrototypeOf", "toLocaleString", "toJSON"];
for each (var n:* in names) {
  trace(n, n in a, n in l, a.hasOwnProperty(n), l.hasOwnProperty(n), Object.prototype.hasOwnProperty.call(a, n), Object.prototype.hasOwnProperty.call(l, n));
}
XML.prototype.mine = 1;
Object.prototype.all = 1;
trace("mine" in a, "mine" in l, "all" in a, "all" in l, a.hasOwnProperty("mine"));
for each (n in ["hasOwnProperty", "toString", "length", "charAt", "nothing", "all", 0, "constructor", "valueOf"]) trace(n, n in "str", n in 5, n in true, n in [1], n in {}, n in new Date(), n in Date, n in trace, n in new Namespace("a"), n in new QName("a"));
