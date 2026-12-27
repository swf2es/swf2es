package
{
	import flash.display.BitmapData;
	import flash.display.DisplayObject;
	import flash.display.MovieClip;
	import flash.display.Sprite;
	import flash.events.Event;

	/**
	 * A SWF's shapes as masks (tests/shape-masks.ts): the script masks set,
	 * then, once a frame is drawn, what a shape test of each cell finds along
	 * its middle, and what a bitmap it is drawn into has there.
	 */
	public dynamic class ShapeMasks extends MovieClip
	{
		private static const ACROSS:Array = [3, 6, 12, 21, 31];

		public function ShapeMasks()
		{
			for (var i:int = 0; i < numChildren; i++)
			{
				const cell:Sprite = Sprite(getChildAt(i));
				const mask:DisplayObject = cell.getChildByName("m");
				if (mask)
				{
					cell.getChildByName("p").mask = mask;
				}
			}

			addEventListener(Event.ENTER_FRAME, frame);
		}

		private function frame(e:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, frame);

			// Before the draw, after which Flash counts a mask layer's lines in hits till the next frame.
			const lines:Array = [];
			var cell:DisplayObject;
			var x:Number;
			for (var i:int = 0; i < numChildren; i++)
			{
				cell = getChildAt(i);
				lines[i] = cell.name + " ";
				for each (x in ACROSS)
				{
					lines[i] += cell.hitTestPoint(cell.x + x, cell.y + 14, true) ? "x" : ".";
				}
			}

			const shown:BitmapData = new BitmapData(356, 174, true, 0);
			shown.draw(this);
			for (i = 0; i < numChildren; i++)
			{
				cell = getChildAt(i);
				lines[i] += " ";
				for each (x in ACROSS)
				{
					lines[i] += shown.getPixel32(cell.x + x, cell.y + 14) ? "x" : ".";
				}

				trace(lines[i]);
			}
		}
	}
}
