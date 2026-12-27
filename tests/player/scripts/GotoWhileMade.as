package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// A clip that says when it is made, and does then, or as it hears that
	// it was added, what Main left for it.
	public dynamic class Kid extends MovieClip
	{
		public static var acts:Object = {};

		public function Kid()
		{
			super();
			trace("  made " + name + " " + Main.kids(parent));
			addFrameScript(0, script);
			addEventListener(Event.ADDED, heard);
			addEventListener(Event.ADDED_TO_STAGE, heard);
			act("made");
		}

		private function script():void
		{
			trace("  script of " + name);
		}

		private function heard(event:Event):void
		{
			if (event.target == this)
			{
				act(event.type);
			}
		}

		private function act(when:String):void
		{
			const asked:Function = acts[name + " " + when];
			delete acts[name + " " + when];
			if (asked != null)
			{
				trace("  asked as " + name + " is " + when);
				asked();
				trace("  answered");
			}
		}
	}
}
package
{
	import flash.display.DisplayObject;
	import flash.display.DisplayObjectContainer;
	import flash.display.MovieClip;
	import flash.events.Event;

	// A goto asked for as another's children are being made, by the first of
	// them, makes the others first: Flash makes all there is in the list's
	// order, whichever goto placed it.
	public dynamic class Main extends MovieClip
	{
		private var _step:int = 0;

		public function Main()
		{
			super();
			this.a.stop();
			this.b.stop();
			this.low.stop();
			addEventListener(Event.ENTER_FRAME, step);
			addEventListener(Event.FRAME_CONSTRUCTED, constructed);
		}

		public static function kids(parent:DisplayObjectContainer):String
		{
			const names:Array = [];
			for (var i:int = 0; parent != null && i < parent.numChildren; i++)
			{
				const child:DisplayObject = parent.getChildAt(i);
				names.push(child == null ? "null" : child.name);
			}

			return "[" + names + "]";
		}

		private function constructed(event:Event):void
		{
			trace("  frameConstructed " + kids(this.a));
		}

		private function step(event:Event):void
		{
			const a:MovieClip = this.a;
			const asks:Array = [
					["one made", this.b, 2],
					["one added", this.b, 2],
					["one addedToStage", this.low, 2],
					["one made", a, 2],
					["two added", a, 3]
				];
			if (_step >= asks.length * 2)
			{
				removeEventListener(Event.ENTER_FRAME, step);
				removeEventListener(Event.FRAME_CONSTRUCTED, constructed);
				return;
			}

			if (_step++ % 2 == 1)
			{
				a.gotoAndStop(1);
				this.b.gotoAndStop(1);
				this.low.gotoAndStop(1);
				return;
			}

			const ask:Array = asks[(_step - 1) / 2];
			trace(ask[0] + ": " + ask[1].name + " to " + ask[2]);
			Kid.acts = {};
			Kid.acts[ask[0]] = function():void
				{
					ask[1].gotoAndStop(ask[2]);
				};
			a.gotoAndStop(2);
			trace("  returned " + kids(a));
		}
	}
}
