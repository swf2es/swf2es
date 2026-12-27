package
{
	// \A, \z and \Z stand at the text's start and end in any mode, and $ out of
	// multiline mode as \Z. A pattern that repeats one matches nothing.
	function match(pattern:String, flags:String, text:String):void
	{
		var found:Object = new RegExp(pattern, flags).exec(text);
		trace(pattern, flags, text.split("\n").join("\\n").split("\r").join("\\r"), found ? found.index + " " + found[0].length : "none");
	}

	var patterns:Array = ["\\Aab", "ab\\z", "ab\\Z", "\\Aab\\z", "\\A", "\\z", "\\Z", "(c|\\A)ab", "ab(c|\\z)", "\\A*ab", "ab\\z?", "ab\\Z+", "ab\\z{2}", "ab\\z{x", "a\\Ab", "(?i)\\AAB\\z", " \\A ab", "[\\z]", "\\\\z", "ab$", "(ab$|c)", "$", "ab$*", "^*ab", "ab$ ?", "a$b", "[$]", "(?m)ab$", "ab(?=$)"];
	var texts:Array = ["ab", "cab", "abz", "\nab", "ab\n", "ab\r\n", "ab\n\n", "ab\nab", "ab\u2028", "\\z", ""];
	for (var i:int = 0; i < patterns.length; i++)
	{
		for (var j:int = 0; j < texts.length; j++)
		{
			match(patterns[i], "", texts[j]);
			match(patterns[i], "m", texts[j]);
			match(patterns[i], "x", texts[j]);
		}
	}

	trace("ab\n".replace(/$/g, "-"), "ab\n".replace(/$/gm, "-"), "a\nb\n".split(/$/).length);
	trace("abab".replace(/\Aab/g, "-"), "abab".replace(/ab\z/g, "-"), "abab".split(/ab\z/).length);

	var again:RegExp = /\Aab/g;
	again.lastIndex = 2;
	trace(again.exec("abab"));

	var address:RegExp = /^(\w|[_.\-])+@((\w|-)+\.)+\w{2,4}\z/;
	trace(address.test("user@example.com"), address.test("user@example.com\n"), address.test("user@example"));
}
