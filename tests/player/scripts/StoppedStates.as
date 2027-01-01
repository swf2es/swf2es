package
{
	import flash.display.MovieClip;

	// A clip of four frames with a script on all but its second.
	public dynamic class Kid extends MovieClip
	{
		public var label:String;

		public function Kid(label:String = null)
		{
			super();
			this.label = label || Main.naming;
			Main.kids.push(this);
			gotoAndStop(2);
			addFrameScript(0, script, 2, script, 3, script);
		}

		private function script():void
		{
			trace("    script of " + label + " on " + currentFrame);
		}
	}
}
package
{
	import flash.display.Sprite;

	// Holds a button of its timeline's, in whose over state is a clip.
	public dynamic class Holder extends Sprite
	{
	}
}
package
{
	import flash.display.Sprite;

	// Holds a button of its timeline's, in whose over state is a Holder.
	public dynamic class Outer extends Sprite
	{
	}
}
package
{
	import flash.display.MovieClip;

	// A clip on the list after all the buttons there.
	public dynamic class Last extends MovieClip
	{
		public function give():void
		{
			addFrameScript(0, script);
		}

		private function script():void
		{
			trace("    script of the last on the list");
		}
	}
}
package
{
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.events.Event;

	// Clips long off the display list in what holds a button that it is a state
	// of, in a state of a button in a state, and in one of two buttons', made by
	// a script or by a timeline: a goto runs the script of the frame it lands
	// each on, once, after those due on the list.
	public dynamic class Main extends MovieClip
	{
		public static const kids:Array = [];
		public static var naming:String;
		private static const LISTED:String = "one in a state of two, one listed";
		private var _tick:int = 0;
		private const _held:Array = [];
		private const _last:Last = new Last();

		public function Main()
		{
			super();
			stop();
			for each (var state:String in ["overState", "downState", "hitTestState"])
			{
				const pool:Sprite = holding("one in its button's " + state);
				button(state, pool, pool);
				_held.push(pool);
			}

			const inner:Sprite = holding("one in a state of a state");
			const outer:Sprite = new Sprite();
			button("overState", inner, outer);
			const top:Sprite = new Sprite();
			button("overState", outer, top);
			_held.push(top);

			// Its two buttons, one on the list, the other off it, and both off it.
			const shared:Sprite = holding(LISTED);
			const off:Sprite = new Sprite();
			button("overState", shared, off);
			button("overState", shared, this);
			const both:Sprite = holding("one in a state of two");
			button("overState", both, off);
			button("downState", both, top);
			_held.push(off);
			naming = "one in a state of a symbol's";
			_held.push(new Holder());
			naming = "one in a state of a state of a symbol's";
			_held.push(new Outer());
			addChild(_last);
			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function holding(label:String):Sprite
		{
			const pool:Sprite = new Sprite();
			pool.addChild(new Kid(label));
			return pool;
		}

		// A button in `into` that has `held` for its `state`.
		private function button(state:String, held:Sprite, into:Sprite):void
		{
			const made:SimpleButton = new SimpleButton();
			into.addChild(made);
			made[state] = held;
		}

		private function enter(event:Event):void
		{
			_tick++;
			if (_tick == 3)
			{
				send(3);
			}
			else if (_tick == 140)
			{
				send(4);
			}
			else if (_tick == 141)
			{
				send(1);
			}
		}

		private function send(frame:int):void
		{
			trace("tick " + _tick);
			for each (var kid:Kid in kids)
			{
				trace("  " + kid.label + " from " + kid.currentFrame);
				if (_tick > 3 && kid.label != LISTED)
				{
					_last.give();
				}

				kid.gotoAndStop(frame);
				trace("  to " + kid.currentFrame);
			}
		}
	}
}
