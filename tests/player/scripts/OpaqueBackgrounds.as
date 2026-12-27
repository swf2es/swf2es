package
{
	import flash.display.*;
	import flash.events.Event;
	import flash.filters.*;
	import flash.geom.*;
	import flash.text.TextField;

	public class OpaqueBackgrounds extends Sprite
	{
		private static const GREEN:uint = 0x00ff00;

		private var count:int = 0;
		private var frame:int = 1;
		private var changed:Array = [];

		private function at(o:DisplayObject):void
		{
			o.x += (count % 10) * 40 + 10;
			o.y += int(count / 10) * 40 + 10;
			count++;
			addChild(o);
		}

		/** Two red squares, a quarter each of a box of 20 by 20. */
		private function checks(background:* = GREEN):Sprite
		{
			var s:Sprite = new Sprite();
			s.graphics.beginFill(0xff0000);
			s.graphics.drawRect(0, 0, 10, 10);
			s.graphics.drawRect(10, 10, 10, 10);
			s.graphics.endFill();
			s.opaqueBackground = background;
			return s;
		}

		private function within(o:DisplayObject):Sprite
		{
			var s:Sprite = new Sprite();
			s.addChild(o);
			return s;
		}

		/** White below, an object with a background, and a blue bar over it. */
		private function mixed():Sprite
		{
			var s:Sprite = new Sprite();
			s.graphics.beginFill(0xffffff);
			s.graphics.drawRect(-5, -5, 20, 30);
			s.graphics.endFill();
			s.addChild(checks());
			var bar:Sprite = new Sprite();
			bar.graphics.beginFill(0x0000ff);
			bar.graphics.drawRect(-5, 5, 30, 5);
			s.addChild(bar);
			return s;
		}

		private function disc(x:Number, y:Number, r:Number):Shape
		{
			var s:Shape = new Shape();
			s.graphics.beginFill(0);
			s.graphics.drawRect(x - r, y - r, 2 * r, 2 * r);
			return s;
		}

		public function OpaqueBackgrounds()
		{
			graphics.beginFill(0x8080c0);
			graphics.drawRect(0, 0, 400, 240);
			graphics.endFill();
			alone();
			blended();
			cut();
			spaced();
			changing();
			trace(count, "objects");
			addEventListener(Event.ENTER_FRAME, next);
		}

		/** Its alpha and colour, and those above it, are not the background's. */
		private function alone():void
		{
			at(checks());
			var s:Sprite = checks();
			s.alpha = 0.5;
			at(s);
			s = within(checks());
			s.transform.colorTransform = new ColorTransform(1, 0.5, 1, 1, 0, 0, 100);
			at(s);
			s = checks();
			s.alpha = 0;
			s = within(s);
			s.alpha = 0.5;
			at(s);
			s = checks();
			s.visible = false;
			at(s);
			s = checks();
			s.cacheAsBitmap = true;
			s.alpha = 0.5;
			at(s);
			s = checks();
			s.filters = [new GlowFilter(0xffff00, 1, 6, 6, 3)];
			s.alpha = 0.5;
			at(s);
			// Red and green change places in the filter.
			s = within(checks());
			s.filters = [new ColorMatrixFilter([0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0])];
			at(s);
			s = checks();
			var inner:Sprite = checks(0x0000ff);
			inner.x = 8;
			inner.scaleX = inner.scaleY = 0.6;
			s.addChild(inner);
			s.alpha = 0.5;
			at(s);
			s = new Sprite();
			s.opaqueBackground = GREEN;
			at(s);
		}

		/** Blended objects' backgrounds are below their layers. */
		private function blended():void
		{
			var s:Sprite;
			for each (var mode:String in ["add", "multiply", "invert", "layer"])
			{
				s = checks();
				s.blendMode = mode;
				s.alpha = mode == "layer" ? 0.5 : 1;
				at(s);
			}

			for each (mode in ["add", "layer"])
			{
				s = mixed();
				s.blendMode = mode;
				s.alpha = mode == "layer" ? 0.5 : 1;
				at(s);
			}

			s = mixed();
			s.blendMode = "add";
			s = within(s);
			s.blendMode = "layer";
			s.alpha = 0.5;
			at(s);
			s = mixed();
			s.getChildAt(0).cacheAsBitmap = true;
			s.blendMode = "add";
			at(s);
			s = mixed();
			s.getChildAt(0).filters = [new GlowFilter(0xffff00, 1, 4, 4, 2)];
			s.blendMode = "add";
			at(s);
			s = mixed();
			s.cacheAsBitmap = true;
			s.blendMode = "multiply";
			at(s);
		}

		/** What clips an object clips its background, whose box a scrollRect sets. */
		private function cut():void
		{
			var s:Sprite = checks();
			var mask:Shape = disc(10, 10, 7);
			mask.opaqueBackground = 0x0000ff;
			s.addChild(mask);
			s.mask = mask;
			at(s);
			s = mixed();
			s.blendMode = "add";
			mask = disc(10, 10, 7);
			s.addChild(mask);
			s.getChildAt(0).mask = mask;
			at(s);
			s = checks();
			s.scrollRect = new Rectangle(-5, -5, 28, 28);
			at(s);
			s = checks();
			s.scrollRect = new Rectangle(5, 5, 10, 10);
			at(s);
			s = within(checks());
			s.scrollRect = new Rectangle(5, 5, 28, 10);
			at(s);
			s = mixed();
			s.scrollRect = new Rectangle(0, 0, 15, 15);
			s.blendMode = "add";
			at(s);
			// A child's box is cut to its mask's.
			s = new Sprite();
			var child:Sprite = checks(null);
			mask = disc(7, 7, 5);
			s.addChild(child);
			s.addChild(mask);
			child.mask = mask;
			s.opaqueBackground = GREEN;
			at(s);
			s = checks();
			child = checks(null);
			child.scrollRect = new Rectangle(0, 0, 26, 5);
			s.addChild(child);
			at(s);
			s = checks();
			child = checks(null);
			child.x = 5;
			child.visible = false;
			s.addChild(child);
			at(s);
			s = checks();
			child = checks(null);
			child.scaleX = child.scaleY = 0.5;
			child.filters = [new GlowFilter(0x0000ff, 1, 8, 8, 2)];
			s.addChild(child);
			at(s);
		}

		/** Turned, and in three dimensions, where it reaches two pixels past the box. */
		private function spaced():void
		{
			var s:Sprite = checks();
			s.z = 0;
			s.alpha = 0.5;
			at(s);
			s = checks();
			s.z = 0;
			s.blendMode = "add";
			at(s);
			s = checks();
			s.z = 0;
			s.x = 0.5;
			s.y = 0.5;
			at(s);
			s = checks();
			s.z = 0;
			s = within(s);
			s.opaqueBackground = 0xffff00;
			at(s);
			s = checks();
			s.transform.matrix = new Matrix(0.8, 0.6, -0.6, 0.8, 6, -2);
			at(s);
			s = checks();
			s.transform.matrix = new Matrix(1, 0, 0.5, 1, -5, 0);
			at(s);
			s = checks();
			s.transform.matrix = new Matrix(0, 1, -1, 0, 20.9, 0.4);
			at(s);
			var line:Sprite = new Sprite();
			line.graphics.lineStyle(4, 0xff0000, 0, false, "normal", "none", "miter", 10);
			line.graphics.moveTo(0, 0);
			line.graphics.lineTo(12, 5);
			line.graphics.lineTo(0, 10);
			line.transform.matrix = new Matrix(0.8, 0.6, -0.6, 0.8, 6, 0);
			line.opaqueBackground = GREEN;
			at(line);
			var text:TextField = new TextField();
			text.width = 20;
			text.height = 15;
			text.opaqueBackground = GREEN;
			at(text);
			var bitmap:Bitmap = new Bitmap(new BitmapData(20, 15, true, 0x80ff0000));
			bitmap.opaqueBackground = GREEN;
			at(bitmap);
		}

		/** What `next` changes. */
		private function changing():void
		{
			for (var i:int = 0; i < 10; i++)
			{
				var s:Sprite = i == 2 ? checks(null) : checks();
				var child:Sprite = checks(null);
				child.scaleX = child.scaleY = 0.5;
				s.addChild(child);
				if (i == 6 || i == 7)
				{
					s = within(s);
					s.blendMode = i == 6 ? "add" : "normal";
					s.filters = i == 7 ? [new GlowFilter(0xffff00, 1, 4, 4, 2)] : [];
				}

				changed.push(s);
				at(s);
			}
		}

		private function next(event:Event):void
		{
			frame++;
			var s:Array = changed;
			if (frame == 2)
			{
				s[0].opaqueBackground = 0x0000ff;
				s[1].opaqueBackground = null;
				s[2].opaqueBackground = GREEN;
				s[3].getChildAt(0).x = 15;
				s[4].getChildAt(0).graphics.beginFill(0xffff00);
				s[4].getChildAt(0).graphics.drawRect(0, 40, 10, 10);
				s[5].getChildAt(0).rotation = 90;
				s[6].getChildAt(0).opaqueBackground = 0x0000ff;
				s[7].getChildAt(0).opaqueBackground = 0x0000ff;
				s[8].x += 0.9;
				s[8].y += 0.5;
				s[9].scaleX = 1.2;
			}
			else if (frame == 3)
			{
				s[0].opaqueBackground = GREEN;
				s[3].removeChildAt(0);
				s[4].getChildAt(0).graphics.clear();
				s[5].getChildAt(0).rotation = 0;
				s[6].getChildAt(0).opaqueBackground = null;
				s[7].getChildAt(0).opaqueBackground = null;
				s[8].getChildAt(0).scaleX = 1.2;
				s[9].blendMode = "add";
			}
		}
	}
}
