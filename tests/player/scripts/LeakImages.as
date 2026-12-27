// leak.ts's images mode: large JPEG XR images loaded from bytes, two under
// way at a time on the page's Web Workers, each in a Loader of its own put
// on the stage as it comes and dropped, never unloaded, as the next does.
// Every fourth is closed as soon as it is asked for, and every fourth asked
// for again in the same Loader before it came. A line traced an image.
package
{
	import flash.display.BitmapData;
	import flash.display.JPEGXREncoderOptions;
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.utils.ByteArray;

	public class LeakImages extends Sprite
	{
		private var _file:ByteArray;
		private var _shown:Loader = null;
		private var _asked:int = 0;
		private var _came:int = 0;
		private var _underWay:int = 0;

		public function LeakImages()
		{
			const picture:BitmapData = new BitmapData(640, 480, true, 0);
			for (var i:int = 0; i < 480; i++)
			{
				picture.setPixel32(i, i, 0xFF000000 | i * 104729);
			}

			_file = picture.encode(picture.rect, new JPEGXREncoderOptions(20));
			addEventListener(Event.ENTER_FRAME, onFrame);
		}

		private function onFrame(e:Event):void
		{
			while (_underWay < 2)
			{
				ask();
			}
		}

		private function ask():void
		{
			const loader:Loader = new Loader();
			_asked++;
			loader.loadBytes(_file);
			if (_asked % 4 == 0)
			{
				loader.close();
				came();
				return;
			}

			if (_asked % 4 == 2)
			{
				loader.loadBytes(_file);
			}

			_underWay++;
			loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function(e:Event):void
				{
					_underWay--;
					if (_shown)
					{
						removeChild(_shown);
					}

					_shown = loader;
					addChild(loader);
					came();
				});
		}

		private function came():void
		{
			_came++;
			trace("image " + _came);
		}
	}
}
