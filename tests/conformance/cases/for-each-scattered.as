// for each and for-in over Arrays far longer than their elements, among
// walks over dense and holey Arrays, Vectors, Dictionaries and objects
// before and after them, inside them and around them: what each walk goes
// through and the values it reads, as the elements, keys and names change
// during it: holes filled and elements deleted, the length changed, an
// Array turned sparse or dense, enumerable names on the prototypes, and
// the last index there is. avmshell keeps such an Array's elements, or those past its
// dense start, in a hashtable it walks in the table's order, so what a
// walk over one goes through is traced sorted.
import flash.utils.Dictionary;

dynamic class Extended extends Array
{
}

function sorted(a:Array):String
{
	a.sort();
	return a.join(",");
}

function keys(x:*):String
{
	var seen:Array = [];
	for (var k:* in x)
	{
		seen.push(k);
	}

	return seen.join(",");
}

function values(x:*):String
{
	var seen:Array = [];
	for each (var v:* in x)
	{
		seen.push(v);
	}

	return seen.join(",");
}

function sortedKeys(x:*):String
{
	var seen:Array = [];
	for (var k:* in x)
	{
		seen.push(k);
	}

	return sorted(seen);
}

function sortedValues(x:*):String
{
	var seen:Array = [];
	for each (var v:* in x)
	{
		seen.push(v);
	}

	return sorted(seen);
}

function dense(n:int):Array
{
	var a:Array = [];
	for (var i:int = 0; i < n; i++)
	{
		a.push(i);
	}

	return a;
}

function spread(n:int, gap:int, from:int):Array
{
	var a:Array = [];
	for (var i:int = 0; i < n; i++)
	{
		a[from + i * gap] = i;
	}

	return a;
}

// Dense and holey Arrays, before any walk over a scattered one and after.
var small:Array = dense(5);
var holey:Array = dense(12);
delete holey[0];
delete holey[4];
delete holey[5];
var long:Array = dense(1500);
delete long[700];
trace("before", values(small), values(holey), keys(holey), values(long).length);

var far:Array = spread(6, 100000, 0);
trace("far", sortedKeys(far), sortedValues(far));
var late:Array = spread(5, 50000, 7);
trace("late", sortedKeys(late), sortedValues(late));
trace("after", values(small), values(holey), keys(holey), values(long).length);

// Elements set over holes of a scattered Array before a walk, and values
// replaced: each walk reads the values as they are.
far[3] = "three";
far[100000] = "one";
trace("filled", sortedKeys(far), sortedValues(far));
delete far[3];
trace("emptied", sortedKeys(far), sortedValues(far));

// Deleted during a for each: the element a step gave, and one ahead.
var shrinking:Array = spread(8, 10000, 0);
var seen:Array = [];
for each (var v:* in shrinking)
{
	seen.push(v);
	delete shrinking[v * 10000];
	if (v == 2)
	{
		delete shrinking[70000];
	}
}

var each:Boolean = true;
for (var e:int = 0; e < 7; e++)
{
	each = each && seen.indexOf(e) >= 0;
}

trace("deleted", each, seen.length >= 7, shrinking.length, keys(shrinking) == "");

// Values replaced ahead at the first step of a for each are read as they
// are when reached.
var replaced:Array = spread(4, 20000, 0);
seen = [];
for each (v in replaced)
{
	if (seen.length == 0)
	{
		for (var k:* in replaced)
		{
			if (replaced[k] != v)
			{
				replaced[k] = replaced[k] + 10;
			}
		}
	}

	seen.push(v);
}

var raised:int = 0;
for each (v in seen)
{
	raised += v >= 10 ? 1 : 0;
}

trace("replaced", seen.length, raised);

// A dense start then far elements; the far ones only; sixteen holes at the
// start of an Array the engine keeps dense.
var headed:Array = dense(20);
headed[5000] = "a";
headed[9000] = "b";
trace("headed", sortedKeys(headed), values(headed).split(",").length);
var openStart:Array = dense(1200);
for (var h:int = 0; h < 20; h++)
{
	delete openStart[h];
}

trace("open start", keys(openStart).split(",").length, values(openStart).split(",")[0]);
openStart[3] = "back";
trace("open start filled", keys(openStart).split(",")[0], values(openStart).split(",")[0]);

// Walks inside walks: over a scattered Array inside one over a dense one,
// and the other way round, each step of the outer one reading its value
// after the inner one ran.
var outer:Array = [];
for each (var d:* in small)
{
	outer.push(d + ":" + sortedValues(far).length);
}

