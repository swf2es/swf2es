package
{
	import flash.display.BitmapData;
	import flash.display.DisplayObject;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.filters.BitmapFilter;
	import flash.filters.BlurFilter;
	import flash.filters.GlowFilter;
	import flash.geom.Point;
	import flash.geom.Rectangle;

	/**
	 * Blurs and glows of one to three passes on the stage, and drawn into
	 * bitmaps, whose pixels scripts read: the alphas along the middle of
	 * each, the bounds of all that is not clear, and whether the first pixel
	 * of the filter's rect there is hit at a threshold of 1.
	 */
	public class FilteredDraws extends Sprite
	{
		private static const CELL_WIDTH:int = 46;
		private static const CELL_HEIGHT:int = 42;
		private static const BLURS:Array = [[2, 2], [4, 4], [5, 5], [6, 6], [8, 8], [6, 3], [3.3, 3.3]];

		public function FilteredDraws()
		{
			for (var i:int = 0; i < BLURS.length; i++)
			{
				for (var quality:int = 1; quality <= 3; quality++)
				{
					const x:Number = BLURS[i][0];
					const y:Number = BLURS[i][1];
					const column:int = i * 3 + quality - 1;
					cell(column, 0, "blur", x, y, quality, new BlurFilter(x, y, quality));
					cell(column, 1, "glow", x, y, quality, new GlowFilter(0x00ff00, 1, x, y, 2, quality));
					cell(column, 2, "knockout", x, y, quality, new GlowFilter(0x00ff00, 1, x, y, 2, quality, false, true));
					cell(column, 3, "inner", x, y, quality, new GlowFilter(0x00ff00, 1, x, y, 2, quality, true));
				}
			}
		}

		private function cell(column:int, row:int, name:String, x:Number, y:Number, quality:int, filter:BitmapFilter):void
		{
			const shown:DisplayObject = filtered(filter);
			shown.x += column * CELL_WIDTH;
			shown.y += row * CELL_HEIGHT;
			addChild(shown);

			// In a parent of its own, as a draw leaves out what is set on the object itself but its filters.
			const holder:Sprite = new Sprite();
			holder.addChild(filtered(filter));
			const drawn:BitmapData = new BitmapData(CELL_WIDTH, CELL_HEIGHT, true, 0);
			drawn.draw(holder);

			var alphas:String = "";
			for (var i:int = 0; i < CELL_WIDTH / 2; i++)
			{
				alphas += " " + (drawn.getPixel32(i, CELL_HEIGHT / 2) >>> 24).toString(16);
			}

			const bounds:Rectangle = drawn.getColorBoundsRect(0xff000000, 0, false);
			const reach:int = drawn.generateFilterRect(new Rectangle(17, 17, 12, 8), filter).x;
			const hit:Boolean = drawn.hitTest(new Point(), 1, new Point(reach, CELL_HEIGHT / 2));
			trace(name, x + "x" + y, "quality " + quality + ":" + alphas, bounds, hit);
		}

		private function filtered(filter:BitmapFilter):Shape
		{
			const s:Shape = new Shape();
			s.graphics.beginFill(0x228844);
			s.graphics.drawRect(0, 0, 12, 8);
			s.x = 17;
			s.y = 17;
			s.filters = [filter];
			return s;
		}
	}
}
