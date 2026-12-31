package {
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.IEventDispatcher;
	import flash.events.IOErrorEvent;
	import flash.events.NetStatusEvent;
	import flash.events.ProgressEvent;
	import flash.media.Sound;
	import flash.net.NetConnection;
	import flash.net.NetStream;
	import flash.net.URLLoader;
	import flash.net.URLLoaderDataFormat;
	import flash.net.URLRequest;
	import flash.net.URLStream;

	// Loads, one after another, from a server that sends each a piece at a time: a Loader's SWF,
	// a URLLoader's and a URLStream's data, with and without a length, a URLLoader's compressed by
	// the server, and a Sound's MP3. Each
	// tells its progress as it goes, a URLStream what it can read then. Where the page asks for
	// it, a NetStream's FLV as well, which tells how much of it came and was shown.
	public class ProgressTest extends Sprite {
		private var base:String;
		private var jobs:Array = [
			["loader", "/swf"],
			["urlloader", "/bin"],
			["urlstream", "/bin"],
			["unsized", "/bin?unsized"],
			["gzipped", "/text?gzip"],
			["sound", "/mp3"]
		];
		private var kept:Array = [];

		public function ProgressTest() {
			base = loaderInfo.parameters.base;
			if (loaderInfo.parameters.flv) {
				jobs.push(["netstream", loaderInfo.parameters.flv]);
			}

			next();
		}

		private function next():void {
			if (jobs.length == 0) {
				trace("progress: done");
				return;
			}

			var job:Array = jobs.shift();
			var kind:String = job[0];
			if (kind == "netstream") {
				play(base + job[1]);
				return;
			}

			var request:URLRequest = new URLRequest(base + job[1]);
			var target:IEventDispatcher;
			var stream:URLStream = null;
			if (kind == "loader") {
				var loader:Loader = new Loader();
				target = loader.contentLoaderInfo;
				loader.load(request);
				kept.push(loader);
			} else if (kind == "urlloader" || kind == "gzipped") {
				var urlLoader:URLLoader = new URLLoader();
				urlLoader.dataFormat = URLLoaderDataFormat.BINARY;
				target = urlLoader;
				urlLoader.load(request);
			} else if (kind == "sound") {
				var sound:Sound = new Sound();
				target = sound;
				sound.load(request);
			} else {
				stream = new URLStream();
				target = stream;
				stream.load(request);
			}

			kept.push(target);
			target.addEventListener(ProgressEvent.PROGRESS, function(e:ProgressEvent):void {
				trace("progress: " + kind + " progress " + e.bytesLoaded + " " + e.bytesTotal
					+ (stream ? " " + stream.bytesAvailable : ""));
			});
			target.addEventListener(Event.COMPLETE, function(e:Event):void {
				trace("progress: " + kind + " complete");
				next();
			});
			target.addEventListener(IOErrorEvent.IO_ERROR, function(e:IOErrorEvent):void {
				trace("progress: " + kind + " ioError " + e.text);
				next();
			});
		}

		private function play(url:String):void {
			var connection:NetConnection = new NetConnection();
			connection.connect(null);
			var stream:NetStream = new NetStream(connection);
			kept.push(stream);
			stream.client = {onMetaData: function(info:Object):void {
			}, onPlayStatus: function(info:Object):void {
			}};
			stream.addEventListener(NetStatusEvent.NET_STATUS, function(e:NetStatusEvent):void {
				if (e.info.code == "NetStream.Play.Stop" || e.info.level == "error") {
					trace("progress: netstream " + e.info.code + " " + stream.bytesLoaded + " " + stream.bytesTotal
						+ " " + stream.decodedFrames);
					next();
				}
			});
			stream.play(url);
		}
	}
}
