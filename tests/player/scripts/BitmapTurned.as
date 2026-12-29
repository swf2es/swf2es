package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.IOErrorEvent;
	import flash.utils.ByteArray;
	import flash.utils.getDefinitionByName;

	// Images whose Exif data says how to turn them (cases/bitmaps.ts, turnedImages),
	// each against the same image without it: of a bitmap tag, then of a Loader.
	public class BitmapTurned extends Sprite
	{
		private const _names:Array = ["Jpeg", "Jpeg6", "Jpeg3", "Jpeg2", "Png", "Png6", "Png3"];
		private var _plain:Object = {};
		private var _next:int = 0;

		public function BitmapTurned()
		{
			for each (var name:String in _names)
			{
				var Tag:Class = getDefinitionByName(name + "Tag") as Class;
				tell("tag", name, new Tag(0, 0));
			}

			load();
		}

		private function load():void
		{
			if (_next == _names.length)
			{
				trace("done");
				return;
			}

			var File:Class = getDefinitionByName(_names[_next] + "File") as Class;
			var loader:Loader = new Loader();
			loader.contentLoaderInfo.addEventListener(Event.COMPLETE, onLoaded);
			loader.contentLoaderInfo.addEventListener(IOErrorEvent.IO_ERROR, onFailed);
			loader.loadBytes(new File() as ByteArray);
		}

		private function onLoaded(event:Event):void
		{
			tell("loaded", _names[_next++], Bitmap(event.target.content).bitmapData);
			load();
		}

		private function onFailed(event:IOErrorEvent):void
		{
			trace("loaded", _names[_next++], event.text);
			load();
		}

		private function tell(how:String, name:String, data:BitmapData):void
		{
			var kind:String = name.replace(/\d/, "");
			if (name == kind)
			{
				_plain[kind] = data;
			}

			trace(how, name, data.width + "x" + data.height, "as stored", data.compare(_plain[kind]) == 0);
		}
	}
}
