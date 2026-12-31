package
{
	import flash.display.MovieClip;

	// A clip of four frames with a script on all but its second.
	public dynamic class Kid extends MovieClip
	{
		public var label:String;

		public function Kid(label:String)
		{
			super();
			this.label = label;
			for each (var i:int in [0, 2, 3])
			{
				script(i);
			}
		}

		public function script(i:int):void
		{
			const clip:Kid = this;
			addFrameScript(i, function():void
				{
					if (Main.main.told)
					{
						trace("    script " + (i + 1) + " of " + clip.label + " on " + clip.currentFrame);
					}
				});
		}
	}
}
package
{
	import flash.display.MovieClip;

	// Before the kids on the list, a clip whose script on each of its two frames does what Main asks.
	public dynamic class Actor extends MovieClip
	{
		public function Actor()
		{
			super();
			addFrameScript(0, acts, 1, acts);
		}

		private function acts():void
		{
			Main.main.acts();
		}
	}
}
package
{
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.events.Event;

	// Clips off the display list for longer than the player has such play on,
	// held by a script that sends them elsewhere: Flash runs the script of
	// the frame each lands on in the goto's own cycle, as on the list, after
	// what was due there before; and one a frame script gives such a clip in
	// the next cycle, before that of the clip whose goto it is; one a listener
	// gives it in the next cycle or the frame's scripts, after those on the list.
	public dynamic class Main extends MovieClip
	{
		public static var main:Main;
		public var told:Boolean = false;
		private var _tick:int = 0;
		private var _removed:Kid = new Kid("one removed");
		private var _pool:Sprite = new Sprite();
		private var _pooled:Kid = new Kid("one in a pool");
		private var _state:Kid = new Kid("a state of a button in it");
		private var _playing:Kid = new Kid("one put there playing");

		public function Main()
		{
			super();
			main = this;
			stop();
			addChild(new Actor());
			addChild(_removed);
			_pool.addChild(_pooled);
			_pool.addChild(new SimpleButton(_state));
			addChild(_playing);
			for each (var kid:Kid in [_removed, _pooled, _state, _playing])
			{
				kid.gotoAndStop(2);
			}

			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function send(kid:Kid, frame:int):void
		{
			trace("  " + kid.label + " from " + kid.currentFrame);
			kid.gotoAndStop(frame);
			trace("  to " + kid.currentFrame);
		}

		private function give(... kids):void
		{
			for each (var kid:Kid in kids)
			{
				kid.script(kid.currentFrame - 1);
			}
		}

		private function enter(event:Event):void
		{
			switch (++_tick)
			{
				case 5:
					removeChild(_removed);
					break;
				case 140:
					told = true;
					trace("from a listener");
					send(_removed, 3);
					send(_pooled, 3);
					send(_state, 3);
					break;
				case 141:
					trace("a frame later");
					break;
				case 142:
					trace("from a frame script");
					break;
				case 143:
					trace("a frame later");
					_playing.gotoAndPlay(1);
					break;
				case 144:
					trace("put in the pool on the frame it has played to");
					break;
				case 145:
					trace("a frame later");
					break;
				case 146:
					addChild(_playing);
					break;
				case 147:
					trace("given scripts by a frame script, which then sends one on the list");
					break;
				case 149:
					trace("one on the list given a script, before one off it is sent");
					break;
				case 151:
					trace("the same, one in a button's state");
					break;
				case 153:
					trace("given scripts by a listener, as one on the list is");
					give(_removed, _pooled, _state, _playing);
					break;
				case 154:
					trace("a frame later, past the last, with none due");
					send(_removed, 99);
					send(_pooled, 99);
					send(_state, 99);
					break;
				case 155:
					trace("given scripts by a listener, then past the last");
					send(_removed, 1);
					_removed.script(0);
					send(_removed, 99);
					break;
				case 156:
					addChild(_removed);
					break;
				case 157:
					trace("back on the list, the last, given scripts by a listener");
					give(_removed, _playing);
					break;
				case 158:
					trace("given scripts by a listener, which then sends one on the list");
					give(_playing, _state, _pooled);
					send(_removed, 1);
					break;
			}
		}

		public function acts():void
		{
			if (_tick == 142)
			{
				send(_removed, 4);
				send(_pooled, 4);
				send(_state, 4);
				send(_removed, 2);
				send(_pooled, 1);
				send(_state, 1);
			}

			if (_tick == 144)
			{
				_pool.addChild(_playing);
				send(_playing, 4);
				send(_playing, 1);
			}

			if (_tick == 147)
			{
				give(_removed, _pooled, _state);
				send(_playing, 3);
			}

			if (_tick == 149)
			{
				_playing.script(_playing.currentFrame - 1);
				send(_removed, 4);
			}

			if (_tick == 151)
			{
				_playing.script(_playing.currentFrame - 1);
				send(_state, 4);
			}
		}
	}
}
