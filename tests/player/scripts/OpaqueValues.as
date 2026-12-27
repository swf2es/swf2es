package
{
	import flash.display.*;
	import flash.events.Event;
	import flash.geom.Point;
	import flash.text.TextField;

	/** What opaqueBackground reads after each value, and what it leaves as it was. */
	public class OpaqueValues extends Sprite
	{
		private function square(size:Number):Sprite
		{
			var s:Sprite = new Sprite();
			s.graphics.beginFill(0xff0000);
			s.graphics.drawRect(0, 0, size, size);
			return s;
		}

		public function OpaqueValues()
		{
			var s:Sprite = square(10);
			trace("unset", s.opaqueBackground);
			for each (var value:* in [0x00ff00, 0xff00ff00, 0x1200ff00, -1, 1.9, 4294967296 + 255, Infinity, NaN, null, 0, undefined, true, false, null, "0x00ff00", "abc", "", {}])
			{
				s.opaqueBackground = value;
				trace(typeof value, value, s.opaqueBackground, typeof s.opaqueBackground);
			}

			for each (var o:DisplayObject in [new Shape(), new Bitmap(), new TextField(), new SimpleButton(), new MovieClip(), new Loader()])
			{
				o.opaqueBackground = 0xff;
				trace(o, o.opaqueBackground, o.cacheAsBitmap);
			}

			addEventListener(Event.ENTER_FRAME, onStage);
		}

		private function hits():void
		{
			// A small square in each corner of a box of 40 by 40, over one of 60 by 60.
			var below:Sprite = square(60);
			below.name = "below";
			addChild(below);
			var s:Sprite = new Sprite();
			s.name = "above";
			s.addChild(square(10)).name = "first";
			var last:Sprite = square(10);
			last.name = "last";
			last.x = last.y = 30;
			s.addChild(last);
			s.opaqueBackground = 0x00ff00;
			addChild(s);
			trace("bounds", s.getBounds(this), s.getRect(this), s.width, s.height);
			trace("in the box", s.hitTestPoint(20, 20), s.hitTestPoint(20, 20, true), s.hitTestPoint(5, 5, true));
			for each (var p:Point in [new Point(20, 20), new Point(5, 5)])
			{
				trace("under", p, getObjectsUnderPoint(p).map(function(o:DisplayObject, i:int, a:Array):String
						{
							return o.name;
						}));
			}
		}

		private function onStage(event:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, onStage);
			hits();
			trace("stage", stage.opaqueBackground);
			try
			{
				stage.opaqueBackground = 0xff;
			}
			catch (error:Error)
			{
				trace(error.errorID);
			}

			trace("stage", stage.opaqueBackground);
		}
	}
}
