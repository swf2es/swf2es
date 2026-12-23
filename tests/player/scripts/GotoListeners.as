// A child a clip's timeline takes off that, told of it, sends itself to a
// frame, which runs frame scripts at once, traced as Flash's: the clip's own
// scripts wait till the frame it goes to has its children, whether a script
// sends it back or on over other frames, whose scripts never run, or, after
// those, it loops.
package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	public class Spark extends MovieClip
	{
		public function Spark()
		{
			super();
			addEventListener(Event.REMOVED_FROM_STAGE, gone);
		}

		private function gone(e:Event):void
		{
			trace("  spark of " + parent.name + " resets");
			gotoAndStop(1);
		}
	}
}

package
{
	import flash.display.MovieClip;

	public dynamic class Level extends MovieClip
	{
		public function Level()
		{
			super();
			addFrameScript(0, ran, 1, ran, 2, ran, 3, ran, 4, ran);
			stop();
		}

		private function ran():void
		{
			var door:MovieClip = this["door" + currentFrame];
			trace("  " + name + " script " + currentFrame + ", door " + (door != null));
			if (door)
			{
				door.x = 5;
			}
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	public dynamic class Main extends MovieClip
	{
		private var _frame:int = 0;

		public function Main()
		{
			super();
			addEventListener(Event.ENTER_FRAME, entered);
		}

		private function entered(e:Event):void
		{
			if (++_frame > 12)
			{
				// Twice round.
				if (_frame == 13)
				{
					this["loops"].play();
				}
				else if (_frame == 23)
				{
					this["loops"].stop();
				}

				return;
			}

			var sent:MovieClip = this["sent"];
			trace("frame " + _frame + ": sent at " + sent.currentFrame);
			switch (_frame)
			{
				case 2:
				case 9:
					sent.gotoAndStop(2);
					break;
				case 4:
					sent.gotoAndStop(5);
					break;
				case 6:
					sent.gotoAndStop(3);
					break;
				case 7:
				case 11:
					sent.gotoAndStop(1);
					break;
			}
			trace("  sent at " + sent.currentFrame);
		}
	}
}
