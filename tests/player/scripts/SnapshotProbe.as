package
{
	import flash.display.Sprite;
	import flash.text.TextField;
	import flash.text.TextSnapshot;

	public class SnapshotProbe extends Sprite
	{
		public function SnapshotProbe()
		{
			var nested:Sprite = new Sprite();
			var field:TextField = new TextField();
			field.text = "dynamic";
			addChild(field);
			addChild(nested);
			var before:TextSnapshot = textSnapshot;
			trace("snapshot", before === textSnapshot, before.charCount);
			for each (var word:String in ["a", "A", "bW", "Wc", "cab", "b\nW", "dynamic", "É", "é", "İ", "i", "Σ", "σ", "ς", "a\u0000z", ""])
			{
				trace(JSON.stringify(word), before.findText(0, word, true),
						before.findText(0, word, false), before.findText(2, word, false));
			}
			var find:Function = before.findText;
			trace("coercion", find("1.8", {toString: function():String
						{
							return "a";
						}
					}, 1));
			trace("range", before.findText(-1, "b", false), before.findText(6, "a", true));
			try
			{
				trace("null", before.findText(0, null, false));
			}
			catch (error:Error)
			{
				trace("null", error.toString());
			}
			nested.addChild(getChildAt(0));
			trace("moved", before.charCount, textSnapshot.charCount, nested.textSnapshot.charCount);
			trace("old search", before.findText(0, "Wc", true), before.findText(0, "cab", true));
			trace("new search", textSnapshot.findText(0, "Wc", true), nested.textSnapshot.findText(0, "Wc", true));
			try
			{
				var sub:TextSnapshot = new DerivedSnapshot();
				trace("derived", sub.charCount, sub.findText(0, "a", true));
			}
			catch (failure:Error)
			{
				trace("derived", failure.toString());
			}
			var empty:TextSnapshot = new Sprite().textSnapshot;
			trace("empty", empty.charCount, empty.findText(0, "a", false));
		}
	}
}

import flash.text.TextSnapshot;

class DerivedSnapshot extends TextSnapshot
{
}
