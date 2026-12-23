// Timeline children named as their parent's methods and accessors are, as a
// button named play, traced as Flash's: that the property cannot be set is
// an uncaught error as they are placed, and none is heard as they are taken
// off, a setter's own among them; the rest of each frame goes on.
package
{
	import flash.display.MovieClip;
	import flash.events.Event;
	import flash.events.UncaughtErrorEvent;

	public dynamic class Main extends MovieClip
	{
		private var _frame:int = 0;
		private var _picky:Object = null;

		public function Main()
		{
			super();
			addFrameScript(0, ran, 1, ran, 2, ran, 3, ran, 4, ran);
			loaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR, function(e:UncaughtErrorEvent):void
				{
					e.preventDefault();
					trace("  uncaught " + e.error.name + " " + e.error.errorID);
				});
			addEventListener(Event.ENTER_FRAME, entered);
		}

		public function set picky(v:Object):void
		{
			trace("  picky set " + (v ? v.name : v));
			_picky = v;
			if (v == null)
			{
				throw new Error("picky");
			}
		}

		public function get picky():Object
		{
			return _picky;
		}

		private function ran():void
		{
			trace("  script of " + currentFrame);
		}

		private function entered(e:Event):void
		{
			if (++_frame > 11)
			{
				return;
			}

			var names:Array = [];
			for (var i:int = 0; i < numChildren; i++)
			{
				names.push(getChildAt(i) ? getChildAt(i).name : null);
			}

			trace("frame " + _frame + ": " + currentFrame + " " + names.join(" ") + ", the ticker at " + this["ticker"].currentFrame + ", " + (this["play"] is Function));
		}
	}
}
