// A goto that takes two children off on its way, the listener of each of which
// sends another clip to a frame, whose cycle runs the frame scripts due, traced
// as Flash's: a clip whose frame had a script due as it left, entered and not
// yet run or given to it since, runs that of the frame it is passing, then none
// till it lands; one that had none due, or whose frame ran its own, runs none
// on the way. Sent past its last frame it runs that one's only where its script
// is due still. Sent back, it runs the script of the frame it lands on once,
// which Flash does in the first of those cycles, and the player after them,
// so that the trace does not tell.
package
{
	import flash.display.MovieClip;

	// Eight frames: it places two parts on the first and one on the second,
	// and takes one off on the fifth, one on the sixth.
	public dynamic class Kid extends MovieClip
	{
		public function script(frame:int, what:String):void
		{
			const clip:Kid = this;
			addFrameScript(frame - 1, function():void
				{
					Main.main.say(what + " " + frame + " on " + clip.currentFrame);
				});
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	public dynamic class Part extends MovieClip
	{
		public function Part()
		{
			super();
			addEventListener(Event.REMOVED, gone);
		}

		private function gone(event:Event):void
		{
			Main.main.gone();
		}
	}
}

package
{
	import flash.display.MovieClip;

	// A clip whose script on each of its two frames does what Main asks.
	public dynamic class Actor extends MovieClip
	{
		public function Actor()
		{
			super();
			addFrameScript(0, acts, 1, acts);
		}

		private function acts():void
		{
			Main.main.acts("a script");
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	public dynamic class Main extends MovieClip
	{
		public static var main:Main;
		private const _tests:Array = [];
		private var _said:Array = [];
		private var _sending:Boolean = false;
		private var _kid:Kid;
		private var _tick:int = 0;

		public function Main()
		{
			super();
			main = this;
			stop();
			addChild(new Actor());
			for each (var from:String in ["a listener", "a script"])
			{
				for each (var where:String in ["before", "after"])
				{
					for each (var turn:String in ["run", "due"])
					{
						for each (var given:String in ["none given", "one given"])
						{
							const kid:Array = [from, where, turn, given];
							_tests.push(kid.concat("4", 6), kid.concat("4", 99), kid.concat("6", 6));
							_tests.push(kid.concat("8", 99), kid.concat("all", 6), kid.concat("all", 99));
							_tests.push(kid.concat("1", 1), kid.concat("all", 1));
						}
					}
				}
			}

			addEventListener(Event.ENTER_FRAME, entered);
		}

		public function say(what:String):void
		{
			_said.push(what);
		}

		// A part of the kid's is taken off.
		public function gone():void
		{
			if (!_sending)
			{
				return;
			}

			const back:Boolean = _tests[0][5] == 1;
			say(back ? "taken off" : "[");
			this["other"].gotoAndStop(this["other"].currentFrame == 1 ? 2 : 1);
			if (!back)
			{
				say("]");
			}
		}

		// Send the kid on, if it is time and `from` is who is to.
		public function acts(from:String):void
		{
			const test:Array = _tests[0];
			if (test == null || test[0] != from || _tick != (test[2] == "run" ? 2 : 3) || _sending)
			{
				return;
			}

			say("sent from " + _kid.currentFrame);
			if (test[3] == "one given")
			{
				_kid.script(_kid.currentFrame, "given");
			}

			_sending = true;
			_kid.gotoAndStop(test[5]);
			_sending = false;
			say("at " + _kid.currentFrame);
			_tick = 4;
		}

		private function entered(event:Event):void
		{
			const test:Array = _tests[0];
			if (test == null)
			{
				return;
			}

			_tick++;
			if (_tick == 1)
			{
				begin(test[1], test[4]);
			}
			else if (_tick == 6)
			{
				removeChild(_kid);
				trace(test.join(", ") + ": " + _said.join(" "));
				_tests.shift();
				_tick = 0;
			}

			acts("a listener");
		}

		// A kid on its second frame, which it leaves in the next frame but one.
		private function begin(where:String, scripts:String):void
		{
			_said = [];
			_kid = new Kid();
			for (var frame:int = 1; frame <= 8; frame++)
			{
				if (scripts == "all" || int(scripts) == frame)
				{
					_kid.script(frame, "script");
				}
			}

			if (where == "before")
			{
				addChildAt(_kid, 0);
			}
			else
			{
				addChild(_kid);
			}

			_kid.gotoAndPlay(2);
		}
	}
}
