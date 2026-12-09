package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.IBitmapDrawable;
	import flash.display.Sprite;
	import flash.geom.Matrix;
	import flash.geom.Rectangle;

	public class BitmapMinify extends Sprite
	{
		public function BitmapMinify()
		{
			var src:BitmapData = new BitmapData(8, 8, false, 0);
			for (var y:int = 0; y < 8; y++)
			{
				for (var x:int = 0; x < 8; x++)
				{
					src.setPixel(x, y, (x * 28 << 16) | (y * 28 << 8) | (((x + y) & 1) * 255));
				}
			}
			for each (var factor:Number in [0.5, 0.25, 0.125])
			{
				var m:Matrix = new Matrix(factor, 0, 0, factor);
				trace("level", factor, pixel(src, m), pixel(new Bitmap(src), m));
			}
			trace("quarter turn", pixel(src, new Matrix(0, 0.5, -0.5, 0, 4, 0)));
			trace("one axis", pixel(src, new Matrix(0.5, 0, 0, 1)));
			var odd:BitmapData = new BitmapData(7, 7, false, 0);
			odd.copyPixels(src, odd.rect, odd.rect.topLeft);
			trace("odd", pixel(odd, new Matrix(0.5, 0, 0, 0.5)));
			for each (var wrapped:Boolean in [false, true])
			{
				var self:BitmapData = src.clone();
				var source:IBitmapDrawable = wrapped ? new Bitmap(self) : self;
				self.draw(source, new Matrix(0.5, 0, 0, 0.5, 2, 2));
				trace("overlap", wrapped, self.getPixel(3, 3).toString(16), self.getPixel(4, 4).toString(16));
			}
			var edges:BitmapData = new BitmapData(5, 4, false, 0);
			edges.copyPixels(src, edges.rect, edges.rect.topLeft);
			edges.setPixel(4, 0, 0x660000);
			edges.setPixel(4, 1, 0x0000cc);
			var part:BitmapData = new BitmapData(3, 3, true, 0);
			part.draw(edges, new Matrix(0.25, 0, 0, 0.5), null, null, null, true);
			// Partial-pixel alpha rounding differs by one. The blue sample distinguishes the rows.
			trace("edge", part.getPixel(1, 0) & 255);
			part.draw(edges, new Matrix(0.6, 0, 0, 0.6), null, null, null, true);
			trace("interior", part.getPixel(1, 1).toString(16));

			src.fillRect(new Rectangle(0, 0, 4, 4), 0xff234567);
			trace("after write", pixel(src, new Matrix(0.25, 0, 0, 0.25)));

			var alpha:BitmapData = new BitmapData(2, 2, true, 0);
			alpha.setPixel32(1, 0, 0x33ff0000);
			alpha.setPixel32(0, 1, 0xaa00ff00);
			alpha.setPixel32(1, 1, 0xff0000ff);
			trace("alpha", pixel(alpha, new Matrix(0.5, 0, 0, 0.5)));

			var checks:BitmapData = new BitmapData(2, 2, false, 0);
			checks.setPixel(1, 0, 0xffffff);
			checks.setPixel(0, 1, 0xffffff);
			m = new Matrix(0.5, 0, 0, 0.5);
			trace("checker", pixel(checks, m), pixel(checks, m, true));
			var strip:BitmapData = new BitmapData(8, 1, false, 0);
			for (x = 0; x < 8; x++)
			{
				strip.setPixel(x, 0, x * 32 * 0x010101);
			}
			m = new Matrix(0.125, 0, 0, 1);
			trace("strip", pixel(strip, m), pixel(strip, m, true));
		}

		private function pixel(source:IBitmapDrawable, matrix:Matrix, smooth:Boolean = false):String
		{
			var out:BitmapData = new BitmapData(1, 1, true, 0);
			out.draw(source, matrix, null, null, null, smooth);
			return out.getPixel32(0, 0).toString(16);
		}
	}
}
