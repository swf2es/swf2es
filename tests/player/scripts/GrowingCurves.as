package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.Graphics;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Matrix;

	// A ring of a pixel and a half growing from its own size to 65 times it
	// (cases.ts, growing-curves), on the stage and drawn into a bitmap: as
	// round at each size as one of that size is. It keeps its curves as it
	// shrinks again on the last frame.
	public class GrowingCurves extends Sprite
	{
		private static const SCALES:Array = [1, 4, 9, 17, 40, 65, 6];

		private var _ring:Shape = new Shape();
		private var _drawn:BitmapData = new BitmapData(200, 200, false, 0xFFFFFF);
		private var _frame:int = 0;

		public function GrowingCurves()
		{
			circles(_ring.graphics);
			_ring.x = 110;
			_ring.y = 110;
			addChild(_ring);
			var bitmap:Bitmap = new Bitmap(_drawn);
			bitmap.x = 230;
			bitmap.y = 10;
			addChild(bitmap);
			addEventListener(Event.ENTER_FRAME, grow);
			grow(null);
		}

		private static function circles(g:Graphics):void
		{
			g.beginFill(0x204080);
			circle(g, 30, 30);
			circle(g, 20, 20);
			g.endFill();
			g.beginFill(0xC03020);
			circle(g, 16, 8);
			g.endFill();
		}

		/** An ellipse of eight curves between whole twips, which the pen keeps. */
		private static function circle(g:Graphics, width:int, height:int):void
		{
			const reach:Number = 1 / Math.cos(Math.PI / 8);
			g.moveTo(width / 20, 0);
			for (var i:int = 1; i <= 8; i++)
			{
				const middle:Number = (i - 0.5) * Math.PI / 4;
				const end:Number = i * Math.PI / 4;
				g.curveTo(Math.round(Math.cos(middle) * width * reach) / 20,
						Math.round(Math.sin(middle) * height * reach) / 20,
						Math.round(Math.cos(end) * width) / 20, Math.round(Math.sin(end) * height) / 20);
			}
		}

		private function grow(event:Event):void
		{
			if (_frame == SCALES.length)
			{
				return;
			}

			const scale:Number = SCALES[_frame++];
			_ring.scaleX = _ring.scaleY = scale;
			_drawn.fillRect(_drawn.rect, 0xFFFFFF);
			_drawn.draw(_ring, new Matrix(scale, 0, 0, scale, 100, 100));
			trace("scale", scale);
		}
	}
}
