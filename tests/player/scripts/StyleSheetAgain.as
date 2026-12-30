package
{
	import flash.display.Sprite;
	import flash.text.StyleSheet;
	import flash.text.TextField;
	import flash.text.TextFormat;

	/** A style sheet taken off a field and set again, and what the field then shows of what it was given. */
	public class StyleSheetAgain extends Sprite
	{
		private static const HTML:String = "<p>one <span class='a'>two</span></p>";

		public function StyleSheetAgain()
		{
			const t:TextField = field();
			t.styleSheet = sheet("#ff0000", "20");
			t.htmlText = HTML;
			t.styleSheet = null;
			show("off", t);
			t.styleSheet = sheet("#0000ff", null);
			show("another", t);
			t.styleSheet = null;
			t.text = "plain";
			show("off, text", t);
			t.styleSheet = sheet("#0000ff", "20");
			show("again", t);
			t.styleSheet = null;
			t.appendText("more");
			t.styleSheet = sheet("#0000ff", null);
			show("appended", t);
			t.styleSheet = null;
			t.defaultTextFormat = new TextFormat(null, 33, 0x654321);
			t.styleSheet = sheet("#0000ff", null);
			show("default format", t);

			const read:TextField = field();
			read.text = "first";
			read.styleSheet = sheet("#ff0000", "20");
			read.styleSheet = null;
			read.text = "second";
			show("read off", read);
			read.styleSheet = sheet("#0000ff", "20");
			show("read again", read);

			const empty:TextField = field();
			empty.styleSheet = sheet("#ff0000", "20");
			empty.styleSheet = null;
			empty.text = "second";
			empty.styleSheet = sheet("#0000ff", "20");
			show("empty again", empty);
			empty.htmlText = HTML;
			show("empty given", empty);
		}

		private function field():TextField
		{
			const t:TextField = new TextField();
			t.width = 300;
			return t;
		}

		private function sheet(color:String, size:String):StyleSheet
		{
			const s:StyleSheet = new StyleSheet();
			s.setStyle("p", size ? {color: color, fontSize: size} : {color: color});
			s.setStyle(".a", {color: "#00ff00", fontWeight: "bold"});
			return s;
		}

		private function show(what:String, t:TextField):void
		{
			const format:TextFormat = t.length > 0 ? t.getTextFormat(0, 1) : new TextFormat();
			trace(what + ": " + t.text + " | " + t.htmlText);
			trace("  " + format.color, format.size, format.bold, t.defaultTextFormat.color, t.defaultTextFormat.size);
		}
	}
}
