package
{
	import flash.display.GradientType;
	import flash.display.InterpolationMethod;
	import flash.display.Shape;
	import flash.display.SpreadMethod;
	import flash.display.Sprite;
	import flash.geom.Matrix;

	// Gradient ramps read back entry by entry (cases.ts, gradient-ramps): linear
	// gradients 256 pixels wide at low quality, so that each pixel is one entry
	// of the ramp, two rows each. Opaque stops at random, in RGB and in linear
	// RGB, then stops of no width, going back, and ending behind where the ramp
	// has got to, in both.
	public class GradientRamps extends Sprite
	{
		private static const ROWS:int = 60;

		// Park and Miller's generator, whose products stay whole in a Number.
		private var _seed:Number = 12345;
		private var _row:int = 0;
		private const _shape:Shape = new Shape();

		public function GradientRamps()
		{
			for (var linear:int = 0; linear < 2; linear++)
			{
				for (var i:int = 0; i < ROWS; i++)
				{
					const count:int = 2 + next(3);
					const ratios:Array = [];
					for (var k:int = 0; k < count; k++)
					{
						ratios.push(next(256));
					}
					ratios.sort(Array.NUMERIC);
					const colors:Array = [];
					for (k = 0; k < count; k++)
					{
						colors.push(next(0x1000000));
					}
					row(colors, ratios, linear == 1);
				}
			}

			const red:uint = 0xFF0000;
			const green:uint = 0x00FF00;
			const blue:uint = 0x0000FF;
			const grey:uint = 0x808080;
			const edges:Array = [
					[[red, green, blue], [100, 100, 200]],
					[[red, green, blue], [100, 50, 200]],
					[[red, green, blue, grey], [100, 100, 100, 200]],
					[[red, green], [0, 0]],
					[[red, green], [255, 255]],
					[[red, green], [254, 254]],
					[[red, green, blue, grey], [100, 99, 98, 200]],
					[[red, green, blue, grey], [50, 100, 100, 100]],
					[[red, green, blue, grey], [50, 100, 100, 150]],
					[[0x204060, 0x406080, 0xC0A080], [10, 10, 11]],
					[[red, green, blue, grey], [100, 90, 95, 200]],
					[[red, green, blue, grey], [100, 101, 101, 102]]];
			for (linear = 0; linear < 2; linear++)
			{
				for (i = 0; i < edges.length; i++)
				{
					row(edges[i][0], edges[i][1], linear == 1);
				}
			}
			addChild(_shape);
			trace("drawn");
		}

		private function next(n:uint):uint
		{
			_seed = (_seed * 16807) % 2147483647;
			return uint(_seed % n);
		}

		private function row(colors:Array, ratios:Array, linear:Boolean):void
		{
			const alphas:Array = [];
			for (var i:int = 0; i < colors.length; i++)
			{
				alphas.push(1);
			}
			const box:Matrix = new Matrix();
			box.createGradientBox(256, 2, 0, 0, _row * 2);
			_shape.graphics.beginGradientFill(GradientType.LINEAR, colors, alphas, ratios, box, SpreadMethod.PAD, linear ? InterpolationMethod.LINEAR_RGB : InterpolationMethod.RGB);
			_shape.graphics.drawRect(0, _row * 2, 256, 2);
			_shape.graphics.endFill();
			_row++;
		}
	}
}
