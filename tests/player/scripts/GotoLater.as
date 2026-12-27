package
{
	import flash.display.MovieClip;

	// A clip that says when it is made and when its script runs, and does
	// as it is made what Main left for it.
	public dynamic class Kid extends MovieClip
	{
		public static var acts:Object = {};

		public function Kid()
		{
			super();
			trace("  made " + name + " " + Main.kids(parent));
			addFrameScript(0, script);
			const act:Function = acts[name];
			delete acts[name];
			if (act != null)
			{
				act();
				trace("  " + name + " asked, " + Main.kids(parent));
			}
		}

		private function script():void
		{
			trace("  script of " + name);
		}
	}
}
package
{
	import flash.display.DisplayObject;
	import flash.display.DisplayObjectContainer;
	import flash.display.MovieClip;
	import flash.events.Event;

	// Before version 10 a goto makes nothing itself. What it places waits
	// as a played frame's does for the construct phase, made there in the
	// list's order, or for the next frame script to return, made then in the
	// order of the gotos. low, a and b, in that order, each have children on
	// their second frames, and a one more on its third.
	public dynamic class Main extends MovieClip
	{
		private var _step:int = 0;
		private var _due:String = "";

		public function Main()
		{
			super();
			this.a.stop();
			this.b.stop();
			this.low.stop();
			trace("from the root's constructor");
			send(this.a);
			this.b.addFrameScript(2, function():void
				{
					asked("frame script");
				});
			addEventListener(Event.ENTER_FRAME, step);
			addEventListener("frameConstructed", heard);
			addEventListener("exitFrame", heard);
			addEventListener("own", heard);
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

		private function send(clip:MovieClip, frame:int = 2):void
		{
			clip.gotoAndStop(frame);
			trace("  sent " + clip.name + " to " + clip.currentFrame + " " + kids(clip));
		}

		private function heard(event:Event):void
		{
			if (event.type != "own")
			{
				trace("  " + event.type + " " + kids(this.a) + " " + kids(this.b) + " " + kids(this.low));
			}

			asked(event.type);
		}

		private function asked(by:String):void
		{
			if (_due == by)
			{
				_due = "";
				send(this.b);
				send(this.a);
			}
		}

		private function step(event:Event):void
		{
			const from:Array = ["enterFrame", "frameConstructed", "exitFrame", "own", "frame script", "kid", "lower", "there and back"];
			if (_step == 0 || _step > from.length * 3)
			{
				_step++;
				return;
			}

			const turn:int = _step++ % 3;
			if (turn == 0)
			{
				this.a.gotoAndStop(1);
				this.b.gotoAndStop(1);
				this.low.gotoAndStop(1);
			}

			if (turn != 1)
			{
				return;
			}

			_due = from[(_step - 2) / 3];
			trace("from " + _due);
			switch (_due)
			{
				case "enterFrame":
					asked(_due);
					break;
				case "own":
					dispatchEvent(new Event("own"));
					break;
				case "frame script":
					this.b.gotoAndStop(3);
					break;
				case "kid":
					const a:MovieClip = this.a;
					Kid.acts = {one: function():void
							{
								send(a, 3);
							}};
					send(a);
					break;
				case "lower":
					const low:MovieClip = this.low;
					Kid.acts = {one: function():void
							{
								send(low);
							}};
					send(this.a);
					break;
				case "there and back":
					send(this.a);
					send(this.a, 1);
					send(this.a);
					break;
			}
		}
	}
}
