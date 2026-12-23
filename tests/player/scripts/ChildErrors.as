package
{
	import flash.display.DisplayObject;
	import flash.display.DisplayObjectContainer;
	import flash.display.MovieClip;
	import flash.utils.getQualifiedClassName;

	// What Flash makes of children whose constructor throws, or whose name
	// their parent refuses, traced as Flash's. The first is an uncaught error
	// of its own, whatever made the child: a parent's constructor, a script's
	// new, a frame, a goto or a button. The second ends the parent's
	// constructor if that made the child, and so what waited for it. A clip
	// whose constructor never made its first frame's children gets none later.
	public class Kids
	{
		public static function of(clip:DisplayObjectContainer):String
		{
			const names:Array = [];
			for (var i:int = 0; i < clip.numChildren; i++)
			{
				const child:DisplayObject = clip.getChildAt(i);
				names.push(child ? child.name + ":" + getQualifiedClassName(child) : "null");
			}

			return "[" + names.join(" ") + "]";
		}

		public static function property(clip:MovieClip, name:String):String
		{
			return name + " " + getQualifiedClassName(clip[name]);
		}

		// AIR numbers those a script makes otherwise than Flash Player.
		public static function nameOf(clip:DisplayObject):String
		{
			return clip.name.indexOf("instance") == 0 ? "a script's" : clip.name;
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// One whose constructor throws where its name starts with an x.
	public class Child extends MovieClip
	{
		public function Child()
		{
			super();
			trace("  new " + name);
			addFrameScript(0, ran);
			addEventListener(Event.ADDED, added);
			if (name.charAt(0) == "x")
			{
				throw new Error("in " + name);
			}
		}

		private function added(e:Event):void
		{
			if (e.target == this)
			{
				trace("  added " + name);
			}
		}

		private function ran():void
		{
			trace("  script of " + name);
		}
	}
}

package
{
	import flash.display.MovieClip;

	// Children that throw on its first frame, and on later ones.
	public dynamic class Holder extends MovieClip
	{
		public function Holder()
		{
			super();
			trace("  " + Kids.nameOf(this) + " made " + Kids.of(this) + " " + Kids.property(this, "a") + ", " +
				Kids.property(this, "x1") + ", " + Kids.property(this, "b"));
			addFrameScript(0, ran, 1, ran);
		}

		private function ran():void
		{
			trace("  script " + currentFrame + " of " + Kids.nameOf(this));
		}
	}
}

package
{
	import flash.display.MovieClip;

	// One that throws before its super().
	public dynamic class Before extends MovieClip
	{
		public function Before()
		{
			fail();
			super();
		}

		private function fail():void
		{
			throw new Error("before super of " + name);
		}
	}
}

package
{
	import flash.display.MovieClip;

	// One that refuses a child's name.
	public dynamic class Refuses extends MovieClip
	{
		public function Refuses()
		{
			super();
			trace("  " + Kids.nameOf(this) + " made");
		}

		public function get taken():Object
		{
			return null;
		}
	}
}

package
{
	import flash.display.MovieClip;

	public class State extends MovieClip
	{
		public function State()
		{
			super();
			trace("  new state");
			throw new Error("in a state");
		}
	}
}

package
{
	// No display object's class.
	public class NotShown
	{
		public function NotShown()
		{
			trace("  new NotShown");
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.events.Event;
	import flash.events.UncaughtErrorEvent;
	import flash.utils.getQualifiedClassName;

	public dynamic class Main extends MovieClip
	{
		private var _frame:int = 0;

		public function Main()
		{
			loaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR, uncaught);
			super();
			trace("made " + Kids.of(this));
			trace("  " + Kids.property(this, "x0") + ", " + Kids.property(this, "before") + ", " +
				Kids.property(this, "refuses") + ", " + Kids.property(this, "last"));
			const button:SimpleButton = this["button"];
			trace("  states " + getQualifiedClassName(button.upState) + " " +
				getQualifiedClassName(button.overState) + " " + getQualifiedClassName(button.downState));
			attempt("Holder", Holder);
			attempt("Refuses", Refuses);
			addEventListener(Event.ENTER_FRAME, entered);
		}

		private function attempt(what:String, type:Class):void
		{
			try
			{
				const made:MovieClip = new type();
				trace("made " + what + " " + Kids.of(made));
				made.stop();
			}
			catch (e:Error)
			{
				trace("caught " + e.errorID);
			}
		}

		private function uncaught(e:UncaughtErrorEvent):void
		{
			e.preventDefault();
			trace("  uncaught " + e.error.name + " " + (e.error.errorID || e.error.message));
		}

		private function entered(e:Event):void
		{
			if (++_frame > 6)
			{
				return;
			}

			trace("frame " + _frame);
			const names:Array = ["holder", "before", "refuses", "sent"];
			for (var i:int = 0; i < names.length; i++)
			{
				const clip:MovieClip = getChildByName(names[i]) as MovieClip;
				trace("  " + clip.name + " at " + clip.currentFrame + " " + Kids.of(clip));
				if (_frame == 6)
				{
					clip.stop();
				}
			}

			// Among what other clips' frames placed this frame and is not made yet.
			if (_frame == 3 || _frame == 5)
			{
				const sent:MovieClip = getChildByName("sent") as MovieClip;
				sent.gotoAndStop(_frame == 3 ? 2 : 1);
				trace("  sent to " + sent.currentFrame + " " + Kids.of(sent));
			}
		}
	}
}
