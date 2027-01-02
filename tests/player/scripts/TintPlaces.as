package
{
	import flash.display.*;
	import flash.filters.*;

	// Squares of whole and broken sizes at whole and broken places, under a
	// colour matrix that swaps red and green: each a Shape in a sprite, the
	// same in screen mode, a Shape, a Bitmap stretched to them, and drawn by
	// a sprite itself. adl draws each into a bitmap before it filters it,
	// which may leave out the last pixel its right or bottom edge enters,
	// sooner where it holds no Shape.
	public class TintPlaces extends MovieClip
	{
		private static const SIZES:Array = [13, 13.3, 13.5, 14, 14.8];
		private static const PLACES:Array = [3, 3.3, 4, 4.45, 5.7];

		private function square(size:Number, kind:int):DisplayObject
		{
			if (kind == 3)
			{
				var bitmap:Bitmap = new Bitmap(new BitmapData(20, 20, false, 0x2040d0));
				bitmap.width = size;
				bitmap.height = size;
				return bitmap;
			}

			var shape:Shape = new Shape();
			var sprite:Sprite = new Sprite();
			var g:Graphics = kind == 4 ? sprite.graphics : shape.graphics;
			g.beginFill(0x2040d0);
			g.drawRect(0, 0, size, size);
			g.endFill();
			if (kind == 2)
			{
				return shape;
			}

			if (kind < 2)
			{
				sprite.addChild(shape);
			}

			sprite.blendMode = kind == 1 ? BlendMode.SCREEN : BlendMode.NORMAL;
			return sprite;
		}

		public function TintPlaces()
		{
			graphics.beginFill(0x606060);
			graphics.drawRect(0, 0, 600, 120);
			graphics.endFill();
			for (var kind:int = 0; kind < 5; kind++)
			{
				for (var i:int = 0; i < SIZES.length; i++)
				{
					for (var j:int = 0; j < PLACES.length; j++)
					{
						var o:DisplayObject = square(SIZES[i], kind);
						o.x = kind * 120 + i * 24 + PLACES[j];
						o.y = j * 24 + PLACES[j];
						o.filters = [new ColorMatrixFilter([0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0])];
						addChild(o);
					}
				}
			}
			trace("drawn");
		}
	}
}
