package
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.TimerEvent;
	import flash.utils.Timer;
	public class HitFrames extends Sprite
	{
		private var square:Sprite = new Sprite();
		private var frames:int = 0;
		public function HitFrames()
		{
			square.graphics.beginFill(0);
			square.graphics.drawRect(0, 0, 20, 20);
			square.graphics.endFill();
			square.x = 40;
			addChild(square);
			addEventListener(Event.ENTER_FRAME, function(e:Event):void
				{
					if (++frames < 5)
					{
						square.x += 5;
						trace("frame " + square.x + ": " + hits());
					}
					else if (frames == 5)
					{
						var timer:Timer = new Timer(10, 3);
						timer.addEventListener(TimerEvent.TIMER, tick);
						timer.start();
					}
				});
		}
		private function tick(event:TimerEvent):void
		{
			square.x += 5;
			var moved:String = hits();
			if (event.target.currentCount > 1)
			{
				event.updateAfterEvent();
			}

			trace("timer " + square.x + ": " + moved);
		}
		private function hits():String
		{
			var from:int = -1;
			for (var i:int = 0; i < 200; i++)
			{
				var hit:Boolean = square.hitTestPoint(i, 10, true);
				if (hit && from < 0)
				{
					from = i;
				}

				if (!hit && from >= 0)
				{
					return from + "-" + (i - 1);
				}
			}

			return "none";
		}
	}
}
