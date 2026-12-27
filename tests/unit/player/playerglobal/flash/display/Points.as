package
{
	import flash.display.*;
	import flash.geom.*;

	// Points through display objects' matrices, there and back.
	public class Points extends Sprite
	{
		public function Points()
		{
			const points:Array = [new Point(10.01, 20.02), new Point(1.025, -1.075), new Point(NaN, 1e10)];
			through("moved", new Matrix(1, 0, 0, 1, 10.35, 20.5), points);
			through("scaled", new Matrix(3, 0, 0, 0.7, 5.05, 3), points);
			through("turned", new Matrix(0.6, 0.8, -0.8, 0.6, 5.05, 3), points);
			through("nested", new Matrix(0.6, 0.8, -0.8, 0.6, 5.05, 3), points, new Matrix(1.1, 0.1, 0, 0.9, 1.15, 2.2));
			through("flat", new Matrix(0, 0, 0, 1, 5.05, 3), points);
			through("tiny", new Matrix(1 / 65536, 0, 0, 1 / 65536, 1, 2), points);
		}

		private function through(name:String, m:Matrix, points:Array, above:Matrix = null):void
		{
			const parent:Sprite = new Sprite();
			parent.transform.matrix = above || new Matrix();
			const child:Sprite = new Sprite();
			child.transform.matrix = m;
			parent.addChild(child);
			addChild(parent);
			for each (var p:Point in points)
			{
				trace(name, child.globalToLocal(p), child.localToGlobal(p));
			}
			removeChild(parent);
		}
	}
}
