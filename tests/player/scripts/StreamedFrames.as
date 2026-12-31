package
{
	import flash.display.MovieClip;
	import flash.events.Event;
	import flash.media.Video;
	import flash.net.NetConnection;
	import flash.net.NetStream;

	/** Placed videos, at a frame of their own, that NetStreams are attached to: videos.ts tells what each clip is for. */
	public dynamic class StreamedFrames extends MovieClip
	{
		private static const NAMES:Array = ["covered", "later", "cleared"];

		private const _streams:Object = {};
		private var _connection:NetConnection;
		private var _frame:int = 0;

		public function StreamedFrames()
		{
			_connection = new NetConnection();
			_connection.connect(null);
			for each (var name:String in NAMES)
			{
				clip(name).gotoAndStop(2);
				const stream:NetStream = new NetStream(_connection);
				stream.client = {};
				stream.addEventListener("asyncError", function(e:Event):void {});
				stream.play("stream-held.flv");
				video(name).attachNetStream(stream);
				_streams[name] = stream;
			}

			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function clip(name:String):MovieClip
		{
			return getChildByName(name) as MovieClip;
		}

		private function video(name:String):Video
		{
			return clip(name).getChildAt(0) as Video;
		}

		private function enter(event:Event):void
		{
			_frame++;
			if (_frame == 30)
			{
				_streams.later.pause();
				clip("later").gotoAndStop(8);
				_streams.cleared.pause();
				video("cleared").clear();
			}
			else if (_frame == 38)
			{
				for each (var name:String in NAMES)
				{
					trace(name, clip(name).currentFrame, video(name).videoWidth + "x" + video(name).videoHeight);
				}
			}
		}
	}
}
