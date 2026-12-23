// The property a timeline child gets, its instance's name on the clip that
// made it, traced as Flash's, where a listener of the child's has moved it
// by then: one of the first frame, which its parent's super() makes, has it
// on that parent still, and one a later frame placed on the parent it has,
// where the stage refuses it.
package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	public class Mover extends MovieClip
	{
		public function Mover()
		{
			super();
			addEventListener(Event.ADDED_TO_STAGE, told);
		}

		private function told(e:Event):void
		{
			removeEventListener(Event.ADDED_TO_STAGE, told);
			switch (parent.name)
			{
				case "toStage":
					stage.addChild(this);
					break;
				case "toLayer":
					Main.layer.addChild(this);
					break;
				case "off":
					parent.removeChild(this);
					break;
			}
			trace("  " + name + " moved to " + (parent == stage ? "the stage" : parent ? parent.name : null));
		}
	}
}

package
{
	import flash.display.MovieClip;

	public dynamic class Holder extends MovieClip
	{
		public function Holder()
		{
			super();
			trace("  " + name + " has " + numChildren + ": low " + (this["low"] != null) + ", mover " + (this["mover"] != null));
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;
	import flash.events.UncaughtErrorEvent;

	public dynamic class Main extends MovieClip
	{
		public static var layer:MovieClip = new MovieClip();
		private var _frame:int = 0;

		public function Main()
		{
			super();
			trace("main has " + numChildren);
			layer.name = "layer";
			loaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR, function(e:UncaughtErrorEvent):void
				{
					e.preventDefault();
					trace("  uncaught " + e.error.name + " " + e.error.errorID);
				});
			addEventListener(Event.ENTER_FRAME, entered);
		}

		private function entered(e:Event):void
		{
			if (++_frame > 4)
			{
				return;
			}

			trace("frame " + _frame);
			for each (var name:String in ["toStage", "toLayer", "off"])
			{
				var holder:MovieClip = this[name];
				trace("  " + name + ": " + holder.currentFrame + ", " + holder.numChildren + " children, mover " + (holder["mover"] != null) + ", later " + (holder["later"] != null));
			}

			trace("  layer: mover " + (layer["mover"] != null) + ", later " + (layer["later"] != null));
		}
	}
}
