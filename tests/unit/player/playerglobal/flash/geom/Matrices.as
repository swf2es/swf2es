package
{
	import flash.display.Sprite;
	import flash.geom.Matrix;

	// Matrix's invert and concat to the last bit, and of matrices without an inverse.
	public class Matrices extends Sprite
	{
		public function Matrices()
		{
			const all:Array = [
				[3, 0, 0, 0.7, 10.35, 20.5], [1.1, 0.35, -0.2, 0.9, -3.3, 8.45], [0.1, 0.2, 0.3, 0.4, 0.5, 0.6],
				[0, 0.8, -0.6, 0, 1, 2], [1e-200, 0, 0, 1e-200, 1, 2], [0, 0, 0, 1, 1, 2], [1, 2, 2, 4, 5, 6],
				[Infinity, 0, 0, 1, 1, 2], [NaN, 0, 0, 1, 1, 2]
			];

			for each (var numbers:Array in all)
			{
				const m:Matrix = new Matrix();
				m.setTo.apply(m, numbers);
				const back:Matrix = m.clone();
				back.invert();
				show("inverse", back);
				m.concat(new Matrix(0.7, 0, 0, 1.3, 0.1, 0.2));
				show("scaled", m);
				m.concat(new Matrix(0.7, 0.1, 0.2, 1.3, 0.1, 0.2));
				show("skewed", m);
			}
		}

		private function show(name:String, m:Matrix):void
		{
			trace(name, m.a, m.b, m.c, m.d, m.tx, m.ty);
		}
	}
}
