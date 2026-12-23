// What a MovieClip says of itself: isPlaying, which Flash keeps apart from
// whether the playhead moves, after each two of the calls that move or stop
// one; the same as a goto a frame script queued happens, and after
// stopAllMovieClips; and a clip of no symbol, whose currentFrame is 0
// whatever its gotos and which runs no frame script, against one bound to
// a symbol of one frame.
package
{
	import flash.display.MovieClip;

	public class One extends MovieClip
	{
		public function One()
		{
			super();
		}
	}
}

package
{
	import flash.display.MovieClip;

	public class Three extends MovieClip
	{
		public function Three()
		{
			super();
		}
	}
}

package
{
	import flash.display.MovieClip;

	public class Main extends MovieClip
	{
		private static const CALLS:Array = ["none", "play", "stop", "gotoAndPlay", "gotoAndStop", "nextFrame", "prevFrame", "nextScene", "prevScene"];

		private var playing:MovieClip = new Three();

		public function Main()
		{
			super();
			calls();
			plain("plain", new MovieClip());
			plain("of one frame", new One());

			addFrameScript(1, queuesPlay, 3, queuesStop, 4, stopsAll);
			playing.play();
			addChild(playing);
		}

		private function calls():void
		{
			for each (var first:String in CALLS)
			{
				var line:Array = [];
				for each (var second:String in CALLS)
				{
					var clip:MovieClip = new Three();
					call(clip, first);
					call(clip, second);
					line.push(second + " " + clip.isPlaying + " " + clip.currentFrame);
				}

				trace(first + ":", line.join(", "));
			}
		}

		private function call(clip:MovieClip, name:String):void
		{
			switch (name)
			{
				case "none":
					break;
				case "gotoAndPlay":
				case "gotoAndStop":
					clip[name](2);
					break;
				default:
					clip[name]();
			}
		}

		private function plain(what:String, clip:MovieClip):void
		{
			clip.addFrameScript(0, function():void
				{
					trace("script of", what);
				});
			addChild(clip);
			var line:Array = [];
			for each (var name:String in CALLS)
			{
				call(clip, name);
				line.push(name + " " + clip.isPlaying + " " + clip.currentFrame);
			}

			trace(what + ":", line.join(", "), clip.totalFrames, clip.framesLoaded, clip.currentLabel);
		}

		private function queuesPlay():void
		{
			gotoAndPlay(4);
			trace("queued to play", currentFrame, isPlaying);
		}

		private function queuesStop():void
		{
			trace("played", currentFrame, isPlaying);
			stop();
			gotoAndStop(5);
			trace("queued to stop", currentFrame, isPlaying);
		}

		private function stopsAll():void
		{
			trace("stopped", currentFrame, isPlaying, playing.isPlaying);
			stopAllMovieClips();
			trace("all stopped", playing.isPlaying);
		}
	}
}
