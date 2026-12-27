// avmshell: -swfversion 9
// What the SWF version changes, avmplus' BugCompatibility: SWF 9 parses a
// string given as an XML's child, leaves a child in the tree it was in,
// ends XML at a NUL, adds Vector.concat's in reverse, and writes toFixed's
// numbers below 1 with their point.
function t(name:String, f:Function):void { var r:*; try { r = f(); trace(name, "->", r is XML || r is XMLList ? r.toXMLString().split("\n").join("|").split("  ").join("") : String(r)); } catch (e:*) { trace(name, "threw", String(e).substr(0, 30)); } }
t("append string", function():* { var x:XML = <r/>; x.appendChild("<b>t</b>"); return x; });
t("append text", function():* { var x:XML = <r/>; x.appendChild("plain"); return x; });
t("append entity", function():* { var x:XML = <r/>; x.appendChild("a & b"); return x; });
t("append amp", function():* { var x:XML = <r/>; x.appendChild("a &amp; b"); return x; });
t("append bad", function():* { var x:XML = <r/>; x.appendChild("<b>"); return x; });
t("append two", function():* { var x:XML = <r/>; x.appendChild("<b/><c/>"); return x; });
t("append number", function():* { var x:XML = <r/>; x.appendChild(5); return x; });
t("append null", function():* { var x:XML = <r/>; x.appendChild(null); return x; });
t("append undefined", function():* { var x:XML = <r/>; x.appendChild(undefined); return x; });
t("append empty", function():* { var x:XML = <r/>; x.appendChild(""); return x.toXMLString() + x.children().length(); });
t("append list", function():* { var x:XML = <r/>; x.appendChild(<a><b/><c/></a>.*); return x; });
t("prepend string", function():* { var x:XML = <r><q/></r>; x.prependChild("<b>t</b>"); return x; });
t("after string", function():* { var x:XML = <r><q/></r>; x.insertChildAfter(x.q[0], "<b>t</b>"); return x; });
t("before string", function():* { var x:XML = <r><q/></r>; x.insertChildBefore(x.q[0], "<b>t</b>"); return x; });
t("setChildren string", function():* { var x:XML = <r><q/></r>; x.setChildren("<b>t</b>"); return x; });
t("replace string", function():* { var x:XML = <r><q/></r>; x.replace("q", "<b>t</b>"); return x; });
t("replace 0", function():* { var x:XML = <r><q/></r>; x.replace(0, "<b>t</b>"); return x; });
t("assign string", function():* { var x:XML = <r><q/></r>; x.q = "<b>t</b>"; return x; });
t("assign new", function():* { var x:XML = <r><q/></r>; x.z = "<b>t</b>"; return x; });
t("list assign", function():* { var x:XML = <r><q/><q/></r>; x.q[2] = "<b>t</b>"; return x; });
t("append own", function():* { var x:XML = <r><a/><b/></r>; x.appendChild(x.a[0]); return x; });
t("append own list", function():* { var x:XML = <r><a/><b/></r>; x.appendChild(x.a); return x; });
t("append other's", function():* { var x:XML = <r/>, y:XML = <s><a/><b/></s>; x.appendChild(y.a[0]); return x.toXMLString() + y.toXMLString() + y.a.length(); });
t("append other's, parent", function():* { var x:XML = <r/>, y:XML = <s><a/></s>; var a:XML = y.a[0]; x.appendChild(a); return a.parent() == x && a.parent() !== y; });
t("prepend own", function():* { var x:XML = <r><a/><b/></r>; x.prependChild(x.b[0]); return x; });
t("after own", function():* { var x:XML = <r><a/><b/></r>; x.insertChildAfter(x.b[0], x.a[0]); return x; });
t("before own", function():* { var x:XML = <r><a/><b/></r>; x.insertChildBefore(x.a[0], x.b[0]); return x; });
t("before own 3", function():* { var x:XML = <r><a/><b/><c/></r>; x.insertChildBefore(x.b[0], x.c[0]); return x; });
t("setChildren own", function():* { var x:XML = <r><a/><b/></r>; x.setChildren(x.b[0]); return x; });
t("replace own", function():* { var x:XML = <r><a/><b/></r>; x.replace("a", x.b[0]); return x; });
t("append attribute", function():* { var x:XML = <r k="1"/>; x.appendChild(x.@k); return x; });
t("append attribute 0", function():* { var x:XML = <r k="1"/>; x.appendChild(x.@k[0]); return x; });
t("nul", function():* { return new XML("<a>b\u0000c</a>"); });
t("concat", function() { return Vector.<int>([1]).concat(Vector.<int>([2, 3]), Vector.<int>([4]), Vector.<int>([5])); });
t("concat strings", function() { return Vector.<String>(["1"]).concat(Vector.<String>(["2", "3"]), Vector.<String>(["4"])); });
t("concat none", function() { return Vector.<Number>([1.5]).concat(); });
for each (var n:Number in [0, 0.4, 0.5, 0.6, 0.94, 0.95, 0.96, 0.995, 0.09, 0.05, 0.06, 0.04, 0.006, 0.005, 0.0051, 0.0006, 0.000001, 1e-10, 5e-324, 1, 1.5, 12.345, 1e20, NaN]) {
	for each (var s:int in [1, -1]) {
		trace(s * n, (s * n).toFixed(0), (s * n).toFixed(1), (s * n).toFixed(2), (s * n).toFixed(3), (s * n).toFixed(20));
	}
}
