package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.GradientType;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.display.StageQuality;
	import flash.geom.Matrix;

	// Gradients drawn into bitmaps through matrices that enlarge them
	// (cases.ts, enlarged-gradient-draws): read at the bitmap's pixels' top
	// left corners at every quality and scale, and off a whole pixel placed on
	// the grid of the quality's samples.
	public class EnlargedGradientDraws extends Sprite
	{
		private static const SIDE:int = 32;
		private static const COLUMNS:int = 12;

		public function EnlargedGradientDraws()
		{
			var count:int = 0;
			for each (var type:String in [GradientType.LINEAR, GradientType.RADIAL])
			{
				for each (var quality:String in [StageQuality.LOW, StageQuality.MEDIUM, StageQuality.HIGH,
							StageQuality.BEST])
				{
					for each (var scale:Number in [0.5, 1, 6, 40])
					{
						for each (var off:Number in [0, 0.15, 0.6])
						{
							var bitmap:Bitmap = new Bitmap(drawn(type, quality, scale, off));
							bitmap.x = 4 + (count % COLUMNS) * (SIDE + 4);
							bitmap.y = 4 + int(count / COLUMNS) * (SIDE + 4);
							addChild(bitmap);
							count++;
						}
					}
				}
			}

			trace("drawn", count);
		}

		/** A square of a gradient some 24 pixels across on the bitmap whatever its own size. */
		private function drawn(type:String, quality:String, scale:Number, off:Number):BitmapData
		{
			var reach:Number = SIDE / scale;
			var shape:Shape = new Shape();
			var square:Matrix = new Matrix();
			square.createGradientBox(24 / scale, 24 / scale, Math.PI / 9, -12 / scale, -12 / scale);
			shape.graphics.beginGradientFill(type, [0, 0xFFFFFF], [1, 1], [0, 255], square, "reflect");
			shape.graphics.drawRect(-reach, -reach, 2 * reach, 2 * reach);
			shape.graphics.endFill();
			var bitmap:BitmapData = new BitmapData(SIDE, SIDE, false, 0xFF00FF);
			var place:Matrix = new Matrix(scale, 0, 0, scale, SIDE / 2 + off, SIDE / 2 - off);
			bitmap.drawWithQuality(shape, place, null, null, null, false, quality);
			return bitmap;
		}
	}
}
