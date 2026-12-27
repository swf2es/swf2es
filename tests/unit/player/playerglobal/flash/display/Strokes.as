package
{
	import flash.display.*;

	// The bounds of lines by their width, and what drawGraphicsData makes of
	// strokes by their fill.
	public class Strokes extends Sprite
	{
		public function Strokes()
		{
			for each (var width:Number in [NaN, -1, 0, 0.5, 0.75, 1, 1.5, 2.5, 3])
			{
				const shape:Shape = new Shape();
				shape.graphics.lineStyle(width);
				shape.graphics.drawRect(10, 10, 40, 40);
				const lines:Shape = new Shape();
				lines.graphics.lineStyle(width);
				lines.graphics.drawTriangles(new <Number>[10, 10, 50, 10, 10, 50]);
				trace("width", width, shape.getBounds(shape).x, shape.width, lines.width, shape.getRect(shape).width);
			}

			tell("null", null);
			tell("solid", new GraphicsSolidFill(0));
			tell("gradient", new GraphicsGradientFill("linear", [0, 1], [1, 1], [0, 255]));
			tell("end", new GraphicsEndFill());
			tell("own", new OwnFill());

			const none:Shape = new Shape();
			none.graphics.drawGraphicsData(null);
			trace("no data", none.width);
			none.graphics.beginGradientFill("linear", [noted("color 0", 0), noted("color 1", 1)],
					[noted("alpha 0", 1), noted("alpha 1", 1)], [noted("ratio 0", 0), noted("ratio 1", 255)]);
			none.graphics.beginGradientFill("linear", [noted("of two", 0), 1], [1], [0, 255]);
		}

		/** How wide a square of 40 is by a stroke of 6 with `fill`, first and after a line of 4. */
		private function tell(label:String, fill:IGraphicsFill):void
		{
			const widths:Array = [];
			for each (var before:Number in [NaN, 4])
			{
				const shape:Shape = new Shape();
				shape.graphics.lineStyle(before);
				shape.graphics.drawGraphicsData(new <IGraphicsData>[new GraphicsStroke(6, false, "normal", "none", "round", 3, fill)]);
				shape.graphics.drawRect(10, 10, 40, 40);
				widths.push(shape.width);
			}

			trace("stroke of", label, widths);
		}

		private function noted(label:String, value:Number):Object
		{
			return {valueOf: function():Number
				{
					trace(label);
					return value;
				}};
		}
	}
}

import flash.display.IGraphicsData;
import flash.display.IGraphicsFill;

class OwnFill implements IGraphicsFill, IGraphicsData
{
}
