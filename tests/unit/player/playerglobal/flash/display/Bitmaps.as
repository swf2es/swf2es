package
{
	import flash.display.*;
	import flash.filters.*;
	import flash.geom.*;
	import flash.utils.*;

	// What BitmapData's methods refuse, and in which order; a displacement
	// map's rect; and the files encode writes.
	public class Bitmaps extends Sprite
	{
		private var target:BitmapData = new BitmapData(4, 4, true, 0);
		private var source:BitmapData = new BitmapData(4, 4, true, 0);
		private var gone:BitmapData = new BitmapData(4, 4);

		public function Bitmaps()
		{
			gone.dispose();
			refusals();
			displacements();
			tables();
			files();
		}

		private function attempt(name:String, f:Function):void
		{
			try
			{
				f();
				trace(name, "done");
			}
			catch (e:Error)
			{
				trace(name, e.message);
			}
		}

		private function refusals():void
		{
			const r:Rectangle = target.rect;
			const p:Point = new Point();
			attempt("copyPixels", function():void { target.copyPixels(null, null, null); });
			attempt("copyPixels", function():void { target.copyPixels(gone, null, p); });
			attempt("copyPixels", function():void { target.copyPixels(gone, r, null); });
			attempt("copyPixels", function():void { target.copyPixels(gone, r, p); });
			attempt("merge", function():void { target.merge(gone, null, p, 1, 1, 1, 1); });
			attempt("threshold", function():void { target.threshold(source, r, p, null, 0); });
			attempt("threshold", function():void { target.threshold(source, r, p, "x", 0); });
			attempt("applyFilter", function():void { target.applyFilter(source, r, p, null); });
			attempt("generateFilterRect", function():void { target.generateFilterRect(null, null); });
			attempt("draw", function():void { target.draw(null); });
			attempt("draw", function():void { target.draw(gone); });
			attempt("hitTest", function():void { target.hitTest(p, 1, {}); });
		}

		private function displacements():void
		{
			const big:BitmapData = new BitmapData(100, 80);
			const middle:Rectangle = new Rectangle(40, 30, 20, 20);
			const red:BitmapData = new BitmapData(4, 4, false, 0xff0000);
			const origin:Point = new Point();
			for each (var mode:String in ["wrap", "color"])
			{
				trace(big.generateFilterRect(middle, new DisplacementMapFilter(red, origin, 1, 2, 100, 50, mode)));
			}
			trace(big.generateFilterRect(middle, new DisplacementMapFilter(red, origin, 3, 1, 100, 2.01, "color")));
			red.setPixel(3, 3, 0x808080);
			trace(big.generateFilterRect(middle, new DisplacementMapFilter(red, origin, 2, 2, 8, Infinity, "color")));
			const lost:DisplacementMapFilter = new DisplacementMapFilter(gone, origin, 1, 1, 100, 100, "color");
			trace(big.generateFilterRect(middle, lost), lost.mapBitmap);
			attempt("a disposed map's width", function():void { trace(lost.mapBitmap.width); });
		}

		private function tables():void
		{
			const reds:Array = [0x110000, 0x220000];
			const grown:Array = [null];
			grown[0] = {valueOf: function():uint
				{
					grown[1] = 0x330000;
					return 0x440000;
				}};
			Array.prototype[2] = 0x550000;
			const all:Array = [reds, grown];
			// Not for each, which would take the prototype's entry too.
			for (var i:int = 0; i < all.length; i++)
			{
				const b:BitmapData = new BitmapData(3, 1, false, 0);
				b.setPixel(1, 0, 0x010000);
				b.setPixel(2, 0, 0x020000);
				b.paletteMap(b, b.rect, new Point(), all[i]);
				trace(b.getPixel(0, 0).toString(16), b.getPixel(1, 0).toString(16), b.getPixel(2, 0).toString(16));
			}
			delete Array.prototype[2];
		}

		private function files():void
		{
			const b:BitmapData = new BitmapData(4, 4, true, 0xff336699);
			b.setPixel32(3, 3, 0x80336699);
			// An IHDR's colour type: 2 for RGB, 6 for RGBA.
			trace(b.encode(new Rectangle(0, 0, 2, 2), new PNGEncoderOptions())[25], b.encode(b.rect, new PNGEncoderOptions())[25]);
			attempt("off the bitmap", function():void { b.encode(new Rectangle(9, 9, 1, 1), {}); });
			attempt("no options", function():void { b.encode(b.rect, {}); });
			attempt("65500 as JPEG", function():void { new BitmapData(65500, 1).encode(new Rectangle(0, 0, 65500, 1), new JPEGEncoderOptions()); });
			attempt("65501 as JPEG", function():void { new BitmapData(65501, 1).encode(new Rectangle(0, 0, 65501, 1), new JPEGEncoderOptions()); });
		}
	}
}
