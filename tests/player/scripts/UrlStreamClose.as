// A URLStream is open from a load until its close, or the next load, and
// refuses to be read or closed otherwise. What it is told of byte order and
// AMF outlives them.
package
{
	import flash.display.Sprite;
	import flash.net.ObjectEncoding;
	import flash.net.URLRequest;
	import flash.net.URLStream;
	import flash.utils.ByteArray;
	import flash.utils.Endian;

	public class UrlStreamClose extends Sprite
	{
		private var _stream:URLStream = new URLStream();

		public function UrlStreamClose()
		{
			super();
			state("new");
			_stream.endian = Endian.LITTLE_ENDIAN;
			_stream.objectEncoding = ObjectEncoding.AMF0;
			of("closed", _stream.close);
			_stream.load(new URLRequest("missing.bin"));
			state("loading");
			_stream.load(new URLRequest("another.bin"));
			state("loading another");
			of("loading nothing", function():void
				{
					_stream.load(null);
				});
			state("refused");
			_stream.load(new URLRequest("missing.bin"));
			of("closed", _stream.close);
			state("closed");
			of("closed twice", _stream.close);
		}

		private function of(what:String, f:Function):void
		{
			try
			{
				f();
				trace(what, "ok");
			}
			catch (e:Error)
			{
				trace(what, e.name, e.errorID);
			}
		}

		private function state(what:String):void
		{
			trace(what + ":", _stream.connected, _stream.endian, _stream.objectEncoding);
			of("  bytesAvailable", function():void
				{
					trace("  " + _stream.bytesAvailable);
				});
			of("  readByte", _stream.readByte);
			of("  readBytes", function():void
				{
					_stream.readBytes(new ByteArray());
				});
			of("  readBytes of null", function():void
				{
					_stream.readBytes(null);
				});
			of("  readMultiByte", function():void
				{
					_stream.readMultiByte(1, "utf-8");
				});
			of("  readMultiByte of null", function():void
				{
					_stream.readMultiByte(1, null);
				});
		}
	}
}
