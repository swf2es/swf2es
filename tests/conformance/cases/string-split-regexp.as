// String.split by a RegExp, as avmplus' own loop has it, not JavaScript's:
// the first match of nothing ends it, the rest of the string its last part,
// but a RegExp of no source takes the string apart; and the limit is looked
// at after a match's groups, so one part more follows where they reach it.
function show(name:String, parts:Array):void
{
	var shown:Array = [];
	for (var i:int = 0; i < parts.length; i++)
	{
		shown.push(parts[i] === undefined ? "undefined" : '"' + parts[i] + '"');
	}

	print(name + ": " + parts.length + " [" + shown.join(", ") + "]");
}

show("f*", "abcde".split(/f*/));
show("spaces", "a b  c d".split(/\s*/));
show("spaces about a comma", "a , b,c ,d".split(/\s*,\s*/));
show("b*, of something first", "bbabcbbd".split(/b*/));
show("a comma or the end", "a,b,c".split(/,|$/));
show("word boundaries", "a b c".split(/\b/));
show("a look ahead", "abcabcabc".split(/(?=c)/));
show("a group of nothing", "a\u0105\u0142".split(/(?:)/));
show("the start of the string", "abab".split(/^a/));
show("the start of lines", "ab\nab".split(/^a/m));

show("no source", "a\u0105\u0142".split(new RegExp("")));
show("no source, two", "abcd".split(new RegExp(""), 2));
print("no source, a surrogate pair", "a\ud83d\ude00b".split(new RegExp("")).length);

show("one", "abab".split(/b/));
show("each", "bbb".split(/b/));
show("runs", "bbb".split(/b+/));
show("of nothing", "".split(/b/));
show("of nothing by nothing", "".split(new RegExp("")));
show("a group that took no part", "xbaxaxba".split(/(b)?a/));

for (var limit:int = -1; limit < 9; limit++)
{
	show("limit " + limit, "a,b,c".split(/,/, limit));
	show("limit " + limit + " with groups", "abbabbabbab".split(/(b(b))/, limit));
}

var global:RegExp = /b*a/g;
global.lastIndex = 3;
show("a global one", "xbaxaxba".split(global));
print("and its lastIndex", global.lastIndex);
