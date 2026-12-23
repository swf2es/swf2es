// When a frame's script runs again, traced as Flash's, on a root of five
// frames, all but the fourth with a script: a clip that left its frame has
// the script to run once more as it comes back, though the frames it was
// on between never ran theirs, or have none. Its gotos are from ENTER_FRAME,
// after the playhead moved and before the frame's scripts, one to the frame
// it is on, which runs nothing, and two within a frame.
package
{
	import flash.display.MovieClip;

	public class Main extends MovieClip
	{
		private var _frame:int = 0;

		public function Main()
		{
			super();
			addFrameScript(0, ran, 1, ran, 2, ran, 4, ran);
			addEventListener("enterFrame", entered);
			addEventListener("exitFrame", left);
		}

		private function ran():void
		{
			trace("  script of", currentFrame);
		}

		private function left(e:Object):void
		{
			trace("  exit", currentFrame);
		}

		private function to(frame:int):void
		{
			trace("  from", currentFrame, "to", frame);
			gotoAndStop(frame);
			trace("  went to", currentFrame);
		}

		private function entered(e:Object):void
		{
			_frame++;
			trace("enter", currentFrame);

			switch (_frame)
			{
				case 2:
					to(2);
					break;
				case 3:
					to(2);
					break;
				case 4:
					to(3);
					to(2);
					break;
				case 5:
					gotoAndPlay(3);
					break;
				case 6:
					to(3);
					play();
					break;
				case 9:
					to(5);
					break;
				case 10:
					removeEventListener("enterFrame", entered);
					removeEventListener("exitFrame", left);
					break;
			}
		}
	}
}
