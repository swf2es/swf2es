// concat keeps the holes of an Array it is given, as those of its own, and
// takes any number of elements; delete leaves a Vector's elements.
function show(a:Array):String
{
	var s:Array = [];
	for (var i:int = 0; i < a.length; i++)
	{
		s.push(i in a ? String(a[i]) : "-");
	}
	return a.length + "[" + s.join(" ") + "]";
}

var holes:Array = [1, 2];
holes[4] = 5;
holes.length = 6;
trace(show(["a"].concat(holes)), show(holes.concat("b", holes)), show([].concat(holes, [], holes)));
trace(show(["a"].concat([undefined, null])), show([1].concat([[2, 3]], 4, [5])));

var many:Array = [];
for (var i:int = 0; i < 200000; i++)
{
	many.push(i);
}
var joined:Array = ["first"].concat(many, many);
trace(joined.length, joined[0], joined[1], joined[200000], joined[200001], joined[400000]);
many[100] = undefined;
delete many[101];
joined = [].concat(many);
trace(joined.length, 100 in joined, 101 in joined, 102 in joined);

for each (var v:* in [Vector.<int>([1, 2, 3]), Vector.<Number>([1, 2, 3]), Vector.<String>(["1", "2", "3"]), new Vector.<int>(3, true)])
{
	trace(delete v[0], delete v["1"], delete v[2.0], delete v[7], delete v[-1], delete v[1.5], delete v.none, v, v.length);
}
var ints:Vector.<int> = Vector.<int>([4, 5]);
var last:int = 1;
trace(delete ints[last], delete ints[0], ints);
