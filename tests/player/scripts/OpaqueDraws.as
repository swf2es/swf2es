package
{
	import flash.display.*;
	import flash.events.Event;
	import flash.filters.*;
	import flash.geom.*;
	import flash.text.TextField;

	/** Objects with opaque backgrounds drawn into bitmaps. */
	public class OpaqueDraws extends Sprite
	{
		private var count:int = 0;
		private var scrolled:Array = [];

		private function checks(background:* = 0x00ff00):Sprite
		{
			var s:Sprite = new Sprite();
			s.graphics.beginFill(0xff0000);
			s.graphics.drawRect(0, 0, 10, 10);
			s.graphics.drawRect(10, 10, 10, 10);
			s.graphics.endFill();
			s.opaqueBackground = background;
			return s;
		}

		/** A box alone. */
		private function blank():Sprite
		{
			var s:Sprite = new Sprite();
			s.graphics.beginFill(0, 0);
			s.graphics.drawRect(0, 0, 20, 20);
			s.opaqueBackground = 0x00ff00;
			return s;
		}

		private function within(o:DisplayObject):Sprite
		{
			var s:Sprite = new Sprite();
			s.addChild(o);
			return s;
		}

		private function draw(o:IBitmapDrawable, m:Matrix = null, c:ColorTransform = null, mode:String = null, clip:Rectangle = null):void
		{
			var data:BitmapData = new BitmapData(36, 36, true, 0x80808080);
			data.draw(o, m || new Matrix(1, 0, 0, 1, 8, 8), c, mode, clip);
			var b:Bitmap = new Bitmap(data);
			b.x = (count % 10) * 40 + 2;
			b.y = int(count / 10) * 40 + 2;
			count++;
			addChild(b);
		}

		public function OpaqueDraws()
		{
			graphics.beginFill(0xffffff);
			graphics.drawRect(0, 0, 400, 200);
			graphics.endFill();
			var half:ColorTransform = new ColorTransform(1, 1, 1, 0.5);
			// The draw's colours and mode are not the background's.
			draw(checks());
			draw(checks(), null, half);
			draw(checks(), null, new ColorTransform(1, 0.5, 1, 1, 0, 0, 100));
			for each (var mode:String in ["add", "multiply", "erase", "layer"])
			{
				draw(checks(), null, null, mode);
			}

			draw(checks(), null, null, null, new Rectangle(13, 13, 10, 10));
			draw(within(checks()), null, half, "add");
			draw(checks(), null, half, null, new Rectangle(13, 13, 10, 10));

			// The matrix' place is taken down to a quarter pixel, a child's to the nearest.
			for each (var x:Number in [0.4, 0.6, 0.9, 1])
			{
				draw(blank(), new Matrix(1, 0, 0, 1, 8 + x, 8 + x));
				var s:Sprite = blank();
				s.x = s.y = x;
				draw(within(s));
			}

			draw(checks(), new Matrix(1.3, 0, 0, 1.1, 5, 5));
			draw(checks(), new Matrix(0.8, 0.6, -0.6, 0.8, 16, 6));

			// Its own alpha and mode, and those of what it holds.
			s = checks();
			s.alpha = 0.5;
			draw(s);
			s = checks();
			s.alpha = 0.5;
			draw(within(s));
			s = checks();
			s.blendMode = "add";
			draw(within(s));
			s = checks();
			s.filters = [new GlowFilter(0xffff00, 1, 6, 6, 3)];
			draw(s);
			s = checks();
			s.filters = [new BlurFilter(0, 0)];
			draw(s, null, half);
			s = checks();
			s.cacheAsBitmap = true;
			draw(s, null, half);
			s = checks();
			s.visible = false;
			draw(s);
			var hole:Sprite = new Sprite();
			hole.graphics.beginFill(0);
			hole.graphics.drawRect(5, 5, 10, 10);
			s = checks();
			s.addChild(hole);
			s.mask = hole;
			draw(s);
			var text:TextField = new TextField();
			text.width = 20;
			text.height = 15;
			text.opaqueBackground = 0x00ff00;
			draw(text);
			// A path not painted counts.
			s = checks();
			s.graphics.moveTo(20, 20);
			s.graphics.lineTo(25, 25);
			draw(s);

			var b:Bitmap = new Bitmap(new BitmapData(20, 20, true, 0x80ff0000));
			b.opaqueBackground = 0x00ff00;
			draw(b);
			draw(b, null, half);
			draw(b, null, null, "multiply");
			draw(b, new Matrix(1.3, 0, 0, 1.3, 5, 5), null, null, new Rectangle(8, 8, 10, 10));
			draw(within(b), null, half);

			for each (var r:Rectangle in [new Rectangle(5, 5, 25, 20), new Rectangle(-3, -3, 26, 26), new Rectangle(5, 5, 10, 10)])
			{
				s = checks();
				s.scrollRect = r;
				s.x = -100;
				scrolled.push(s);
				addChild(s);
			}

			addEventListener(Event.ENTER_FRAME, next);
		}

		/** Their scrollRects, which the stage's render took. */
		private function next(event:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, next);
			for each (var s:Sprite in scrolled)
			{
				draw(s);
			}

			trace(count, "draws");
		}
	}
}
