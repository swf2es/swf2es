package
{
	import flash.display.*;
	import flash.filters.ColorMatrixFilter;
	import flash.geom.*;

	// Colour matrices on display objects of every alpha: each a bitmap or a
	// shape filled with one, drawn into a bitmap and held to what
	// applyFilter makes of it, pixel for pixel. Flash maps an object's
	// pixels in fours from its left edge, wherever it stands and however
	// much of it the bitmap drawn into cuts off, so that widths and places
	// are of every remainder. A cut parts no two pixels Flash maps by each
	// other's alpha, where swf2es may be a level off. Then some of them on
	// the stage.
	public class ShownColorMatrix extends MovieClip
	{
		private static const IDENTITY:Array = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
		private static const NEAR:Array = [1.0001, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
		private static const GREY:Array = [0.3086, 0.6094, 0.082, 0, 0, 0.3086, 0.6094, 0.082, 0, 0, 0.3086, 0.6094, 0.082, 0, 0, 0, 0, 0, 1, 0];
		private static const INVERT:Array = [-1, 0, 0, 0, 255, 0, -1, 0, 0, 255, 0, 0, -1, 0, 255, 0, 0, 0, 1, 0];
		private static const TINT:Array = [0.5, 0, 0, 0, 100, 0, 0.7, 0, 0, 20.5, 0, 0, 1.3, 0, -30, 0, 0, 0, 0.8, 0];
		private static const FILL:Array = [1, 0, 0, 0, 10, 0, 1, 0, 0, 20, 0, 0, 1, 0, 30, 0, 0, 0, 1, 40];
		// Past what adl's whole numbers hold, which it maps by floats.
		private static const HUGE:Array = [30, 0, 0, 0, -3000, 0, 30, 0, 0, -3000, 0, 0, 30, 0, -3000, 0, 0, 0, 1, 0];

		public function ShownColorMatrix()
		{
			var all:BitmapData = everyAlpha(256, 64);
			var names:Array = ["identity", "near", "grey", "invert", "tint", "fill", "huge"];
			var matrices:Array = [IDENTITY, NEAR, GREY, INVERT, TINT, FILL, HUGE];
			for (var i:int = 0; i < names.length; i++)
			{
				check(names[i], new Bitmap(all), all, matrices[i], 3, 2, 262, 68);
			}

			for (var width:int = 20; width < 25; width++)
			{
				var sheet:BitmapData = everyAlpha(width, 9);
				check("bitmap " + width, new Bitmap(sheet), sheet, TINT, width - 18, 1, 40, 12);
				check("shape " + width, filled(sheet), sheet, TINT, width - 19, 1, 40, 12);
			}

			var cut:BitmapData = everyAlpha(27, 9);
			for (var x:int = -8; x < 0; x += 2)
			{
				check("left " + x, new Bitmap(cut), cut, TINT, x, 0, 40, 9);
				check("right " + x, new Bitmap(cut), cut, TINT, 4, 0, 31 + x, 9);
				check("both " + x, filled(cut), cut, TINT, x, -2, 12, 5);
			}

			// On the stage: every alpha over grey, whole, and cut by the stage's sides.
			graphics.beginFill(0x808080);
			graphics.drawRect(0, 0, 280, 240);
			for (i = 1; i < names.length - 1; i++)
			{
				place(new Bitmap(everyAlpha(256, 30)), matrices[i], 5 + i, 34 * i - 30);
			}
			place(new Bitmap(everyAlpha(63, 20)), TINT, -30, 210);
			place(filled(everyAlpha(63, 20)), INVERT, 239, 210);
		}

		private function place(object:DisplayObject, matrix:Array, x:Number, y:Number):void
		{
			object.x = x;
			object.y = y;
			object.filters = [new ColorMatrixFilter(matrix)];
			addChild(object);
		}

		private function filled(data:BitmapData):Shape
		{
			var shape:Shape = new Shape();
			shape.graphics.beginBitmapFill(data, null, false, false);
			shape.graphics.drawRect(0, 0, data.width, data.height);
			shape.graphics.endFill();
			return shape;
		}

		// Alpha rises along the rows, a clear pixel now and then beside covered ones.
		private function everyAlpha(width:int, height:int):BitmapData
		{
			var data:BitmapData = new BitmapData(width, height, true, 0);
			for (var y:int = 0; y < height; y++)
			{
				for (var x:int = 0; x < width; x++)
				{
					var alpha:uint = (x + y) % 23 == 5 ? 0 : (width == 256 ? x : x * 29 + y * 53) & 255;
					data.setPixel32(x, y, alpha << 24 | (y * 37 + x * 5 & 255) << 16 | (255 - y * 4 & 255) << 8 | x * 7 + y * 3 & 255);
				}
			}
			return data;
		}

		// `object`, which shows `data`, at x, y in a bitmap of width by height.
		private function check(name:String, object:DisplayObject, data:BitmapData, matrix:Array, x:int, y:int, width:int, height:int):void
		{
			var filter:ColorMatrixFilter = new ColorMatrixFilter(matrix);
			var applied:BitmapData = new BitmapData(data.width, data.height, true, 0);
			applied.applyFilter(data, data.rect, new Point(), filter);
			var expected:BitmapData = new BitmapData(width, height, true, 0);
			expected.copyPixels(applied, applied.rect, new Point(x, y));

			object.x = x;
			object.y = y;
			object.filters = [filter];
			var holder:Sprite = new Sprite();
			holder.addChild(object);
			var shown:BitmapData = new BitmapData(width, height, true, 0);
			shown.draw(holder);

			var differ:int = 0;
			var sum:uint = 0;
			for (var py:int = 0; py < height; py++)
			{
				for (var px:int = 0; px < width; px++)
				{
					var pixel:uint = shown.getPixel32(px, py);
					sum = (sum * 31 + (pixel >>> 16) * 7 + (pixel & 0xffff)) % 1000003;
					if (pixel != expected.getPixel32(px, py))
					{
						differ++;
					}
				}
			}
			trace(name, "differ", differ, "sum", sum);
		}
	}
}
