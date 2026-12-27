package
{
	import flash.display.*;
	import flash.geom.*;

	// width and height set, which set both scales.
	public class Sizes extends Sprite
	{
		public function Sizes()
		{
			for each (var m:Array in [[1, 0, 0, 1], [-1, 0, 0, 1], [2, 0, 0, -3], [0, 1, 1, 0], [0.6, 0.8, -0.8, 0.6], [1, 0, 0.5, 1], [0, 0, 0, 1], [0, 0, 0, -1], [0, 0, 1, 0], [1, 1, 0, 0], [-1, 0, 0, 0], [0.3, 0, 0, 0.3]])
			{
				const s:Sprite = new Sprite();
				s.graphics.beginFill(0);
				s.graphics.drawRect(3, 4, 10, 10);
				s.transform.matrix = new Matrix(m[0], m[1], m[2], m[3]);
				trace(m, entries(s));
				s.width = 5;
				trace("  width", entries(s));
				s.height = 7;
				trace("  height", entries(s));
			}

			const flat:Sprite = new Sprite();
			flat.graphics.beginFill(0);
			flat.graphics.drawRect(0, 0, 10, 10);
			flat.scaleX = -2;
			flat.height = 20;
			trace("a negative scale", entries(flat));
			const empty:Sprite = new Sprite();
			empty.width = 5;
			trace("empty", entries(empty));
		}

		private function entries(s:Sprite):String
		{
			const m:Matrix = s.transform.matrix;
			return [m.a * 65536, m.b * 65536, m.c * 65536, m.d * 65536, "|", s.rotation.toFixed(3), s.scaleX.toFixed(6), s.scaleY.toFixed(6), s.width, s.height].join(" ");
		}
	}
}
