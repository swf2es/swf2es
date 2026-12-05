package
{
	import flash.display.*;
	import flash.events.Event;
	import flash.geom.*;

	// One gradient fill drawn by many instances under colour transforms that
	// clamp its stops, against adl: ten copies by Graphics.copyFrom, which
	// share the fill, each tinted by its own red offset, so each takes a ramp
	// of its own, none of which may be let go of while drawn; then a still
	// copy beside one whose offset changes every frame.
	public class GradientColorTransformCopies extends Sprite
	{
		private var _tweened:Shape;
		private var _frame:int = 0;

		public function GradientColorTransformCopies()
		{
			const a:Shape = source();
			for (var i:int = 0; i < 10; i++)
			{
				copy(a, 5 + i * 55, 5, new ColorTransform(1, 1, 1, 1, 10 + i * 24, 0, 0, 0));
			}

			const b:Shape = source();
			copy(b, 5, 60, new ColorTransform(1, 1, 1, 1, 200, 0, 0, 0));
			_tweened = copy(b, 60, 60, null);

			addEventListener(Event.ENTER_FRAME, step);
			trace("drawn");
		}

		private function source():Shape
		{
			const s:Shape = new Shape();
			const box:Matrix = new Matrix();
			box.createGradientBox(50, 50);
			s.graphics.beginGradientFill(GradientType.LINEAR, [0xff0000, 0x0000ff], [1, 1], [0, 255], box);
			s.graphics.drawRect(0, 0, 50, 50);
			s.graphics.endFill();
			return s;
		}

		private function copy(of:Shape, x:Number, y:Number, t:ColorTransform):Shape
		{
			const s:Shape = new Shape();
			s.graphics.copyFrom(of.graphics);
			s.x = x;
			s.y = y;
			if (t)
			{
				s.transform.colorTransform = t;
			}
			addChild(s);
			return s;
		}

		private function step(e:Event):void
		{
			_frame++;
			_tweened.transform.colorTransform = new ColorTransform(1, 1, 1, 1, 1 + _frame * 10, 0, 0, 0);
		}
	}
}
