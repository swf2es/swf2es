package
{
	import flash.display.MovieClip;

	// A clip of eight frames with a script on its second, fourth, sixth and
	// last, which places a part on the first and takes it off on the fifth,
	// and one on the second.
	public dynamic class Kid extends MovieClip
	{
		public function Kid()
		{
			super();
			give(2, "script");
			give(4, "script");
			give(6, "script");
			give(8, "script");
		}

		public function give(frame:int, what:String):void
		{
			const clip:Kid = this;
			addFrameScript(frame - 1, function():void
				{
					Main.main.say(what + " " + frame + " on " + clip.currentFrame);
				});
		}

		public function take():void
		{
			addFrameScript(currentFrame - 1, null);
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

	// Clips on a frame they have just come to, whose script is still due, that
	// have it taken away, or are sent to a frame without one: a script stays
	// due till a round has been by, so that a goto past the last frame runs
	// that one's, and one that takes a part off, whose listener sends another
	// clip elsewhere, has that one's cycle run that of the frame it is passing.
	public dynamic class Main extends MovieClip
	{
		public static var main:Main;
		private const _tests:Array = [];
		private var _said:Array = [];
		private var _acting:Boolean = false;
		private var _sending:Boolean = false;
		private var _kid:Kid;
		private var _tick:int = 0;

		public function Main()
		{
			super();
			main = this;
			stop();
			addChild(new Actor());
			test("taken, past the last", function(kid:Kid):void
				{
					kid.take();
					kid.gotoAndStop(99);
				});
			test("taken, on to 6", function(kid:Kid):void
				{
					kid.take();
					kid.gotoAndStop(6);
				});
			test("taken, by way of 3 past the last", function(kid:Kid):void
				{
					kid.take();
					kid.gotoAndStop(3);
					kid.gotoAndStop(99);
				});
			test("by way of 3 past the last", function(kid:Kid):void
				{
					kid.gotoAndStop(3);
					kid.gotoAndStop(99);
				});
			test("by way of 3 on to 6", function(kid:Kid):void
				{
					kid.gotoAndStop(3);
					kid.gotoAndStop(6);
				});
			test("back to 1, then past the last", function(kid:Kid):void
				{
					kid.gotoAndStop(1);
					kid.gotoAndStop(99);
				});
			test("taken, back to 1, then past the last", function(kid:Kid):void
				{
					kid.take();
					kid.gotoAndStop(1);
					kid.gotoAndStop(99);
				});
			test("taken, a frame later past the last", function(kid:Kid):void
				{
					kid.take();
					kid.stop();
				}, function(kid:Kid):void
				{
					kid.gotoAndStop(99);
				});
			test("taken, played on past the last", function(kid:Kid):void
				{
					kid.take();
				}, function(kid:Kid):void
				{
					kid.gotoAndStop(99);
				});
			test("taken, a frame later on to 6", function(kid:Kid):void
				{
					kid.take();
					kid.stop();
				}, function(kid:Kid):void
				{
					kid.gotoAndStop(6);
				});
			test("taken, a frame later given one", function(kid:Kid):void
				{
					kid.take();
					kid.stop();
				}, function(kid:Kid):void
				{
					kid.give(2, "new");
				});
			test("taken and given one", function(kid:Kid):void
				{
					kid.take();
					kid.give(2, "new");
				});
			test("taken and given one, past the last", function(kid:Kid):void
				{
					kid.take();
					kid.give(2, "new");
					kid.gotoAndStop(99);
				});
			test("taken twice, past the last", function(kid:Kid):void
				{
					kid.take();
					kid.give(2, "new");
					kid.take();
					kid.gotoAndStop(99);
				});
			const given:Function = function(kid:Kid):void
				{
					kid.give(2, "new");
				};
			test("given one as a frame ends, a frame later past the last", given, function(kid:Kid):void
				{
					kid.gotoAndStop(99);
				}, true);
			test("given one as a frame ends, a frame later on to 6", given, function(kid:Kid):void
				{
					kid.gotoAndStop(6);
				}, true);
			addEventListener(Event.ENTER_FRAME, entered);
			addEventListener("exitFrame", ended);
		}

		// `act` on the kid's second frame, as it ends if `ending`, and `later` on the next.
		private function test(what:String, act:Function, later:Function = null, ending:Boolean = false):void
		{
			for each (var from:String in ["a listener", "a script"])
			{
				for each (var where:String in ["before", "after"])
				{
					for each (var sends:String in ["", ", another sent"])
					{
						_tests.push({what: what + ", by " + from + ", " + where + sends, from: from,
								where: where, sends: sends != "", act: act, later: later, ending: ending});
					}
				}
			}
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

			say("[");
			this["other"].gotoAndStop(this["other"].currentFrame == 1 ? 2 : 1);
			say("]");
		}

		public function acts(from:String):void
		{
			const next:Object = _tests[0];
			if (next == null || _acting || from != (next.ending && _tick == 3 ? "an end" : next.from))
			{
				return;
			}

			const act:Function = _tick == 3 ? next.act : _tick == 4 ? next.later : null;
			if (act != null)
			{
				say("(" + _kid.currentFrame);
				_acting = true;
				_sending = next.sends;
				act(_kid);
				_sending = false;
				_acting = false;
				say(_kid.currentFrame + ")");
			}
		}

		private function entered(event:Event):void
		{
			const next:Object = _tests[0];
			if (next == null)
			{
				return;
			}

			_tick++;
			say("|");
			if (_tick == 1)
			{
				_said = [];
				_kid = new Kid();
				if (next.where == "before")
				{
					addChildAt(_kid, 0);
				}
				else
				{
					addChild(_kid);
				}
			}
			else if (_tick == 6)
			{
				_kid.stop();
				removeChild(_kid);
				trace(next.what + ": " + _said.join(" "));
				_tests.shift();
				_tick = 0;
			}

			acts("a listener");
		}

		private function ended(event:Event):void
		{
			acts("an end");
		}
	}
}
