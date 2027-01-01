package
{
	import flash.display.MovieClip;

	// A clip that plays through six frames, with a script on its last alone,
	// on every one, or on none.
	public dynamic class Kid extends MovieClip
	{
		public var label:String;

		public function Kid(label:String, scripts:String)
		{
			super();
			this.label = label;
			if (scripts == "each")
			{
				for (var i:int = 1; i < 5; i++)
				{
					script(i);
				}
			}

			if (scripts != "none")
			{
				script(5);
			}
		}

		public function script(i:int):void
		{
			const clip:Kid = this;
			addFrameScript(i, function():void
				{
					trace("    script " + (i + 1) + " of " + clip.label + " on " + clip.currentFrame);
				});
		}
	}
}
package
{
	import flash.display.MovieClip;

	// Beside the kids, a clip whose script on each of its two frames does what Main asks.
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

	// Whether a goto past a clip's last frame runs that frame's script, from
	// a frame without one: one just entered, its turn in the frame's scripts
	// still to come or gone by, and one it has been on a while.
	public dynamic class Main extends MovieClip
	{
		public static var main:Main;
		private var _tests:Array = [];
		private var _kids:Array = [];
		private var _tick:int = 0;

		public function Main()
		{
			super();
			main = this;
			stop();
			const actor:Actor = new Actor();
			addChild(actor);
			for each (var by:String in ["a listener", "a script"])
			{
				for each (var scripts:String in ["last", "each", "none"])
				{
					test(by, scripts, "playing", past);
					test(by, scripts, "stopped", past);
					test(by, scripts, "sent to 3 just before", function(kid:Kid):void
						{
							kid.gotoAndStop(3);
							past(kid);
						});
				}

				test(by, "none", "playing, its last's script new", function(kid:Kid):void
					{
						kid.script(5);
						past(kid);
					});
				test(by, "none", "stopped, its last's script new", function(kid:Kid):void
					{
						kid.script(5);
						past(kid);
					});
				test(by, "last", "playing, another goto to 6 instead", function(kid:Kid):void
					{
						kid.gotoAndStop(6);
					});
			}

			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function test(by:String, scripts:String, what:String, act:Function):void
		{
			_tests.push({by: by, scripts: scripts, what: what, act: act});
		}

		private function past(kid:Kid):void
		{
			kid.gotoAndStop(9);
		}

		private function enter(event:Event):void
		{
			if (_tests.length == 0)
			{
				removeEventListener(Event.ENTER_FRAME, enter);
				return;
			}

			const next:Object = _tests[0];
			switch (_tick++ % 6)
			{
				case 0:
					trace(next.what + ", scripts: " + next.scripts + ", sent by " + next.by);
					_kids = [new Kid("before", next.scripts), new Kid("after", next.scripts)];
					addChildAt(_kids[0], 0);
					addChild(_kids[1]);
					break;
				case 2:
					if (next.what.indexOf("stopped") == 0)
					{
						_kids[0].stop();
						_kids[1].stop();
					}
					break;
				case 4:
					acts("a listener");
					break;
				case 5:
					trace("  a frame later");
					_tests.shift();
					removeChild(_kids[0]);
					removeChild(_kids[1]);
					_kids = [];
					break;
			}
		}

		public function acts(by:String):void
		{
			if (_tests.length == 0 || (_tick - 1) % 6 != 4 || _kids.length == 0 || _tests[0].by != by)
			{
				return;
			}

			for each (var kid:Kid in _kids)
			{
				trace("  " + kid.label + " from " + kid.currentFrame);
				_tests[0].act(kid);
				trace("  " + kid.label + " to " + kid.currentFrame);
			}
		}
	}
}
