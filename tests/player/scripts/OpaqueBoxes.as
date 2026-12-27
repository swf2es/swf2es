package
{
	import flash.display.*;
	import flash.filters.*;
	import flash.geom.*;
	import flash.text.TextField;

	/** The boxes opaque backgrounds fill, of objects that draw nothing, upright. */
	public class OpaqueBoxes extends Sprite
	{
		private var count:int = 0;

		private function at(o:DisplayObject):void
		{
			o.x += (count % 20) * 20 + 5;
			o.y += int(count / 20) * 20 + 5;
			count++;
			addChild(o);
			o.opaqueBackground = 0x00ff00;
		}

		private function rect(x0:Number, x1:Number, to:* = null):*
		{
			var s:* = to || new Sprite();
			s.graphics.beginFill(0, 0);
			s.graphics.drawRect(x0, 0, x1 - x0, 10);
			s.graphics.endFill();
			return s;
		}

		private function line(width:Number, scale:String = "normal", caps:String = "round", joints:String = "round", limit:Number = 3):Sprite
		{
			var s:Sprite = new Sprite();
			s.graphics.lineStyle(width, 0, 0, false, scale, caps, joints, limit);
			s.graphics.moveTo(0, 0);
			s.graphics.lineTo(5, 2);
			s.graphics.lineTo(0, 4);
			return s;
		}

		/** Two lines that meet at `degrees`, or a square outlined where 0. */
		private function corner(degrees:Number, limit:Number, to:*):*
		{
			var a:Number = degrees * Math.PI / 180;
			to.graphics.lineStyle(5, 0, 0, false, "normal", "none", "miter", limit);
			if (degrees == 0)
			{
				to.graphics.drawRect(0, 0, 6, 6);
			}
			else
			{
				to.graphics.moveTo(6, 0);
				to.graphics.lineTo(0, 0);
				to.graphics.lineTo(6 * Math.cos(a), 6 * Math.sin(a));
			}

			return to;
		}

		private function within(...children):Sprite
		{
			var s:Sprite = new Sprite();
			for each (var o:DisplayObject in children)
			{
				s.addChild(o);
			}

			return s;
		}

		public function OpaqueBoxes()
		{
			graphics.beginFill(0xffffff);
			graphics.drawRect(0, 0, 400, 280);
			graphics.endFill();
			parts();
			lines();
			held();
			trace(count, "objects");
		}

		/** Moved, widened and scaled by parts of a pixel. */
		private function parts():void
		{
			var i:int;
			var s:DisplayObject;
			for (i = 0; i < 20; i++)
			{
				s = rect(0, 10);
				s.x = i / 20;
				at(s);
			}

			for (i = 0; i < 20; i++)
			{
				at(i < 10 ? rect(i / 10, 10) : rect(0, 9 + i / 10));
			}

			for (i = 0; i < 20; i++)
			{
				s = i < 10 ? rect(0, 1) : rect(-1, 0);
				s.scaleX = i < 10 ? 10 + i / 10 : 2 + i / 40;
				at(s);
			}

			for (i = 0; i < 20; i++)
			{
				at(i < 10 ? rect(i / 10, 10, new Shape()) : rect(0, 9 + i / 10, new Shape()));
			}

			// Each place rounded in its parent's.
			for (i = 0; i < 20; i++)
			{
				s = rect(0, 10);
				s.x = i / 40;
				s = within(s);
				s.x = i / 40;
				at(within(s));
			}

			for (i = 0; i < 20; i++)
			{
				var text:TextField = new TextField();
				text.width = i < 10 ? 8 + i / 10 : 8;
				text.height = 8;
				text.x = i < 10 ? 0 : i / 20;
				at(text);
			}
		}

		private function lines():void
		{
			var i:int;
			var s:Sprite;
			for (i = 0; i < 20; i++)
			{
				at(line(i / 5));
			}

			for (i = 0; i < 10; i++)
			{
				at(line(2, "normal", "none", "miter", 1 + i / 3));
			}

			for (i = 0; i < 10; i++)
			{
				s = line(i / 2, ["normal", "horizontal", "vertical"][i % 3]);
				s.scaleX = i < 5 ? 1.5 : 1;
				s.scaleY = i < 5 ? 1 : 2;
				at(s);
			}

			for (i = 0; i < 20; i++)
			{
				at(corner([0, 45, 60, 75, 110][i % 5], i % 10 < 5 ? 10 : 1.8, i < 10 ? new Sprite() : new Shape()));
			}

			at(line(3, "none", "square"));
			at(line(3, "normal", "round", "bevel"));
			s = new Sprite();
			s.graphics.lineStyle(4, 0, 0);
			s.graphics.lineTo(4, 0);
			s.graphics.lineStyle(1, 0, 0);
			s.graphics.moveTo(0, 6);
			s.graphics.lineTo(6, 6);
			at(s);
			s = new Sprite();
			s.graphics.beginFill(0, 0);
			s.graphics.moveTo(0, 6);
			s.graphics.curveTo(5, -6, 10, 6);
			at(s);
			s = rect(0, 5);
			s.graphics.moveTo(10, 10);
			at(s);
		}

		/** What an object holds. */
		private function held():void
		{
			for each (var f:BitmapFilter in [
						new GlowFilter(0, 0, 6, 6, 1),
						new GlowFilter(0, 0, 6, 6, 1, 2),
						new BlurFilter(6, 2),
						new DropShadowFilter(4, 45, 0, 0, 4, 4),
						new DropShadowFilter(4, 0, 0, 0, 0, 0),
						new GlowFilter(0, 0, 6, 6, 1, 1, true),
						new ColorMatrixFilter()])
			{
				var s:Sprite = rect(0, 5);
				s.filters = [f];
				s.scaleY = 0.5;
				at(within(s));
			}

			at(within(rect(0, 5), new Sprite(), new Bitmap()));
			var moved:Bitmap = new Bitmap();
			moved.x = 10;
			at(within(rect(0, 5), moved));
			s = rect(0, 5);
			s.x = 5;
			s.scaleX = 0;
			at(within(rect(0, 4), s));
			s = rect(0, 5);
			s.x = 5;
			s.visible = false;
			at(within(rect(0, 4), s));
			s = rect(0, 5);
			s.rotation = 45;
			s.x = 5;
			at(within(s));
			s = rect(0, 5);
			s.scrollRect = new Rectangle(2, 2, 10, 5);
			at(within(s));
			s = rect(0, 10);
			var mask:Sprite = rect(2, 6);
			var both:Sprite = within(s, mask);
			s.mask = mask;
			at(both);
			s = rect(0, 10);
			mask = new Sprite();
			both = within(s, mask, rect(0, 4));
			s.mask = mask;
			at(both);
			s = rect(0, 10);
			mask = rect(2, 6);
			s.addChild(mask);
			s.mask = mask;
			at(within(s));
		}
	}
}
