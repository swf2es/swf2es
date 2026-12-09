package
{
	import flash.display.MovieClip;
	import flash.text.TextField;
	import flash.text.TextFormat;

	public class LoadedFontInner extends MovieClip
	{
		public function LoadedFontInner()
		{
			var field:TextField = new TextField();
			field.embedFonts = true;
			field.defaultTextFormat = new TextFormat("Probe", 20, 0x000000);
			field.text = "A";
			trace("loaded font width", field.textWidth >= 8);
			addChild(field);

			// A second field from this SWF keeps its version inside the older parent.
			var scrolled:TextField = new TextField();
			scrolled.embedFonts = true;
			scrolled.defaultTextFormat = field.defaultTextFormat;
			scrolled.multiline = true;
			scrolled.height = 24;
			scrolled.text = "A\nA\nA";
			scrolled.scrollV = 2;
			trace("loaded bounds", scrolled.getCharBoundaries(2).y);
		}
	}
}

package
{
	import flash.text.TextField;

	public class LinkedField extends TextField
	{
	}
}
