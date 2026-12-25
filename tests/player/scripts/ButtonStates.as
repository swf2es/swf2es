package
{
	import flash.display.DisplayObject;
	import flash.display.Shape;
	import flash.display.Stage;
	import flash.events.Event;
	import flash.utils.getQualifiedClassName;

	// How Flash makes the states of a button a timeline places, or a script
	// makes of its class: which character comes when, where each finds itself
	// then, what each hears, and the scripts run by the time the button is
	// constructed. Flash's order of those shifts, so they are told sorted.
	public class Log
	{
		private static const HEARD:Array = ["added", "addedToStage", "removed", "removedFromStage"];
		private static const _scripts:Array = [];
		private static var _names:int = 0;

		// Names count from here: AIR has given one by now, which Flash Player has not.
		public static function begin():void
		{
			_names = number(new Shape());
		}

		public static function named(o:Object):String
		{
			if (o == null)
			{
				return "null";
			}

			return o is Stage ? "Stage" : getQualifiedClassName(o).replace("flash.display::", "") + " " + nameOf(o);
		}

		private static function nameOf(o:Object):String
		{
			return o.name.indexOf("instance") == 0 ? "#" + (number(o) - _names) : o.name;
		}

		private static function number(o:Object):int
		{
			return int(o.name.substr("instance".length));
		}

		public static function place(d:DisplayObject):String
		{
			return "in " + named(d.parent) + (d.stage ? ", on stage" : ", off stage");
		}

		public static function watch(d:DisplayObject):void
		{
			for (var i:int = 0; i < HEARD.length; i++)
			{
				d.addEventListener(HEARD[i], heard);
			}
		}

		public static function script(d:DisplayObject):void
		{
			_scripts.push(named(d) + (d.parent ? " in " + nameOf(d.parent) : ""));
		}

		public static function scripts():void
		{
			_scripts.sort();
			trace("  scripts: " + (_scripts.join(", ") || "none"));
			_scripts.length = 0;
		}

		private static function heard(e:Event):void
		{
			const target:DisplayObject = DisplayObject(e.target);
			const of:String = e.target == e.currentTarget ? "" : " of " + named(target);
			trace("  " + named(e.currentTarget) + ": " + e.type + of + ", " + place(target));
		}
	}
}

package
{
	import flash.display.MovieClip;

	public class Clip extends MovieClip
	{
		public function Clip()
		{
			trace(Log.named(this) + " constructed, " + Log.place(this));
			Log.watch(this);
			addFrameScript(0, frame1);
			super();
			trace(Log.named(this) + " made of " + numChildren);
		}

		private function frame1():void
		{
			Log.script(this);
		}
	}

	public class First extends Clip
	{
		public var kid:Kid;
	}

	public class Second extends Clip
	{
		public var kid:Kid;
	}

	public class Kid extends Clip
	{
	}
}

package
{
	import flash.display.Sprite;

	// No clip to scripts, so no frame runs for it.
	public class Plain extends Sprite
	{
		public function Plain()
		{
			trace(Log.named(this) + " constructed, " + Log.place(this));
			Log.watch(this);
		}
	}
}

package
{
	import flash.display.SimpleButton;

	public class Button extends SimpleButton
	{
		public function Button()
		{
			trace(Log.named(this) + " constructed, " + Log.place(this));
			trace("  up " + Log.named(upState) + ", over " + Log.named(overState));
			trace("  down " + Log.named(downState) + ", hit " + Log.named(hitTestState));
			Log.scripts();
			Log.watch(this);
			super();
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	public class Main extends MovieClip
	{
		public var button:Button;

		public function Main()
		{
			Log.begin();
			Log.watch(this);
			addEventListener(Event.FRAME_CONSTRUCTED, phase);
			addEventListener(Event.EXIT_FRAME, phase);
			addFrameScript(0, frame1, 1, frame2, 2, frame3);
		}

		// The property is there as the button's states are made, and the button's states once all are.
		private function phase(e:Event):void
		{
			const up:String = button ? ", up " + Log.named(button.upState) : "";
			trace("Main: " + e.type + ", button " + Log.named(button) + up);
		}

		private function frame1():void
		{
			trace("-- frame 1");
		}

		private function frame2():void
		{
			trace("-- frame 2");
		}

		private function frame3():void
		{
			trace("-- frame 3");
			stop();
			const made:Button = new Button();
			trace("made " + Log.named(made));
			addChild(made);
			trace("-- done");
			removeEventListener(Event.FRAME_CONSTRUCTED, phase);
			removeEventListener(Event.EXIT_FRAME, phase);
		}
	}
}
