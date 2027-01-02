package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.NetStatusEvent;
	import flash.media.Video;
	import flash.net.NetConnection;
	import flash.net.NetStream;
	import flash.net.NetStreamAppendBytesAction;
	import flash.net.URLLoader;
	import flash.net.URLLoaderDataFormat;
	import flash.net.URLRequest;
	import flash.utils.ByteArray;

	/**
	 * Plays the file its parameters name, telling on every frame the stream's time and the colour
	 * its video shows. With `given` the script loads it and gives the stream its bytes, a piece a
	 * frame; where that is "sought" it goes on at the last key frame once 1.2 s were played.
	 */
	public class StreamInStep extends Sprite
	{
		public function StreamInStep()
		{
			const connection:NetConnection = new NetConnection();
			connection.connect(null);
			const stream:NetStream = new NetStream(connection);
			const given:String = loaderInfo.parameters.given;
			var place:Number = 0;
			stream.client = {
					onSeekPoint: function(time:Number, at:Number):void
					{
						place = at;
					}
				};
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
			if (!given)
			{
				stream.play(loaderInfo.parameters.file);
				return;
			}

			const loader:URLLoader = new URLLoader();
			loader.dataFormat = URLLoaderDataFormat.BINARY;
			loader.addEventListener(Event.COMPLETE, function(event:Event):void
				{
					const file:ByteArray = loader.data;
					const piece:ByteArray = new ByteArray();
					const length:int = Math.ceil(file.length / 12);
					var at:int = 0;
					var seeks:Boolean = given == "sought";
					stream.play(null);
					addEventListener(Event.ENTER_FRAME, function(event:Event):void
						{
							if (at < file.length)
							{
								piece.clear();
								piece.writeBytes(file, at, Math.min(length, file.length - at));
								at += length;
								stream.appendBytes(piece);
								if (at >= file.length && !seeks)
								{
									stream.appendBytesAction(NetStreamAppendBytesAction.END_SEQUENCE);
								}
							}
							else if (seeks && stream.time > 1.2)
							{
								seeks = false;
								stream.seek(2);
								stream.appendBytesAction(NetStreamAppendBytesAction.RESET_SEEK);
								at = place;
							}
						});
				});
			loader.load(new URLRequest(loaderInfo.parameters.file));
		}
	}
}
