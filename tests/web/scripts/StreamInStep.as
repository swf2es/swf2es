package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.NetStatusEvent;
	import flash.media.Video;
	import flash.net.NetConnection;
	import flash.net.NetStream;

	/** Plays the file its parameters name, telling on every frame the stream's time and the colour its video shows. */
	public class StreamInStep extends Sprite
	{
		public function StreamInStep()
		{
			const connection:NetConnection = new NetConnection();
			connection.connect(null);
			const stream:NetStream = new NetStream(connection);
			stream.client = {};
			stream.addEventListener("asyncError", function(event:Event):void {});
			stream.addEventListener(NetStatusEvent.NET_STATUS, function(event:NetStatusEvent):void
				{
					trace("status", event.info.code);
				});
			const video:Video = new Video(16, 16);
			video.attachNetStream(stream);
			addChild(video);

			const shown:BitmapData = new BitmapData(16, 16, false, 0);
			addEventListener(Event.ENTER_FRAME, function(event:Event):void
				{
					shown.draw(video);
					trace("frame", stream.time, shown.getPixel(8, 8) & 255);
				});
			stream.play("/streams/" + loaderInfo.parameters.file);
		}
	}
}
