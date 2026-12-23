// Which points along a row or a column hit a rectangle's edges and a line's,
// at places within a pixel, by the shape: hitTestPoint and
// getObjectsUnderPoint at each quality, at points on whole pixels and
// between them, and a line past its ends by each of its caps, on rows where a
// round one is not within half a pixel of a point: Flash finds edges that slope
// that far off (docs/architecture/rendering.md, "Bounds and hit tests").
package
{
	import flash.display.CapsStyle;
	import flash.display.Graphics;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Point;

	public class HitEdges extends Sprite
	{
		private static const PLACES:Array = [0, 0.1, 0.2, 0.3, 0.45, 0.6, 0.7, 0.8, 0.95];

		private var _drawn:Sprite;

		public function HitEdges()
		{
			_drawn = new Sprite();
			addChild(_drawn);
			addEventListener(Event.ENTER_FRAME, tick);
		}

		private function tick(e:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, tick);
			for each (var quality:String in ["high", "medium", "low", "best"])
			{
				stage.quality = quality;
				for each (var place:Number in PLACES)
				{
					const g:Graphics = _drawn.graphics;
					const at:Number = 20 + place;
					g.clear();
					g.beginFill(0);
					g.drawRect(at, at, 10, 10);
					g.endFill();
					trace(quality, "box", at, "x", across(25, 1, 0), "y", down(25, 1, 0));
					trace(quality, "between", across(25, 0.25, 0.1), down(25, 0.25, 0.1));

					for each (var width:Number in [4, 10])
					{
						g.clear();
						g.lineStyle(width, 0);
						g.moveTo(at, 0);
						g.lineTo(at, 50);
						const x:String = across(25, 1, 0);
						g.clear();
						g.lineStyle(width, 0);
						g.moveTo(0, at);
						g.lineTo(50, at);
						trace(quality, "line", width, at, "x", x, "y", down(25, 1, 0));
					}
				}
			}

			stage.quality = "high";
			for each (var caps:String in [CapsStyle.ROUND, CapsStyle.NONE, CapsStyle.SQUARE])
			{
				_drawn.graphics.clear();
				_drawn.graphics.lineStyle(10, 0, 1, false, "normal", caps);
				_drawn.graphics.moveTo(18, 25);
				_drawn.graphics.lineTo(32, 25);
				trace("caps", caps, across(25, 1, 0), across(23, 1, 0), across(28, 1, 0));
			}
		}

		// The first and the last point that hit, of those `step` apart on the row y: by
		// hitTestPoint, then by getObjectsUnderPoint.
		private function across(y:Number, step:Number, from:Number):String
		{
			return run(step, from, function(at:Number):Point
				{
					return new Point(at, y);
				});
		}

		private function down(x:Number, step:Number, from:Number):String
		{
			return run(step, from, function(at:Number):Point
				{
					return new Point(x, at);
				});
		}

		private function run(step:Number, from:Number, point:Function):String
		{
			const hit:Array = [];
			const under:Array = [];
			for (var i:int = 0; i * step < 40; i++)
			{
				const at:Number = 10 + from + i * step;
				const p:Point = point(at);
				if (_drawn.hitTestPoint(p.x, p.y, true))
				{
					hit.push(at);
				}

				if (stage.getObjectsUnderPoint(p).length > 0)
				{
					under.push(at);
				}
			}

			return ends(hit) + "/" + ends(under);
		}

		private function ends(hits:Array):String
		{
			return hits.length ? hits[0].toFixed(2) + ".." + hits[hits.length - 1].toFixed(2) + " " + hits.length : "none";
		}
	}
}
