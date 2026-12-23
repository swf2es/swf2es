// hit-bench.ts's scenes: squares in a level, moved and tested on every frame.
package
{
	import flash.display.Sprite;
	import flash.events.Event;

	public class HitBench extends Sprite
	{
		private var level:Sprite = new Sprite();
		private var squares:Vector.<Sprite> = new Vector.<Sprite>();
		private var moved:int;
		private var scrolled:Boolean;
		private var tests:int;
		private var step:int = 0;

		public var hits:int = 0;

		public function HitBench()
		{
			addChild(level);
			addEventListener(Event.ENTER_FRAME, frame);
		}

		/** `count` squares in clips of their own, `moved` of them each frame, the level too if `scrolled`, then `tests` shape tests: of single squares, or of the whole level. */
		public function scene(count:int, moved:int, scrolled:Boolean, tests:int):void
		{
			for (var i:int = 0; i < count; i++)
			{
				var made:Sprite = new Sprite();
				made.graphics.beginFill(0xff0000);
				made.graphics.drawRect(0, 0, 20, 20);
				made.graphics.endFill();
				made.x = i % 40 * 15;
				made.y = int(i / 40) % 30 * 15;
				level.addChild(made);
				squares.push(made);
			}

			this.moved = moved;
			this.scrolled = scrolled;
			this.tests = tests;
		}

		private function frame(event:Event):void
		{
			step++;
			var by:Number = step & 1 ? 3 : -3;
			var i:int;
			for (i = 0; i < moved; i++)
			{
				var square:Sprite = squares[i];
				square.x += by;
				square.y -= by;
			}

			if (scrolled)
			{
				level.x += by;
			}

			for (i = 0; i < tests; i++)
			{
				var tested:Sprite = scrolled ? level : squares[i];
				if (tested.hitTestPoint(i * 7 % 600, i * 11 % 450, true))
				{
					hits++;
				}
			}
		}
	}
}
