package
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.text.TextField;
	import flash.text.TextFormat;
	import flash.text.TextLineMetrics;

	// The heights of device text's lines, which GDI takes from the font for
	// each size, and what goes by them: textHeight, an autosized field's
	// height, where each line and character is, how far a field scrolls and
	// its last line shown. No width, which the browser's faces decide.
	public class TextDeviceHeights extends Sprite
	{
		private static function field(format:TextFormat, text:String, height:Number = 100):TextField
		{
			const t:TextField = new TextField();
			t.multiline = true;
			t.width = 400;
			t.height = height;
			t.defaultTextFormat = format;
			t.text = text;
			return t;
		}

		private static function heights(t:TextField, line:int = 0):String
		{
			const m:TextLineMetrics = t.getLineMetrics(line);
			return m.ascent + "+" + m.descent;
		}

		private static function scrolls(font:String, size:int, bold:Boolean, leading:int):void
		{
			const format:TextFormat = new TextFormat(font, size, 0, bold, null, null, null, null, null, null, null, null, leading);
			const at:Array = [];
			var last:String = "";
			// A field of its own for each height: Flash's tell of the height before when resized.
			for (var h:int = 4; h < 3 * (size + leading + 6); h++)
			{
				const t:TextField = field(format, "One line\nand another\nand a last", h);
				const now:String = t.maxScrollV + "/" + t.bottomScrollV;
				if (now != last)
				{
					at.push(h + ":" + now);
					last = now;
				}
			}
			trace("scroll", font, size, bold, leading, t.textHeight, at.join(" "));
		}

		public function TextDeviceHeights()
		{
			var name:String;
			var size:int;
			for each (name in ["_sans", "_serif", "_typewriter", "Arial", "Arial Black", "Comic Sans MS", "Courier New", "Georgia", "Helvetica", "Impact", "Times", "Times New Roman", "Trebuchet MS", "Verdana", "Webdings"])
			{
				for (var style:int = 0; style < 4; style++)
				{
					const sizes:Array = [];
					for (size = 1; size <= 127; size += size < 32 ? 1 : 19)
					{
						sizes.push(heights(field(new TextFormat(name, size, 0, (style & 1) != 0, (style & 2) != 0), "Hg")));
					}
					trace(name, style, sizes.join(" "));
				}
			}

			for each (name in ["ARIAL", "arial", "_SANS", "Arial,Verdana", "Verdana,Arial", "verdana, arial", "Georgia,_sans"])
			{
				trace("name", name, heights(field(new TextFormat(name, 26), "Hg")));
			}

			for each (size in [0, -3])
			{
				trace("size", size, heights(field(new TextFormat("Arial", size), "Hg")), field(new TextFormat("Arial", size), "Hg").textHeight);
			}

			for each (size in [11, 12, 13, 14, 16, 18, 26])
			{
				scrolls("Arial", size, true, 1);
				scrolls("Arial", size, false, 0);
				scrolls("Verdana", size, false, 2);
				scrolls("_serif", size, false, 0);
			}

			const empty:TextField = field(new TextFormat("Arial", 13), "");
			trace("empty", heights(empty), empty.textHeight);
			empty.type = "input";
			trace("empty", heights(empty), empty.textHeight);
			addEventListener(Event.ADDED_TO_STAGE, places);
		}

		// Where lines of several sizes and fonts are, one of them empty: getCharBoundaries tells
		// other units off the stage.
		private function places(event:Event):void
		{
			const mixed:TextField = field(new TextFormat("Arial", 12), "Arial Georgia\n\nTimes");
			addChild(mixed);
			mixed.autoSize = "left";
			mixed.setTextFormat(new TextFormat("Georgia", 19), 6, 13);
			mixed.setTextFormat(new TextFormat("Courier New", 25), 14, 15);
			mixed.setTextFormat(new TextFormat("Times New Roman", 9, 0, true), 15, 20);
			for (var i:int = 0; i < mixed.numLines; i++)
			{
				trace("mixed", i, heights(mixed, i), mixed.getLineOffset(i));
			}
			trace("mixed", mixed.textHeight, mixed.height);
			for each (i in [0, 6, 15])
			{
				trace("mixed", i, mixed.getCharBoundaries(i).y, mixed.getCharBoundaries(i).height);
			}
			const lines:Array = [];
			for (var y:int = 0; y < 60; y++)
			{
				lines.push(mixed.getLineIndexAtPoint(3, y));
			}
			trace("mixed", lines.join(" "));
		}
	}
}
