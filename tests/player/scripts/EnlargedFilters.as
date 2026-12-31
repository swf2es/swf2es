// Bevels, gradient filters, displacement maps and convolutions on a stage of
// 300 by 220 a host shows at three times its size: Flash filters the
// screen's pixels, not the stage's, so its frame is that of the SWF built
// three times larger, whose shapes, blurs, distances and map are too. A
// convolution's matrix is of the screen's pixels, and stays.
package
{
	import flash.display.BitmapData;
	import flash.display.Graphics;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.filters.BevelFilter;
	import flash.filters.BitmapFilter;
	import flash.filters.ConvolutionFilter;
	import flash.filters.DisplacementMapFilter;
	import flash.filters.DropShadowFilter;
	import flash.filters.GlowFilter;
	import flash.filters.GradientBevelFilter;
	import flash.filters.GradientGlowFilter;
	import flash.geom.Point;

	public class EnlargedFilters extends Sprite
	{
		private var zoom:int;

		public function EnlargedFilters()
		{
			addEventListener(Event.ENTER_FRAME, build);
		}

		private function build(e:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, build);
			zoom = loaderInfo.width / 300;
			graphics.beginFill(0x8899ee);
			graphics.drawRect(0, 0, 300 * zoom, 220 * zoom);

			var z:int = zoom;
			var bevel:BevelFilter = new BevelFilter(4 * z, 45, 0xffffff, 1, 0, 1, 4 * z, 4 * z, 1, 1);
			show(10, 10, [bevel]);
			show(80, 10, [new BevelFilter(3 * z, 45, 0xffff00, 1, 0xff0000, 0.7, 4 * z, 4 * z, 1, 2, "full")]);
			show(150, 10, [new BevelFilter(3 * z, 45, 0xffff00, 1, 0xff0000, 0.7, 4 * z, 4 * z, 1, 2, "outer", true)]);
			show(220, 10, [bevel, new DropShadowFilter(4 * z, 45, 0, 0.6, 4 * z, 4 * z)]);

			show(10, 80, [new GradientBevelFilter(4 * z, 45, [0xffffff, 0x00aa00, 0], [1, 0, 1], [0, 128, 255], 4 * z, 4 * z, 1, 1, "inner")]);
			show(80, 80, [new GradientBevelFilter(3 * z, 45, [0xffffff, 0xff0000, 0x0000ff], [1, 0, 1], [0, 128, 255], 4 * z, 4 * z, 1, 1, "full")]);
			show(150, 80, [new GradientGlowFilter(3 * z, 45, [0xffffff, 0xff0000, 0xffff00], [0, 1, 1], [0, 100, 255], 4 * z, 4 * z, 1, 1, "outer")]);
			show(220, 80, [new GlowFilter(0xffff00, 1, 4 * z, 4 * z, 2), bevel]);

			show(10, 150, [new DisplacementMapFilter(waves(), new Point(0, 0), 1, 2, 12 * z, 12 * z, "clamp")]);
			show(80, 150, [new DisplacementMapFilter(waves(), new Point(10 * z, 5 * z), 1, 2, 12 * z, 12 * z, "ignore")]);
			show(150, 150, [new ConvolutionFilter(3, 3, [-2, -1, 0, -1, 1, 1, 0, 1, 2], 1)]);
			show(220, 150, [new ConvolutionFilter(5, 1, [1, 1, 1, 1, 1], 5, 0, false)]);
			trace(numChildren, "filtered");
		}

		/** A map of slow waves, each of its pixels as large as one of the stage's shows. */
		private function waves():BitmapData
		{
			var map:BitmapData = new BitmapData(60 * zoom, 50 * zoom, false, 0);
			for (var y:int = 0; y < map.height; y++)
			{
				for (var x:int = 0; x < map.width; x++)
				{
					var red:int = 128 + 100 * Math.sin(int(x / zoom) / 6);
					var green:int = 128 + 100 * Math.sin(int(y / zoom) / 5);
					map.setPixel(x, y, (red << 16) | (green << 8));
				}
			}

			return map;
		}

		/**
		 * An L and a frame at (x, y), upright: a curve's points and a turned
		 * edge's round to other places at another size.
		 */
		private function show(x:Number, y:Number, filters:Array):void
		{
			var shape:Shape = new Shape();
			var g:Graphics = shape.graphics;
			g.beginFill(0x00aa00);
			g.moveTo(0, 0);
			g.lineTo(9 * zoom, 0);
			g.lineTo(9 * zoom, 28 * zoom);
			g.lineTo(24 * zoom, 28 * zoom);
			g.lineTo(24 * zoom, 37 * zoom);
			g.lineTo(0, 37 * zoom);
			g.lineTo(0, 0);
			g.endFill();
			g.beginFill(0x00aa00);
			g.drawRect(29 * zoom, 2 * zoom, 22 * zoom, 24 * zoom);
			g.drawRect(35 * zoom, 9 * zoom, 9 * zoom, 10 * zoom);
			g.endFill();
			shape.x = x * zoom;
			shape.y = y * zoom;
			shape.filters = filters;
			addChild(shape);
		}
	}
}