trace("dense outside", outer.join(" "));
outer = [];
for each (var f:* in far)
{
	outer.push(f + ":" + values(small));
}

trace("scattered outside", outer.sort().join(" "));

// The names after a scattered Array's elements, and an index hidden.
var named:Array = spread(3, 30000, 0);
named.label = "L";
named.size = 3;
trace("named", sortedKeys(named), sortedValues(named));
named.setPropertyIsEnumerable("30000", false);
trace("hidden", sortedKeys(named), sortedValues(named));

// A subclass, a Vector and a Dictionary after scattered walks.
var extended:Extended = new Extended();
extended[0] = "x";
extended[80000] = "y";
extended.tag = "t";
trace("extended", sortedKeys(extended), sortedValues(extended));
var vector:Vector.<int> = new <int>[4, 5, 6];
trace("vector", keys(vector), values(vector));

var key:Object = {};
var other:Object = {};
var dict:Dictionary = new Dictionary();
dict[key] = "object";
dict["s"] = "string";
dict[other] = "other";
dict[7] = "seven";
trace("dictionary", sortedValues(dict));
seen = [];
for each (v in dict)
{
	seen.push(v);
	delete dict[other];
	delete dict["s"];
}

trace("dictionary deleted", seen.length >= 2 && seen.length <= 3, seen.indexOf("object") >= 0, seen.indexOf("seven") >= 0, sortedValues(dict));
dict["s"] = "again";
dict[other] = "back";
seen = [];
for each (v in dict)
{
	seen.push(v);
	dict[key] = "changed";
	dict["s"] = "changed too";
}

trace("dictionary replaced", seen.length, sortedValues(dict));

// An object's names deleted and replaced during a for each.
var o:Object = {a: 1, b: 2, c: 3, d: 4};
seen = [];
for each (v in o)
{
	seen.push(v);
	delete o.c;
	o.d = 40;
}

trace("object", seen.length >= 3, seen.indexOf(1) >= 0, seen.indexOf(2) >= 0, sortedValues(o));

var inner:String;

// A dense Array longer than 1,024 that turns scattered during a walk, each
// step after a walk over another Array, so that none goes on from the last:
// its first twenty elements deleted, then an element written far past its
// end. avmshell moves such an Array's elements into its hashtable at that
// write, and its walk goes on from the same position there, past elements
// it had not reached; so what the walk goes through from there is traced
// only as whether it reached the far element and the last one.
var turning:Array = dense(1100);
seen = [];
for (k in turning)
{
	inner = keys(small);
	if (k == 50)
	{
		for (h = 0; h < 20; h++)
		{
			delete turning[h];
		}
	}

	seen.push(k);
}

trace("start deleted in", seen.length, seen[0], seen[50], seen[51], seen[seen.length - 1]);
turning = dense(1100);
seen = [];
for each (v in turning)
{
	inner = values(small);
	if (v == 50)
	{
		for (h = 0; h < 20; h++)
		{
			delete turning[h];
		}
	}

	seen.push(v);
}

trace("start deleted each", seen.length, seen[0], seen[50], seen[51], seen[seen.length - 1]);
turning = dense(1100);
seen = [];
for (k in turning)
{
	inner = keys(small);
	if (k == 50)
	{
		for (h = 0; h < 20; h++)
		{
			delete turning[h];
		}

		turning[200000] = "far";
	}

	seen.push(k);
}

trace("turned scattered in", seen[0], seen[50], seen.indexOf(200000) >= 0, seen.indexOf(1099) >= 0, turning.length);
turning = dense(1100);
seen = [];
for each (v in turning)
{
	inner = values(small);
	if (v == 50)
	{
		for (h = 0; h < 20; h++)
		{
			delete turning[h];
		}

		turning[200000] = "far";
	}

	seen.push(v);
}

trace("turned scattered each", seen[0], seen[50], seen.indexOf("far") >= 0, seen.indexOf(1099) >= 0);

// The other way: a scattered Array filled in densely during a walk.
var filling:Array = spread(5, 3000, 0);
seen = [];
for (k in filling)
{
	inner = keys(small);
	if (seen.length == 0)
	{
		for (h = 0; h < 1100; h++)
		{
			if (!(h in filling))
			{
				filling[h] = "d" + h;
			}
		}
	}

	seen.push(k);
}

var originals:int = 0;
for (h = 0; h < 5; h++)
{
	originals += seen.indexOf(h * 3000) >= 0 ? 1 : 0;
}

