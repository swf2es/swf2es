// Loads three large JPEG XR images from bytes at once, made here, and traces
// each as it comes, with a sum of its pixels, then the frames played by then.
package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.JPEGXREncoderOptions;
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.utils.ByteArray;

	public class JpegXrImages extends Sprite
	{
		private var _frames:int = 0;
		private var _left:int = 3;

		public function JpegXrImages()
		{
			const picture:BitmapData = new BitmapData(1024, 768, true, 0);
			picture.perlinNoise(200, 200, 1, 3, false, true, 15, false);
			const file:ByteArray = picture.encode(picture.rect, new JPEGXREncoderOptions(30));
			addEventListener(Event.ENTER_FRAME, onFrame);
			for (var i:int = 0; i < 3; i++)
			{
				load(i, file);
			}
		}

		private function onFrame(e:Event):void
		{
			_frames++;
		}

		private function load(i:int, file:ByteArray):void
		{
			const loader:Loader = new Loader();
			loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function(e:Event):void
				{
					came(i, Bitmap(loader.content).bitmapData);
				});
			loader.loadBytes(file);
		}

		private function came(i:int, data:BitmapData):void
		{
			const pixels:Vector.<uint> = data.getVector(data.rect);
			var sum:uint = 0;
			for (var at:int = 0; at < pixels.length; at++)
			{
				sum = uint(sum * 3 + pixels[at] % 65521);
			}

			trace("image", i, data.width, data.height, sum);
			_left--;
			if (_left == 0)
			{
				trace("frames", _frames);
			}
		}
	}
}
