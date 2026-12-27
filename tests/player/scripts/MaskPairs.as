package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;

	/**
	 * Objects set to mask each other, themselves and one after another: an
	 * object is masked by one, or masks one, never both, and `mask` gives the
	 * other of the two either way.
	 */
	public class MaskPairs extends Sprite
	{
		private const _bars:Array = [];

		public function MaskPairs()
		{
			const a:Sprite = bar("a", 0);
			const b:Sprite = bar("b", 3);
			const c:Sprite = bar("c", 6);

			a.mask = b;
			tell("a by b");
			b.mask = a;
			tell("b by a, masked by it");
			a.mask = a;
			tell("a by itself");
			b.mask = null;
			tell("b by none");

			a.mask = b;
			b.mask = null;
			tell("a's mask by none");
			b.mask = a;
			c.mask = b;
			tell("c by b, masked by a");
			a.mask = b;
			tell("a by b, masking c");
			b.mask = c;
			tell("b by c, masking a");
			a.mask = c;
			tell("a by c, masking b");
		}

		private function bar(name:String, x:Number):Sprite
		{
			const s:Sprite = new Sprite();
			s.name = name;
			s.graphics.beginFill(name.charCodeAt(0));
			s.graphics.drawRect(x, 0, 8, 1);
			addChild(s);
			_bars.push(s);
			return s;
		}

		private function tell(step:String):void
		{
			var line:String = step + ":";
			for each (var s:Sprite in _bars)
			{
				line += " " + s.name + "-" + (s.mask ? s.mask.name : "");
			}

			const shown:BitmapData = new BitmapData(16, 1, true, 0);
			shown.draw(this);
			line += " ";
			for (var x:int = 0; x < 16; x++)
			{
				line += shown.getPixel32(x, 0) ? String.fromCharCode(shown.getPixel(x, 0)) : ".";
			}

			trace(line);
		}
	}
}
