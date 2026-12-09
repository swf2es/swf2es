package
{
	import flash.display.*;
	import flash.text.*;

	// The empty line a final newline leaves, "kab<br>" or "kab\r", and
	// whether textHeight, and so an autosized field's height, counts it
	// (cases.ts's "text-final-newline"): in authored fields, read-only
	// (dynamic) and not (input), in a script's of either type, and across
	// a type changed after the text. The picture is a chat: each message,
	// ending in a <br>, measured in a hidden autosized dynamic field and
	// drawn in a copy stacked up from the one below by that height; on the
	// right the same in input fields.
	public class TextFinalNewline extends Sprite
	{
		private static function line(name:String, t:TextField, kind:String):void
		{
			// textHeight first: adl's numLines can lag a relayout until something asks for one.
			var height:Number = t.textHeight;
			trace(name, t.type, t.wordWrap ? "wrap" : "nowrap", kind, t.text.split("\r").join("|"), height, t.numLines, t.height);
		}

		private static function probe(name:String, t:TextField):void
		{
			for each (var wrap:Boolean in [false, true])
			{
				t.wordWrap = wrap;
				t.htmlText = "kab<br>";
				line(name, t, "html");
				t.text = "kab\r";
				line(name, t, "plain");
				t.text = "kab";
				line(name, t, "none");
			}
		}

		private static function script(type:String):TextField
		{
			var t:TextField = new TextField();
			t.embedFonts = true;
			t.multiline = true;
			t.autoSize = "left";
			t.visible = false;
			if (type)
			{
				t.type = type;
			}
			t.defaultTextFormat = new TextFormat("Pixel", 16, 0x000000);
			return t;
		}

		private static function stack(measure:TextField, copies:Array, messages:Array):void
		{
			var next:Number = 196;
			for (var i:int = messages.length - 1; i >= 0; i--)
			{
				measure.htmlText = messages[i];
				var copy:TextField = copies[i];
				copy.htmlText = messages[i];
				copy.autoSize = "left";
				copy.y = next - measure.height + 2;
				next = copy.y;
				trace("chat", copy.type, i, measure.textHeight, measure.height, copy.y);
			}
		}

		public function TextFinalNewline()
		{
			var a:TextField = getChildAt(0) as TextField;
			var b:TextField = getChildAt(1) as TextField;
			var f:TextField = getChildAt(2) as TextField;
			var m:TextField = getChildAt(3) as TextField;
			for each (var t:TextField in [a, b, f, m])
			{
				t.autoSize = "left";
				t.visible = false;
			}

			probe("authored-dynamic", a);
			probe("authored-input", b);
			probe("script-default", script(null));
			probe("script-input", script(TextFieldType.INPUT));

			var breaks:TextField = script(TextFieldType.INPUT);
			var fmt:TextFormat = breaks.defaultTextFormat;
			fmt.leading = 3;
			breaks.defaultTextFormat = fmt;
			trace("empty input metrics", breaks.textHeight, breaks.getLineMetrics(0).height);
			breaks.type = TextFieldType.DYNAMIC;
			trace("empty dynamic metrics", breaks.textHeight, breaks.getLineMetrics(0).height);
			breaks.text = "a\r\nb\n\rc";
			trace("paired newlines", breaks.length, breaks.numLines, breaks.getLineLength(1), breaks.text.split("\r").join("|"));
			breaks.htmlText = "a\r\nb";
			trace("paired HTML newlines", breaks.length, breaks.numLines, breaks.getLineOffset(2));
			breaks.replaceText(0, breaks.length, "a\r\nb");
			trace("paired replacement newlines", breaks.length, breaks.numLines, breaks.getLineOffset(2));

			breaks.htmlText = "a<br>\r\nb";
			breaks.setSelection(3, 4);
			trace("HTML break views", breaks.text.split("\r").join("|"), breaks.selectedText,
					breaks.getLineText(1).charCodeAt(0), breaks.getLineText(2).charCodeAt(0));
			breaks.replaceText(2, 3, "c");
			breaks.appendText("\rd");
			trace("edited break views", breaks.length, breaks.text.split("\r").join("|"));
			breaks.htmlText = "a\r\nb";
			breaks.setSelection(1, 2);
			breaks.text = "a\r\rb";
			trace("reset layout selection", breaks.selectionBeginIndex, breaks.selectionEndIndex);
			breaks.htmlText = "a\r\nb";
			breaks.setSelection(1, 2);
			breaks.text = breaks.text;
			trace("reset public selection", breaks.length, breaks.selectionBeginIndex, breaks.selectionEndIndex);
			breaks.text = "a\r\nb";
			trace("plain break views", breaks.text.split("\r").join("|"), breaks.getLineText(1).charCodeAt(0));

			// The type changed after the text, with nothing set since.
			var e:TextField = script(null);
			e.htmlText = "kab<br>";
			line("script-switch", e, "html");
			e.type = TextFieldType.INPUT;
			line("script-switch", e, "html");
			e.type = TextFieldType.DYNAMIC;
			line("script-switch", e, "html");
			e.wordWrap = true;
			e.text = "kab\r";
			e.type = TextFieldType.INPUT;
			line("script-switch", e, "plain");

			f.htmlText = "kab<br>";
			line("authored-switch", f, "html");
			f.type = TextFieldType.DYNAMIC;
			line("authored-switch", f, "html");
			f.type = TextFieldType.INPUT;
			line("authored-switch", f, "html");
			a.htmlText = "kab<br>";
			a.type = TextFieldType.INPUT;
			line("authored-dynamic-switch", a, "html");
			a.type = TextFieldType.DYNAMIC;
			line("authored-dynamic-switch", a, "html");

			var messages:Array = [
					"<font color=\"#cc6600\">[ab] kab ab</font><br>",
					"<font color=\"#008888\">bak ab. kab ba</font><br>",
					"<font color=\"#8040c0\">ab ba kab bak ab ba kab ab bak ab ba</font><br>",
					"<font color=\"#2060a0\">[ko] bik ab</font><br>"
				];
			var left:Array = [];
			var right:Array = [];
			for (var i:int = 0; i < messages.length; i++)
			{
				left.push(getChildAt(4 + i));
				right.push(getChildAt(4 + messages.length + i));
			}
			stack(m, left, messages);
			// The input column measures each message in its own field.
			for (i = 0; i < messages.length; i++)
			{
				var r:TextField = right[i];
				r.htmlText = messages[i];
				r.autoSize = "left";
			}
			var next:Number = 196;
			for (i = messages.length - 1; i >= 0; i--)
			{
				r = right[i];
				r.y = next - r.height + 2;
				next = r.y;
				trace("chat", r.type, i, r.textHeight, r.height, r.y);
			}
		}
	}
}
