package
{
	import flash.display.*;
	import flash.filters.*;
	import flash.geom.*;

	// Inner glows over partly transparent pixels, against adl: kept with the
	// object, the glow takes the object's straight colour's place by the
	// glow's own alpha and leaves the object's alpha as it was, so that a
	// full glow over a half-transparent square is the glow's colour alone at
	// half alpha, with none of the square's red. Half and quarter
	// transparent squares, strengths 1, 2 and 4, a glow at half alpha,
	// knocked out, an inner shadow; an opaque square under a half-transparent
	// alpha mask, which masks before the glow; a half-transparent square
	// under masks by shape and by alpha. Each drawn over white, then over
	// black below it; then applyFilter's pixels across a square's edge, where
	// a glow's alpha times its blur rounds, inner or outer.
	public class InnerGlowTransparent extends Sprite
	{
		public function InnerGlowTransparent()
		{
			for (var i:int = 0; i < 17; i++)
			{
				build(i, false);
				build(i, true);
			}

			probe("half", 0x80ff0000, glow());
			probe("half strength 2", 0x80ff0000, glow(2));
			probe("half strength 4", 0x80ff0000, glow(4));
			probe("half strength 2 alpha 0.5", 0x80ff0000, glow(2, false, 0.5));
			probe("half knockout", 0x80ff0000, glow(2, true));
			probe("quarter strength 2", 0x40ff0000, glow(2));
			probe("opaque strength 2", 0xffff0000, glow(2));
			// The alpha's product rounds, for any glow.
			probe("opaque alpha 0.3", 0xffff0000, glow(1, false, 0.3));
			probe("half strength 2 alpha 0.9", 0x80ff0000, glow(2, false, 0.9));
			probe("outer knockout alpha 0.3", 0xffff0000, new GlowFilter(0x00ff00, 0.3, 8, 8, 1, 1, false, true));
			probe("outer knockout strength 2 alpha 0.7", 0xffff0000, new GlowFilter(0x00ff00, 0.7, 8, 8, 2, 1, false, true));
		}

		private function rect(g:Graphics, color:uint, x:Number, y:Number, w:Number, h:Number, alpha:Number = 1):void
		{
			g.beginFill(color, alpha);
			g.drawRect(x, y, w, h);
			g.endFill();
		}

		private function cell(i:int, dark:Boolean):Sprite
		{
			const s:Sprite = new Sprite();
			s.x = (i % 10) * 70;
			s.y = (dark ? 70 : 0) + int(i / 10) * 140;
			if (dark)
			{
				rect(s.graphics, 0x000000, 0, 0, 70, 70);
			}
			addChild(s);
			return s;
		}

		private function square(alpha:Number, f:BitmapFilter):Sprite
		{
			const s:Sprite = new Sprite();
			rect(s.graphics, 0xff0000, 0, 0, 40, 40, alpha);
			s.x = 15;
			s.y = 15;
			if (f)
			{
				s.filters = [f];
			}
			return s;
		}

		private function cover(alpha:Number, cached:Boolean):Shape
		{
			const m:Shape = new Shape();
			rect(m.graphics, 0x0000ff, 5, 5, 60, 60, alpha);
			m.cacheAsBitmap = cached;
			return m;
		}

		private function glow(strength:Number = 1, knockout:Boolean = false, alpha:Number = 1):GlowFilter
		{
			return new GlowFilter(0x00aa00, alpha, 8, 8, strength, 1, true, knockout);
		}

		private function masked(c:Sprite, o:Sprite, m:Shape):void
		{
			c.addChild(m);
			c.addChild(o);
			o.mask = m;
		}

		private function cached(o:Sprite):Sprite
		{
			o.cacheAsBitmap = true;
			return o;
		}

		private function build(i:int, dark:Boolean):void
		{
			const c:Sprite = cell(i, dark);
			var o:Sprite;
			switch (i)
			{
				case 0:
					c.addChild(square(0.5, glow()));
					break;
				case 1:
					c.addChild(square(0.5, glow(2)));
					break;
				case 2:
					c.addChild(square(0.5, glow(1, true)));
					break;
				case 3:
					c.addChild(square(0.5, glow(2, true)));
					break;
				case 4:
					c.addChild(square(0.5, glow(4)));
					break;
				case 5:
					c.addChild(square(0.25, glow(2)));
					break;
				case 6:
					c.addChild(square(0.5, glow(2, false, 0.5)));
					break;
				case 7:
					c.addChild(square(0.5, new DropShadowFilter(6, 45, 0x00aa00, 1, 8, 8, 2, 1, true)));
					break;
				case 8:
					c.addChild(square(1, glow(2)));
					break;
				// An opaque square under a half-transparent alpha mask: glows of strength 2 and 1,
				// knocked out, none.
				case 9:
					masked(c, cached(square(1, glow(2))), cover(0.5, true));
					break;
				case 10:
					masked(c, cached(square(1, glow())), cover(0.5, true));
					break;
				case 11:
					masked(c, cached(square(1, glow(2, true))), cover(0.5, true));
					break;
				case 12:
					masked(c, cached(square(1, null)), cover(0.5, true));
					break;
				// A half-transparent square under a mask by shape, then by alpha.
				case 13:
					masked(c, square(0.5, glow(2)), cover(1, false));
					break;
				case 14:
					masked(c, cached(square(0.5, glow(2))), cover(1, true));
					break;
				// An opaque square at half alpha, which applies after the glow.
				case 15:
					o = square(1, glow(2));
					o.alpha = 0.5;
					c.addChild(o);
					break;
				// An opaque square under an opaque mask by shape.
				case 16:
					masked(c, square(1, glow(2)), cover(1, false));
					break;
			}
		}

		private function probe(label:String, color:uint, f:BitmapFilter):void
		{
			const src:BitmapData = new BitmapData(40, 40, true, 0);
			src.fillRect(new Rectangle(10, 10, 20, 20), color);
			const dst:BitmapData = new BitmapData(40, 40, true, 0);
			dst.applyFilter(src, src.rect, new Point(), f);
			const row:Array = [];
			for (var x:int = 2; x <= 20; x++)
			{
				row.push(dst.getPixel32(x, 20).toString(16));
			}
			trace(label, row.join(" "));
		}
	}
}
