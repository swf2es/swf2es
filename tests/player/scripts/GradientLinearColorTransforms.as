package
{
	import flash.display.*;
	import flash.geom.*;

	// Gradients spanned in linear light under colour transforms, against adl:
	// Flash transforms the stops and spans the ramp between them in linear
	// light, which is no straight line in the colour transformed, so any
	// change of colour is taken into the stops, clamped or not; a change of
	// alpha alone, spanned straight, is not.
	public class GradientLinearColorTransforms extends Sprite
	{
		public function GradientLinearColorTransforms()
		{
			const transforms:Array = [
					null,
					new ColorTransform(0.5, 0.5, 0.5, 1, 0, 0, 0, 0),
					new ColorTransform(0.25, 1, 0.75, 1, 30, 0, 20, 0),
					new ColorTransform(1, 1, 1, 1, -60, 40, 60, 0),
					new ColorTransform(1, 1, 1, 0.5, 0, 0, 0, 0),
					new ColorTransform(1, 1, 1, 1, -128, 0, 0, 0)];
			for (var i:int = 0; i < transforms.length; i++)
			{
				shown(fill(), 5 + i * 55, 5, transforms[i]);
			}
			trace("drawn");
		}

		private function fill():Shape
		{
			const s:Shape = new Shape();
			const box:Matrix = new Matrix();
			box.createGradientBox(50, 50);
			s.graphics.beginGradientFill(GradientType.LINEAR, [0xff0000, 0x00ff00, 0x0000ff], [1, 1, 1], [0, 128, 255], box, SpreadMethod.PAD, InterpolationMethod.LINEAR_RGB);
			s.graphics.drawRect(0, 0, 50, 50);
			s.graphics.endFill();
			return s;
		}

		private function shown(s:Shape, x:Number, y:Number, t:ColorTransform):void
		{
			s.x = x;
			s.y = y;
			if (t)
			{
				s.transform.colorTransform = t;
			}
			addChild(s);
		}
	}
}
