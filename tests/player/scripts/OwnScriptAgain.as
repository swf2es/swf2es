package
{
	import flash.display.MovieClip;

	// A clip of four frames whose second has a script, which does what it is
	// told, as does that of the third.
	public dynamic class Kid extends MovieClip
	{
		private var _act:Function;

		public function Kid(act:Function)
		{
			super();
			_act = act;
			addFrameScript(1, first, 2, third);
		}

		public function give(frame:int, what:String):void
		{
			const clip:Kid = this;
			addFrameScript(frame - 1, function():void
				{
					trace("  " + what + " of " + frame + " on " + clip.currentFrame);
				});
		}

		public function again():void
		{
			addFrameScript(1, first);
		}

		private function first():void
		{
			trace("  first on " + currentFrame);
			if (_act != null)
			{
				_act(this);
			}
		}

		private function third():void
		{
			trace("  third on " + currentFrame);
		}
	}
}
package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// Clips whose frame's script gives the clip another for that frame, or for
	// one it sends the clip to: each runs once in the frame's scripts.
	public dynamic class Main extends MovieClip
	{
		private const _tests:Array = [];
		private var _times:int;
		private var _kid:Kid;
		private var _tick:int = 0;

		public function Main()
		{
			super();
			stop();
			test("none", null);
			test("another", function(kid:Kid):void
				{
					kid.give(2, "another");
				});
			test("two others", function(kid:Kid):void
				{
					kid.give(2, "another");
					kid.give(2, "one more");
				});
			test("itself twice", function(kid:Kid):void
				{
					if (++_times < 3)
					{
						kid.again();
					}
				});
			test("another, its own taken", function(kid:Kid):void
				{
					kid.addFrameScript(1, null);
					kid.give(2, "another");
				});
			test("its own taken", function(kid:Kid):void
				{
					kid.addFrameScript(1, null);
				});
			test("another, and sent to 3", function(kid:Kid):void
				{
					kid.give(2, "another");
					kid.gotoAndStop(3);
				});
			test("another for 3, and sent there", function(kid:Kid):void
				{
					kid.give(3, "another");
					kid.gotoAndStop(3);
				});
			test("sent to 3, and another for it", function(kid:Kid):void
				{
					kid.gotoAndStop(3);
					kid.give(3, "another");
				});
			test("another, and stopped", function(kid:Kid):void
				{
					kid.give(2, "another");
					kid.stop();
				});
			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function test(what:String, act:Function):void
		{
			_tests.push([what, act]);
		}

		private function enter(event:Event):void
		{
			if (_tests.length == 0)
			{
				return;
			}

			switch (_tick++ % 4)
			{
				case 0:
					trace(_tests[0][0]);
					_times = 0;
					_kid = new Kid(_tests[0][1]);
					addChild(_kid);
					break;
				case 2:
					trace("  a frame later on " + _kid.currentFrame);
					break;
				case 3:
					_kid.stop();
					removeChild(_kid);
					_tests.shift();
					break;
			}
		}
	}
}
