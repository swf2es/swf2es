// What scripts see as a playhead moves on, traced as Flash's. Clips in
// clips, each of whose frame 2 takes "gone" off and places "late" at depth
// 9 and then "early" at depth 1: the clip placed last advances first,
// REMOVED finds a clip still on the frame before, and what the frames
// placed is constructed by depth down the display list, each child's ADDED
// and ADDED_TO_STAGE told before its parent has a property of its name. Then
// one clip's names, whose timeline moves a child under another name and
// loops: a child keeps the name it was made with. And gotos from a REMOVED
// listener, which start from the frame before, and one back plays on to the
// frame the clip was going to. The property of a child taken off is set to
// null, whatever a script gave it since, but not one it deleted.
package
{
	import flash.display.MovieClip;

	public class Kid extends MovieClip
	{
		public function Kid()
		{
			super();
			Main.log("  made " + name + " in " + parent.name + " " + Main.names(parent));
			addEventListener("added", Main.told);
			addEventListener("addedToStage", Main.told);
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
			Main.log("  before " + name);
			super();
			Main.log("  after " + name);
		}
	}
}

package
{
	import flash.display.MovieClip;

	public dynamic class Named extends MovieClip
	{
		public function Named()
		{
			super();
			addEventListener("removed", removed);
		}

		private function removed(e:*):void
		{
			if (e.target.parent == this && Main.frames <= 20)
			{
				trace("removed " + e.target.name + " on " + currentFrame);
				if (Main.sends.length > 0)
				{
					var to:int = Main.sends.shift();
					gotoAndPlay(to);
					trace("sent to " + to + ", on " + currentFrame);
				}
			}
		}
	}
}

package
{
	import flash.display.DisplayObjectContainer;
	import flash.display.MovieClip;
	import flash.events.Event;

	public dynamic class Main extends MovieClip
	{
		public static var sends:Array = [];
		private static var clips:Array = [];
		private var targets:Array = [4, 1, 2];
		public static var frames:int = 0;

		public function Main()
		{
			super();
			var m:MovieClip = getChildByName("m") as MovieClip;
			watch(m.getChildByName("x") as MovieClip);
			watch(m.getChildByName("y") as MovieClip);
			watch(m);
			watch(getChildByName("n") as MovieClip);
			watch(this);
			addEventListener(Event.ENTER_FRAME, entered);
		}

		/** The clips' frames with it, till they have been round once. */
		public static function log(what:String):void
		{
			if (frames > 2)
			{
				return;
			}

			var on:Array = [];
			for each (var clip:MovieClip in clips)
			{
				on.push(clip.name + clip.currentFrame);
			}

			trace(what, "|", on.join(" "));
		}

		public static function names(of:Object):String
		{
			var found:Array = [];
			for (var key:String in of)
			{
				found.push(key + "=" + (of[key] ? of[key].name : of[key]));
			}

			return "{" + found.sort().join(" ") + "}";
		}

		public static function told(e:Event):void
		{
			if (e.target == e.currentTarget)
			{
				log("  " + e.type + " " + e.target.name + " " + names(e.target.parent));
			}
		}

		public static function watch(clip:MovieClip):void
		{
			clips.push(clip);
			clip.addEventListener(Event.ADDED, heard);
			clip.addEventListener(Event.REMOVED, heard);
		}

		private static function heard(e:Event):void
		{
			if (e.target.parent == e.currentTarget && !(e.target is Named))
			{
				log(e.type + " " + e.target.name);
			}
		}

		private function entered(e:Event):void
		{
			if (++frames > 20)
			{
				return;
			}

			var clip:DisplayObjectContainer = getChildByName("named") as DisplayObjectContainer;
			var kids:Array = [];
			for (var i:int = 0; i < clip.numChildren; i++)
			{
				kids.push(clip.getChildAt(i) ? clip.getChildAt(i).name : null);
			}

			trace("frame " + frames + ": " + (clip as MovieClip).currentFrame + " [" + kids + "] " + names(clip));
			// Sent on, back and to the frame it is on, as frame 3 takes a child off.
			if (frames > 5 && (clip as MovieClip).currentFrame == 2 && targets.length > 0)
			{
				sends = [targets.shift()];
			}

			// Before their children go: set to null all the same, and left deleted.
			if (frames == 17)
			{
				clip["c"] = this;
				delete clip["d"];
			}
		}
	}
}
