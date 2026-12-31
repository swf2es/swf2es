package
{
	import flash.display.BitmapData;
	import flash.display.MovieClip;
	import flash.events.Event;
	import flash.media.Video;
	import flash.net.NetConnection;
	import flash.net.NetStream;

	/**
	 * Files of the stream whose frame n has the first n + 1 macroblocks lit, each played by a
	 * NetStream of its own and left in another state. The pictures' times leave half a second or
	 * more around the frame that is captured, as Flash plays them by the clock. None is closed:
	 * its picture would stay, but Flash then refuses to draw the stage into the capture's bitmap.
	 */
	public class StreamedVideo extends MovieClip
	{
		private const _names:Array = [];
		private const _streams:Object = {};
		private const _videos:Object = {};
		private var _connection:NetConnection;
		private var _frame:int = 0;

		public function StreamedVideo()
		{
			graphics.beginFill(0x336699);
			graphics.drawRect(0, 0, 560, 160);
			_connection = new NetConnection();
			_connection.connect(null);
			play("playing", "stream-held.flv");
			play("paused", "stream-held.flv");
			play("sought", "stream-held.flv");
			play("soughtPaused", "stream-held.flv");
			play("cleared", "stream-held.flv");
			play("clearedPaused", "stream-held.flv");
			play("ended", "stream-short.flv");
			play("large", "stream-coded.flv");
			_videos.large.x = 360;
			_videos.large.y = 0;
			_videos.large.width = 200;
			_videos.large.height = 160;
			_videos.large.smoothing = true;
			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function play(name:String, file:String):void
		{
			const video:Video = new Video(80, 48);
			video.x = _names.length % 4 * 90;
			video.y = int(_names.length / 4) * 60;
			addChild(video);

			const stream:NetStream = new NetStream(_connection);
			stream.client = {};
			stream.addEventListener("asyncError", function(e:Event):void {});
			stream.play(file);
			video.attachNetStream(stream);
			_names.push(name);
			_streams[name] = stream;
			_videos[name] = video;
		}

		private function enter(event:Event):void
		{
			switch (++_frame)
			{
				case 10:
					_streams.paused.pause();
					_streams.sought.seek(3.9);
					_streams.soughtPaused.pause();
					_streams.soughtPaused.seek(3.9);
					_videos.cleared.clear();
					_streams.clearedPaused.pause();
					_videos.clearedPaused.clear();
					break;
				case 38:
					for each (var name:String in _names)
					{
						const video:Video = _videos[name];
						trace(name, lit(video), video.videoWidth + "x" + video.videoHeight, video.width + "x" + video.height);
					}
					break;
			}
		}

		private static function lit(video:Video):String
		{
			const bitmap:BitmapData = new BitmapData(80, 48, false, 0x336699);
			bitmap.draw(video);
			var text:String = "";
			for (var y:int = 8; y < 48; y += 16)
			{
				for (var x:int = 8; x < 80; x += 16)
				{
					const blue:uint = bitmap.getPixel(x, y) & 255;
					text += blue > 200 ? "#" : blue > 100 ? "+" : ".";
				}
			}

			return text;
		}
	}
}
