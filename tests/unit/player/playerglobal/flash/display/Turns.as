package
{
	import flash.display.*;
	import flash.geom.*;

	// What rotations and scales make of a matrix, and what a matrix set whole makes of them.
	public class Turns extends Sprite
	{
		public function Turns()
		{
			for each (var degrees:Number in [30.220352172851563, 1.2599334716796875, 89.94853210449219, 12.8212890625, 32767.99998474121, 32768, -1e10, Infinity])
			{
				const turned:Sprite = new Sprite();
				turned.rotation = degrees;
				trace(degrees, entries(turned));
			}

			const s:Sprite = new Sprite();
			s.rotation = 32768.3;
			s.scaleX = 2;
			trace("past an int", entries(s));
			s.rotation = s.rotation;
			trace("as read", entries(s));
			s.rotation = NaN;
			trace("NaN", entries(s));
			s.scaleY = 32768;
			s.rotation = 90;
			trace("largest", entries(s));

			for each (var m:Array in [[-1, 0, 0, 1], [-2, 0, 0, 1], [-2, 0, 0, 3], [1, 0, 0, -1], [-1, 0, 0, -1], [0, 1, 1, 0], [0.3, 0, 0, 0.3], [1, 0, -1, 0]])
			{
				const set:Sprite = new Sprite();
				set.transform.matrix = new Matrix(m[0], m[1], m[2], m[3], 1.049, -1.099);
				trace(m, entries(set), set.x, set.y);
				set.rotation = 360;
				trace("  360", entries(set));
				set.rotation = 32767.5;
				trace("  32767.5", entries(set));
			}
		}

		private function entries(s:Sprite):String
		{
			const m:Matrix = s.transform.matrix;
			return [m.a * 65536, m.b * 65536, m.c * 65536, m.d * 65536, "|", s.rotation, s.scaleX, s.scaleY].join(" ");
		}
	}
}
