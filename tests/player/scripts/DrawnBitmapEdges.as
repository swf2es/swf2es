package
{
	import flash.display.*;
	import flash.filters.*;
	import flash.geom.*;
	import flash.text.TextField;

	// The bitmap Flash keeps of a cached or filtered object as BitmapData.draw
	// draws it: which pixels it covers, told by a colour matrix that fills
	// clear ones. Shapes, lines by width and scale, scroll rectangles, text
	// fields, masks, filtered and cached children, turned and scaled, at
	// parts of a pixel. Then what those pixels cut off, drawn: the last
	// column of a square between pixels is lost once it is cached. Last, a
	// draw takes the scroll rectangles set before it.
	public class DrawnBitmapEdges extends MovieClip
	{
		private static const FILL:Array = [new ColorMatrixFilter([1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 200])];
		private static const PLACES:Array = [0, 0.2, 0.3, 0.5, 0.6, 0.7, 0.8, 0.9];
		private static const SIZES:Array = [9, 9.1, 9.2, 9.3, 9.5, 9.6, 9.7, 9.9];

		public function DrawnBitmapEdges()
		{
			squares();
			lines();
			others();
			within();
			scrolls();
			pictures();
		}

		private function squares():void
		{
			for each (var size:Number in SIZES)
			{
				trace("size", size, box(square(0, size)), box(shape(0, size)), box(square(-size, size)));
			}

			for each (var place:Number in PLACES)
			{
				trace("at", place, box(square(0, 9), place), box(shape(0, 9), place), box(square(0, 9), -place));
			}

			for each (var turn:Number in [30, 90, 180, 200])
			{
				trace("turned", turn, box(turned(square(0, 9), turn)), box(turned(shape(0, 9), turn)));
			}
		}

		private function lines():void
		{
			for each (var scale:Number in [1, 2, 0.5])
			{
				var told:String = "";
				for each (var width:Number in [0, 0.25, 0.5, 0.6, 1, 1.5, 1.9, 2.5, 3, 4])
				{
					var line:Sprite = new Sprite();
					line.graphics.lineStyle(width, 0xff0000);
					line.graphics.drawRect(0, 0, 9.3 / scale, 9 / scale);
					line.scaleX = line.scaleY = scale;
					told += " " + box(line);
				}
				trace("lines by", scale + told);
			}

			// Within the fill a line counts for nothing.
			for each (var reach:Number in [5, 8, 8.4, 9])
			{
				var both:Sprite = square(0, 9);
				both.graphics.lineStyle(1, 0xff0000);
				both.graphics.drawRect(1, 1, reach - 1, reach - 1);
				trace("line to", reach, box(both));
			}
		}

		private function others():void
		{
			for each (var size:Number in SIZES)
			{
				var text:TextField = new TextField();
				text.width = size;
				text.height = 9;
				var scaled:Bitmap = new Bitmap(new BitmapData(9, 9, false, 0));
				scaled.scaleX = size / 9;
				trace("text", size, box(text), "bitmap", box(scaled));
			}

			for each (var edge:Number in [5.5, 6, 6.2, 6.5, 6.6, 7.5])
			{
				trace("scroll", edge, box(scrolled(0, edge)), box(scrolled(0.3, edge)), box(scrolled(edge, 9)));
			}
		}

		private function within():void
		{
			for each (var place:Number in PLACES)
			{
				var blurred:Sprite = square(0, 9);
				blurred.filters = [new BlurFilter(8, 8)];
				var shadowed:Shape = shape(0, 9);
				shadowed.filters = [new DropShadowFilter(6, 0, 0, 1, 2, 2)];
				var cached:Sprite = square(0, 9);
				cached.cacheAsBitmap = true;
				blurred.x = shadowed.x = cached.x = place;
				trace("in it at", place, box(holding(blurred)), box(holding(shadowed)), box(holding(cached)));
			}

			for each (var size:Number in [5, 9.3, 15])
			{
				var masked:Sprite = square(0, 9);
				var mask:Sprite = square(3, size);
				var both:Sprite = holding(masked, mask);
				masked.mask = mask;
				trace("masked by", size, box(both));
			}

			for each (var kind:BitmapFilter in [new DropShadowFilter(5, 0, 0, 1, 2, 2), new GradientGlowFilter(4, 45, [0xff0000, 0xff], [1, 1], [0, 255], 6, 6), new BevelFilter(4, 45), new ConvolutionFilter(5, 1, [1, 1, 1, 1, 1], 5)])
			{
				var inner:Shape = shape(0, 9);
				inner.filters = [kind];
				var alone:Sprite = square(0, 9);
				alone.x = alone.y = 30;
				alone.filters = [kind];
				var into:BitmapData = new BitmapData(80, 80, true, 0);
				into.draw(holding(alone));
				trace("filtered", kind, box(holding(inner)), into.getColorBoundsRect(0xff000000, 0, false));
			}

			var hidden:Sprite = square(5, 9);
			hidden.visible = false;
			trace("hidden in it", box(holding(square(0, 9), hidden)));
		}

		private function scrolls():void
		{
			var outer:Sprite = holding(square(0, 40));
			var inner:DisplayObject = outer.getChildAt(0);
			var elsewhere:Sprite = square(0, 40);
			var into:BitmapData = new BitmapData(60, 60, true, 0);
			inner.scrollRect = elsewhere.scrollRect = new Rectangle(5, 5, 10, 12);
			trace("scroll set", inner.width, inner.height, elsewhere.width);
			into.draw(outer);
			trace("drawn", inner.width, inner.height, elsewhere.width, into.getColorBoundsRect(0xff000000, 0, false));
			inner.scrollRect = null;
			trace("taken off", inner.width, inner.height);
			into.draw(outer);
			trace("drawn", inner.width, inner.height, into.getColorBoundsRect(0xff000000, 0, false));
		}

		// A row for each kind, a place in each column, twice as large.
		private function pictures():void
		{
			for (var kind:int = 0; kind < 8; kind++)
			{
				for (var i:int = 0; i < PLACES.length; i++)
				{
					var object:DisplayObject = kind % 2 == 0 ? square(0, 9) : shape(0, 9);
					object.x = 2 + PLACES[i];
					object.y = 2 + PLACES[(i + 3) % PLACES.length];
					switch (kind >> 1)
					{
						case 0:
							break;
						case 1:
							object.cacheAsBitmap = true;
							break;
						case 2:
							object.filters = [new BlurFilter(0, 0, 1)];
							break;
						case 3:
							object.filters = [new GlowFilter(0xff0000, 1, 4, 4, 1)];
							break;
					}
					var into:BitmapData = new BitmapData(17, 16, true, 0);
					into.draw(holding(object));
					var shown:Bitmap = new Bitmap(into);
					shown.scaleX = shown.scaleY = 2;
					shown.x = 4 + i * 38;
					shown.y = 4 + kind * 34;
					addChild(shown);
				}
			}
		}

		// The first pixel and the one after the last across, then down, from the object's place.
		private function box(object:DisplayObject, place:Number = 0):String
		{
			object.x = 30 + place;
			object.y = 30;
			object.filters = FILL;
			var into:BitmapData = new BitmapData(100, 80, true, 0);
			into.draw(holding(object));
			var r:Rectangle = into.getColorBoundsRect(0xff000000, 0, false);
			return (r.left - 30) + ".." + (r.right - 30) + "/" + (r.top - 30) + ".." + (r.bottom - 30);
		}

		private function holding(... objects):Sprite
		{
			var holder:Sprite = new Sprite();
			for each (var object:DisplayObject in objects)
			{
				holder.addChild(object);
			}
			return holder;
		}

		private function turned(object:DisplayObject, by:Number):DisplayObject
		{
			object.rotation = by;
			return object;
		}

		private function scrolled(from:Number, size:Number):Sprite
		{
			var object:Sprite = square(-20, 60);
			object.scrollRect = new Rectangle(from, 0, size, 7);
			return object;
		}

		private function square(from:Number, size:Number):Sprite
		{
			var sprite:Sprite = new Sprite();
			fill(sprite.graphics, from, size);
			return sprite;
		}

		private function shape(from:Number, size:Number):Shape
		{
			var made:Shape = new Shape();
			fill(made.graphics, from, size);
			return made;
		}

		private function fill(graphics:Graphics, from:Number, size:Number):void
		{
			graphics.beginFill(0x3366cc);
			graphics.drawRect(from, from, size, size);
			graphics.endFill();
		}
	}
}
