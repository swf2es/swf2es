package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// Clips whose headers say another number of frames than their ShowFrame
	// tags end: too few, none, too many, and one of no ShowFrame at all.
	// Each plays and goes to the frames there are; the header's count is
	// only what totalFrames and framesLoaded say, and isPlaying asks.
	public dynamic class Main extends MovieClip
	{
		private const NAMES:Array = ["few", "zero", "many", "bare"];
		private var _step:int = 0;

		public function Main()
		{
			super();
			trace("made: " + state(this) + told());
			addFrameScript(0, script, 1, script, 2, script);
			addEventListener(Event.ENTER_FRAME, step);
		}

		private function script():void
		{
			trace("  root's script on " + currentFrame);
		}

		private function state(clip:MovieClip):String
		{
			return clip.currentFrame + "/" + clip.totalFrames + (clip.isPlaying ? " plays" : "") + ", " + clip.framesLoaded + " loaded, " + clip.numChildren + " in it";
		}

		private function told():String
		{
			var all:String = "";
			for (var i:int = 0; i < NAMES.length; i++)
			{
				all += "; " + NAMES[i] + " " + state(this[NAMES[i]]);
			}

			return all;
		}

		private function each(what:String, act:Function):void
		{
			for (var i:int = 0; i < NAMES.length; i++)
			{
				act(this[NAMES[i]]);
			}

			trace(what + told());
		}

		private function step(event:Event):void
		{
			if (_step == 16)
			{
				stop();
				return;
			}

			_step++;
			trace(_step + ": " + state(this) + told());
			switch (_step)
			{
				case 8:
					each("gotoAndStop(3)", function(clip:MovieClip):void
						{
							clip.gotoAndStop(3);
						});
					break;
				case 9:
					each("gotoAndStop(9)", function(clip:MovieClip):void
						{
							clip.gotoAndStop(9);
						});
					break;
				case 10:
					each("nextFrame", function(clip:MovieClip):void
						{
							clip.nextFrame();
						});
					break;
				case 11:
					each("gotoAndPlay(2)", function(clip:MovieClip):void
						{
							clip.gotoAndPlay(2);
						});
					gotoAndPlay(3);
					break;
				case 14:
					each("stop", function(clip:MovieClip):void
						{
							clip.stop();
						});
					gotoAndStop(9);
					break;
				case 15:
					each("play", function(clip:MovieClip):void
						{
							clip.play();
						});
					break;
			}
		}
	}
}
