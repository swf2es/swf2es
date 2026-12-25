package
{
	import flash.display.DisplayObject;
	import flash.display.DisplayObjectContainer;
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.events.UncaughtErrorEvent;
	import flash.utils.getQualifiedClassName;

	// What a clip hears of a button its timeline makes, whose property it is
	// given twice: before the button has its states, and once it is done. And
	// where that throws, and what becomes of a state's character that its
	// constructor puts elsewhere.
	public dynamic class Main extends MovieClip
	{
		public static var root:Main;

		public function Main()
		{
			Main.root = this;
			loaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR, uncaught);
			addFrameScript(0, frame1, 1, frame2);
			super();
		}

		public static function named(o:DisplayObject):String
		{
			return o ? getQualifiedClassName(o).replace("flash.display::", "") : "null";
		}

		public static function tree(o:DisplayObject):String
		{
			const clip:DisplayObjectContainer = o as DisplayObjectContainer;
			const kids:Array = [];
			for (var i:int = 0; clip && i < clip.numChildren; i++)
			{
				kids.push(tree(clip.getChildAt(i)));
			}

			return named(o) + (o ? " in " + named(o.parent) : "") + (kids.length ? " [" + kids.join(", ") + "]" : "");
		}

		private function uncaught(e:UncaughtErrorEvent):void
		{
			e.preventDefault();
			// Flash refuses each Mover an index too, which changes nothing.
			if (e.error.errorID != 2006)
			{
				trace("  uncaught " + e.error.name + " " + (e.error.errorID || e.error.message));
			}
		}

		private function frame1():void
		{
			trace("frame 1");
			for (var i:int = 0; i < numChildren; i++)
			{
				const panel:Panel = getChildAt(i) as Panel;
				if (panel)
				{
					trace("  " + panel.name + ": " + panel.told());
				}
			}
		}

		private function frame2():void
		{
			stop();
			trace("frame 2");
			const button:SimpleButton = this["button"];
			trace("  up " + tree(button.upState));
			trace("  over " + tree(button.overState));
			trace("  down " + tree(button.downState));
			trace("  " + tree(this));

			var taken:int = 0;
			while (numChildren && taken < 20)
			{
				removeChildAt(0);
				taken++;
			}

			trace("  took " + taken + " off, " + numChildren + " left");
			trace("  over " + tree(button.overState));
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.events.Event;

	// Labels the button it is given, but throws at the times its name says.
	public class Panel extends MovieClip
	{
		public var after:After;
		private var _button:Button;
		private var _times:int = 0;

		public function Panel()
		{
			super();
			trace("  " + name + " made, " + told());
		}

		public function get button():Button
		{
			return _button;
		}

		public function set button(button:Button):void
		{
			_button = button;
			_times++;
			trace("  " + name + " given it, up " + Main.named(button.upState) + ", in " + Main.named(button.parent) + ", held " + contains(button) + ", label " + button.label);
			button.label = "given " + _times;
			button.x = 10 * _times;
			if (_times == 1)
			{
				button.addEventListener(Event.ADDED_TO_STAGE, heard);
			}

			if (name == "throws" + _times)
			{
				throw new Error("time " + _times);
			}
		}

		public function told():String
		{
			return numChildren + " children" + (_button ? ", label " + _button.label + " at " + _button.x + ", up " + Main.named(_button.upState) : ", no button");
		}

		private function heard(e:Event):void
		{
			trace("  " + name + "'s button heard " + e.type);
		}
	}
}

package
{
	import flash.display.SimpleButton;

	public class Button extends SimpleButton
	{
		private var _label:String;

		public function Button()
		{
			super();
			trace("  new button, label " + _label + " at " + x + ", up " + Main.named(upState));
		}

		public function get label():String
		{
			return _label;
		}

		public function set label(label:String):void
		{
			_label = label;
		}
	}
}

package
{
	import flash.display.MovieClip;

	// Without a property of its button's name, and sealed.
	public class Sealed extends MovieClip
	{
		public var after:After;

		public function Sealed()
		{
			super();
			trace("  sealed made, " + numChildren + " children");
		}
	}
}

package
{
	import flash.display.MovieClip;

	public class After extends MovieClip
	{
		public function After()
		{
			super();
			trace("  new " + name);
		}
	}
}

package
{
	import flash.display.MovieClip;

	// Puts itself on the root as it is made.
	public class Mover extends MovieClip
	{
		public function Mover()
		{
			super();
			Main.root.addChild(this);
			trace("  moved to " + Main.named(parent));
		}
	}
}
