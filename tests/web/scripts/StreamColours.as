package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.media.Video;
	import flash.net.NetConnection;
	import flash.net.NetStream;

	/** Plays the files its parameters name, and tells the colours of each one's picture, a macroblock each, once all have one. */
	public class StreamColours extends Sprite
	{
		private const _videos:Array = [];

		public function StreamColours()
		{
			const connection:NetConnection = new NetConnection();
			connection.connect(null);
			for each (var file:String in loaderInfo.parameters.file.split(","))
			{
				const stream:NetStream = new NetStream(connection);
				stream.client = {};
				const video:Video = new Video();
				video.attachNetStream(stream);
				stream.play("/streams/" + file);
				_videos.push(video);
			}

			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function enter(event:Event):void
		{
			for each (var video:Video in _videos)
			{
				if (video.videoWidth == 0)
				{
					return;
				}
			}

			removeEventListener(Event.ENTER_FRAME, enter);
			for each (video in _videos)
			{
				video.width = video.videoWidth;
				video.height = video.videoHeight;
				const picture:BitmapData = new BitmapData(video.videoWidth, 16, false, 0);
				picture.draw(video, video.transform.matrix);
				const colours:Array = [];
				for (var x:int = 8; x < picture.width; x += 16)
				{
					colours.push(picture.getPixel(x, 8));
				}

				trace("colours", colours);
			}
		}
	}
}
