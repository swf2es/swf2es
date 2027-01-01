package
{
	import flash.display.MovieClip;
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
	 * The pictures of "StreamedVideo", frame n with its first n + 1 macroblocks lit, which the
	 * script loads and gives each stream itself: cut into pieces, parts one after another, after
	 * a seek, from no key frame, after the end. What each stream was told is traced, and the
	 * pictures leave half a second or more around the capture. Flash Player lets no script draw them.
	 */
	public class AppendedVideo extends MovieClip
	{
		private static const BEGIN:String = NetStreamAppendBytesAction.RESET_BEGIN;
		private static const SEEK:String = NetStreamAppendBytesAction.RESET_SEEK;
		private static const END:String = NetStreamAppendBytesAction.END_SEQUENCE;

		private const _names:Array = [];
		private const _streams:Object = {};
		private const _told:Object = {};
		private const _files:Object = {};
		private var _loading:int = 2;
		private var _connection:NetConnection;
		private var _frame:int = 0;

		public function AppendedVideo()
		{
			graphics.beginFill(0x336699);
			graphics.drawRect(0, 0, 360, 120);
			_connection = new NetConnection();
			_connection.connect(null);
			load("held");
			load("short");
		}

		private function load(name:String):void
		{
			const loader:URLLoader = new URLLoader();
			loader.dataFormat = URLLoaderDataFormat.BINARY;
			loader.addEventListener(Event.COMPLETE, function(event:Event):void
				{
					_files[name] = loader.data;
					if (--_loading == 0)
					{
						start();
					}
				});
			loader.load(new URLRequest("stream-" + name + ".flv"));
		}

		private function start():void
		{
			const held:ByteArray = _files.held;
			const short:ByteArray = _files.short;

			// The same array filled again for each piece.
			const pieces:NetStream = open("pieces");
			const piece:ByteArray = new ByteArray();
			for (var at:int = 0; at < held.length; at += 77)
			{
				piece.clear();
				piece.writeBytes(held, at, Math.min(77, held.length - at));
				pieces.appendBytes(piece);
			}

			const joined:NetStream = open("joined");
			joined.appendBytes(short);
			joined.appendBytesAction(BEGIN);
			joined.appendBytes(held);

			const ended:NetStream = open("ended");
			ended.appendBytes(short);
			ended.appendBytesAction(END);

			const goesOn:NetStream = open("goesOn");
			goesOn.appendBytes(short);
			goesOn.appendBytesAction(END);

			open("sought").appendBytes(held);
			open("again").appendBytes(short);

			open("unkeyed").appendBytes(short);

			const foreign:NetStream = open("foreign");
			const text:ByteArray = new ByteArray();
			text.writeUTFBytes("This is no film.");
			foreign.appendBytes(text);
			foreign.appendBytesAction(BEGIN);
			foreign.appendBytes(held);
			foreign.appendBytesAction(END);

			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function open(name:String):NetStream
		{
			const video:Video = new Video(80, 48);
			video.x = _names.length % 4 * 90;
			video.y = int(_names.length / 4) * 60;
			addChild(video);

			const stream:NetStream = new NetStream(_connection);
			const told:Array = [];
			stream.client = {
					onMetaData: function(info:Object):void
					{
						told.push("onMetaData");
					},
					onSeekPoint: function(time:Number, place:Number):void
					{
						told.push("point " + time + " " + place);
					}
				};
			stream.addEventListener(NetStatusEvent.NET_STATUS, function(event:NetStatusEvent):void
				{
					const code:String = event.info.code;
					// The first picture may show before the buffer is full or after, from run to run.
					if (code != "NetStream.Video.DimensionChange")
					{
						told.push(code.replace("NetStream.", "") + ("seekPoint" in event.info ? " " + event.info.seekPoint : ""));
					}

					if (code == "NetStream.Buffer.Empty" && name == "goesOn")
					{
						stream.appendBytesAction(BEGIN);
						stream.appendBytes(_files.held);
					}
				});
			fails(told, stream, short);
			stream.play(null);
			video.attachNetStream(stream);
			_names.push(name);
			_streams[name] = stream;
			_told[name] = told;
			return stream;
		}

		private function get short():ByteArray
		{
			return _files.short;
		}

		private static function fails(told:Array, stream:NetStream, bytes:ByteArray):void
		{
			try
			{
				stream.appendBytes(bytes);
				told.push("taken");
			}
			catch (error:Error)
			{
				told.push("error " + error.errorID);
			}
		}

		/** The tags of `flv` from `from` ms on. */
		private static function tags(flv:ByteArray, from:int):ByteArray
		{
			var at:int = 13;
			while (((flv[at + 4] << 16) | (flv[at + 5] << 8) | flv[at + 6]) < from)
			{
				at += 15 + ((flv[at + 1] << 16) | (flv[at + 2] << 8) | flv[at + 3]);
			}

			const rest:ByteArray = new ByteArray();
			rest.writeBytes(flv, at);
			return rest;
		}

		private function enter(event:Event):void
		{
			switch (++_frame)
			{
				case 10:
					_streams.sought.seek(4);
					_streams.sought.appendBytesAction(SEEK);
					_streams.sought.appendBytes(tags(_files.held, 4000));
					_streams.unkeyed.seek(1);
					_streams.unkeyed.appendBytes(_files.short);
					_streams.unkeyed.appendBytesAction(SEEK);
					_streams.unkeyed.appendBytes(tags(_files.held, 800));
					_streams.again.play(null);
					_streams.again.appendBytes(tags(_files.held, 4000));
					break;
				case 34:
					for each (var name:String in _names)
					{
						trace(name + ": " + _told[name].join(", "));
					}
					break;
			}
		}
	}
}
