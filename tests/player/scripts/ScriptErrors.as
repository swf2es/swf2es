package
{
	import flash.display.MovieClip;

	// Clips of four frames whose second frame's script does what their name
	// says; every clip's fourth has a script too.
	public dynamic class Thrower extends MovieClip
	{
		public static const all:Object = {};
		public static var over:Boolean = false;

		public function Thrower()
		{
			super();
			all[name] = this;
			addFrameScript(1, second, 3, fourth);
		}

		private function second():void
		{
			if (over)
			{
				return;
			}

			trace("  " + name + "'s script 2");
			this[name]();
		}

		private function fourth():void
		{
			if (over)
			{
				return;
			}

			trace("  " + name + "'s script 4");
			if (name == "lands")
			{
				throw new Error("lands");
			}
		}

		public function throws():void
		{
			throw new Error("throws");
		}

		public function plays():void
		{
			play();
			trace("  playing " + isPlaying);
			throw new Error("plays");
		}

		public function goes():void
		{
			gotoAndPlay(4);
			throw new Error("goes");
		}

		public function lands():void
		{
			gotoAndPlay(4);
		}

		// Another clip's method throws: it is this one that stops.
		public function calls():void
		{
			all.idle.throws();
		}

		public function heard():void
		{
			throw new Error("heard");
		}

		public function idle():void
		{
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// What Flash makes of a frame script that throws, traced as Flash's: its
	// clip stops there, as stop() stops it, before the error is told of, so a
	// listener may play it on, as a goto the script asked for does. An error
	// of a listener's stops nothing. And the `this` of a plain function
	// registered as a frame script, as a listener's, is builtin's global
	// object, one for all of them and no script's; a method's its own.
	public dynamic class Main extends MovieClip
	{
		private static const NAMES:Array = ["throws", "plays", "goes", "lands", "calls", "heard", "idle"];

		private var frame:int = 0;

		public function Main()
		{
			super();
			loaderInfo.uncaughtErrorEvents.addEventListener("uncaughtError", uncaught);
			addEventListener(Event.ENTER_FRAME, enter);

			addFrameScript(0, function(... rest):void
			{
				trace("  a function's this " + this + ", given " + rest.length + "; parseFloat " + ("parseFloat" in this)
						+ ", Main " + ("Main" in this) + ", heard " + this.heard);
			}, 1, second);
			addEventListener("heard", function(e:Event):void
			{
				this.heard = (this.heard || 0) + 1;
				trace("  a listener's this " + this + "; Main " + ("Main" in this) + ", heard " + this.heard);
			});
			dispatchEvent(new Event("heard"));
			dispatchEvent(new Event("heard"));
		}

		private function second():void
		{
			trace("  a method's this " + this);
		}

		private function enter(e:Event):void
		{
			if (++frame == 9)
			{
				removeEventListener(Event.ENTER_FRAME, enter);
				Thrower.over = true;
				stop();
				return;
			}

			const states:Array = [];
			for (var i:int = 0; i < NAMES.length; i++)
			{
				const clip:MovieClip = Thrower.all[NAMES[i]];
				states.push(clip.name + ":" + clip.currentFrame + (clip.isPlaying ? " playing" : ""));
			}

			trace("frame " + frame + ": " + states.join(", "));
			if (frame == 4)
			{
				Thrower.all["throws"].play();
				throw new Error("a listener");
			}
		}

		private function uncaught(e:*):void
		{
			e.preventDefault();
			const name:String = e.error.message;
			const clip:MovieClip = Thrower.all[name];
			trace("  uncaught in " + name + (clip ? ", stopped " + !clip.isPlaying : ""));
			if (name == "heard")
			{
				clip.play();
			}
		}
	}
}