trace("turned dense in", originals, seen.length >= 5, filling.length);
filling = spread(5, 3000, 0);
seen = [];
for each (v in filling)
{
	inner = values(small);
	if (seen.length == 0)
	{
		for (h = 0; h < 1100; h++)
		{
			if (!(h in filling))
			{
				filling[h] = "d" + h;
			}
		}
	}

	seen.push(v);
}

originals = 0;
for (h = 0; h < 5; h++)
{
	originals += seen.indexOf(h) >= 0 ? 1 : 0;
}

trace("turned dense each", originals, seen.length >= 5);

// Holes filled during a walk: right after the element a step gave, far
// ahead of it, and behind it.
var holes:Array = spread(6, 10000, 0);
seen = [];
for (k in holes)
{
	if (k == 20000)
	{
		holes[20001] = "next";
		holes[45000] = "ahead";
		holes[5] = "behind";
	}

	seen.push(k);
}

trace("filled in", sorted(seen));
holes = spread(6, 10000, 0);
seen = [];
for each (v in holes)
{
	if (v == 2)
	{
		holes[20001] = "next";
		holes[45000] = "ahead";
		holes[5] = "behind";
	}

	seen.push(v);
}

trace("filled each", sorted(seen));

// Its length changed during a walk: an element pushed, the length raised,
// and the length cut.
var pushed:Array = spread(4, 50000, 0);
seen = [];
for (k in pushed)
{
	if (seen.length == 0)
	{
		pushed.push("pushed");
	}

	seen.push(k);
}

trace("pushed", sorted(seen), pushed.length);
var lengthened:Array = spread(4, 50000, 0);
seen = [];
for each (v in lengthened)
{
	if (seen.length == 0)
	{
		lengthened.length = 400000;
	}

	seen.push(v);
}

trace("lengthened", sorted(seen), lengthened.length);
var cut:Array = spread(6, 50000, 0);
seen = [];
for (k in cut)
{
	if (seen.length == 0)
	{
		cut.length = 120000;
	}

	seen.push(k);
}

trace("cut", seen.length >= 1, seen.length <= 6, sortedKeys(cut), cut.length);

// Walks inside walks over the same scattered Array, the inner for-in
// leaving off at the outer one's index.
var same:Array = spread(5, 7000, 0);
var pairs:Array = [];
for (k in same)
{
	var met:int = 0;
	for (var j:* in same)
	{
		met++;
		if (j == k)
		{
			break;
		}
	}

	pairs.push(k + ":" + (met >= 1 && met <= 5));
}

trace("same inside", sorted(pairs));
var sums:Array = [];
for each (v in same)
{
	sums.push(v + ":" + sortedValues(same));
}

trace("same each inside", sorted(sums));

// for-in deleting during the walk: the element a step gave, and one ahead.
var deleting:Array = spread(8, 10000, 0);
seen = [];
for (k in deleting)
{
	seen.push(k);
	delete deleting[k];
	if (k == 20000)
	{
		delete deleting[60000];
	}
}

var given:Boolean = true;
for (h = 0; h < 6; h++)
{
	given = given && seen.indexOf(h * 10000) >= 0;
}

trace("deleted in", given, seen.length >= 7, seen.length <= 8, keys(deleting) == "");

// The last index there is.
var last:Array = [];
last[4294967294] = "last";
last[3] = "three";
last[4294967295] = "name";
trace("last", sortedKeys(last), sortedValues(last), last.length);

// A dense start then far elements, changed during the walk.
headed = dense(20);
headed[5000] = "a";
headed[9000] = "b";
seen = [];
for (k in headed)
{
	if (k == 3)
	{
		delete headed[4];
		headed[7000] = "c";
		headed[9000] = "B";
		delete headed[5000];
	}

	seen.push(k);
}

trace("headed in", sorted(seen));
headed = dense(20);
headed[5000] = "a";
headed[9000] = "b";
seen = [];
for each (v in headed)
{
	if (v === 3)
	{
		delete headed[4];
		headed[7000] = "c";
		headed[9000] = "B";
		delete headed[5000];
	}

	seen.push(v);
}

trace("headed each", sorted(seen));

// Enumerable names on the prototypes, after the elements.
Array.prototype.extra = "extra";
var proto:Array = spread(3, 40000, 0);
trace("array prototype", sortedKeys(proto), sortedValues(proto));
delete Array.prototype.extra;
Extended.prototype.inherited = "inherited";
var subclassed:Extended = new Extended();
subclassed[0] = "x";
subclassed[80000] = "y";
subclassed[160000] = "z";
trace("subclass prototype", sortedKeys(subclassed), sortedValues(subclassed));
delete Extended.prototype.inherited;
trace("prototypes gone", sortedKeys(proto), sortedKeys(subclassed));
