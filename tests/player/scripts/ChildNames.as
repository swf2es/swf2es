package
{
	import flash.display.MovieClip;

	public dynamic class Kid extends MovieClip
	{
		public function Kid()
		{
			super();
			trace("  made " + name.replace(/^instance\d+$/, "instance"));
		}
	}
}
package
{
	import flash.display.DisplayObject;
	import flash.display.MovieClip;
	import flash.display.Shape;
	import flash.events.Event;

	// A timeline's child has the name of the place that made it, whatever a
	// move or another place that keeps it says, and though it is not made
	// alive yet, as before version 10 it is not till its frame is
	// constructed.
	public dynamic class Main extends MovieClip
	{
		private var _step:int = 0;

		public function Main()
		{
			super();
			this.clip.stop();
			addEventListener(Event.ENTER_FRAME, step);
		}

		private function step(event:Event):void
		{
			const turn:int = _step++;
			switch (turn)
			{
				case 1:
					go("past a place and a move with a name", 3);
					break;
				case 3:
					go("back to the place", 2);
					break;
				case 5:
					go("past a place, and back to the same one with another name", 1, 6, 4);
					break;
				case 7:
					go("a shape, placed and moved", 1, 8);
					break;
				case 9:
					go("a place with no name, and a move with one", 1, 12);
					break;
				case 11:
					go("a clip, and another in its place", 1, 10);
					break;
				case 12:
					trace("  " + children());
					removeEventListener(Event.ENTER_FRAME, step);
					break;
				default:
					trace("  " + children());
					break;
			}
		}

		private function go(what:String, ... frames):void
		{
			trace(what);
			for (var i:int = 0; i < frames.length; i++)
			{
				this.clip.gotoAndStop(frames[i]);
				trace("  frame " + this.clip.currentFrame + " " + children());
			}
		}

		private function children():String
		{
			const clip:MovieClip = this.clip;
			const names:Array = [];
			for (var i:int = 0; i < clip.numChildren; i++)
			{
				const child:DisplayObject = clip.getChildAt(i);
				const name:String = child == null ? "null" : child.name.replace(/^instance\d+$/, "instance");
				names.push(name + (child is Shape ? " (shape)" : ""));
			}

			const props:Array = [];
			for each (var prop:String in ["a", "b", "c", "d", "e", "f", "g", "h", "i"])
			{
				if (clip[prop] != undefined)
				{
					props.push(prop);
				}
			}

			return "[" + names + "], properties [" + props + "]";
		}
	}
}
