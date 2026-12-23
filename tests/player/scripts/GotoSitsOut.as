// A SWF of version 9: a clip a script sends to a frame sits out its next
// advance, with every clip in it, traced as Flash's where a listener of a
// child taken off sends it among a frame's advances, which go from the clip
// made last to the first: one whose turn is still to come sits this frame
// out, and one whose turn has been the next.
package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	public class Taken extends MovieClip
	{
		public function Taken()
		{
			super();
			addEventListener(Event.REMOVED_FROM_STAGE, function(e:Event):void
				{
					Main.instance.taken();
				});
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	public class Main extends MovieClip
	{
		public static var instance:Main;
		private var _older:MovieClip;
		private var _takes:MovieClip;
		private var _newer:MovieClip;
		private var _frame:int = 0;
		private var _taken:int = 0;

		public function Main()
		{
			super();
			instance = this;
			_older = MovieClip(getChildAt(0));
			_takes = MovieClip(getChildAt(1));
			_newer = MovieClip(getChildAt(2));
			addEventListener(Event.ENTER_FRAME, entered);
		}

		private function inside(clip:MovieClip):MovieClip
		{
			return MovieClip(clip.getChildAt(0));
		}

		private function frames():String
		{
			return "older " + _older.currentFrame + " (" + inside(_older).currentFrame + "), takes " + _takes.currentFrame + ", newer " + _newer.currentFrame + " (" + inside(_newer).currentFrame + ")";
		}

		private function entered(e:Event):void
		{
			if (++_frame <= 32)
			{
				trace(_frame + ": " + frames());
			}
		}

		public function taken():void
		{
			if (_frame >= 32)
			{
				return;
			}

			switch (++_taken)
			{
				case 1:
					_older.gotoAndPlay(3);
					break;
				case 2:
					_newer.gotoAndPlay(3);
					break;
				case 3:
					_takes.gotoAndPlay(1);
					break;
				case 4:
					inside(_older).gotoAndPlay(3);
					inside(_newer).gotoAndPlay(3);
					break;
				case 5:
					_older.gotoAndPlay(_older.currentFrame);
					_newer.gotoAndPlay(_newer.currentFrame);
					break;
				case 6:
					gotoAndPlay(1);
					break;
			}
			trace("  taken " + _taken + ": " + frames());
		}
	}
}
