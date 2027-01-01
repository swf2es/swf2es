package
{
	import flash.display.MovieClip;
	import flash.events.Event;
	import flash.events.NetStatusEvent;
	import flash.geom.Matrix;
	import flash.media.Video;
	import flash.net.NetConnection;
	import flash.net.NetStream;
	import flash.utils.ByteArray;

	/**
	 * What the client of each MP4 is called with and what its stream says, file by file, and
	 * where seeks in one go. Events whose order hangs on the clock are left out.
	 */
	public class StreamedMp4 extends MovieClip
	{
		private const _files:Array = ["all", "turned", "sound", "second", "broken", "text", "foreign", "seek"];
		private const _seeks:Array = [1.5, 0.9, 2.999, 4, 3];
		private const _streams:Object = {};
		private const _lines:Object = {};
		private var _connection:NetConnection;
		private var _frame:int = 0;

		public function StreamedMp4()
		{
			_connection = new NetConnection();
			_connection.connect(null);
			for each (var file:String in _files)
			{
				play(file);
			}

			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function play(file:String):void
		{
			const video:Video = new Video(80, 48);
			const stream:NetStream = new NetStream(_connection);
			const lines:Array = _lines[file] = [];
			const client:Object = {};
			for each (var name:String in ["onMetaData", "onXMPData", "onTextData", "onImageData", "onCuePoint", "onFoo"])
			{
				client[name] = teller(name, lines, video);
			}

			stream.client = client;
			stream.addEventListener("asyncError", function(event:Event):void {});
			stream.addEventListener(NetStatusEvent.NET_STATUS, function(event:NetStatusEvent):void
			{
				const code:String = event.info.code.replace("NetStream.", "");
				if (code == "Seek.InvalidTime")
				{
					lines.push(code + " " + event.info.level + " " + event.info.details);
				}
				else if (code == "Play.Start" || code == "Play.FileStructureInvalid" || code == "Play.NoSupportedTrackFound")
				{
					lines.push(code + " " + event.info.level);
				}
			});
			video.attachNetStream(stream);
			stream.play(file + ".mp4");
			_streams[file] = stream;
		}

		private static function teller(name:String, lines:Array, video:Video):Function
		{
			return function(...values):void
			{
				lines.push(name + " " + video.videoWidth + "x" + video.videoHeight + " " + told(values));
			};
		}

		private function enter(event:Event):void
		{
			if (++_frame % 6 == 0 && _seeks.length > 0)
			{
				_lines.seek.push("at " + int(_streams.seek.time));
				_streams.seek.seek(_seeks.shift());
			}
			else if (_frame == 42)
			{
				_lines.seek.push("at " + int(_streams.seek.time));
				for each (var file:String in _files)
				{
					trace(file);
					trace(_lines[file].join("\n"));
				}
			}
		}

		/** `value` with all it has, by name. */
		private static function told(value:*):String
		{
			if (value is ByteArray)
			{
				return "bytes " + value.length + " at " + value.position;
			}

			if (typeof value != "object" || value is Matrix)
			{
				return typeof value + " " + value;
			}

			const all:Array = [];
			for (var name:String in value)
			{
				all.push(name + "=" + told(value[name]));
			}

			all.sort();
			return (value is Array ? "Array" + value.length : "Object") + "{" + all.join(", ") + "}";
		}
	}
}
