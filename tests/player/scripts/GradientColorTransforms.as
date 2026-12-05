package
{
	import flash.display.*;
	import flash.filters.*;
	import flash.geom.*;

	// Gradients under colour transforms that take a stop past 0 or 255,
	// against adl: Flash transforms the stops, clamped, and spans the ramp
	// between them, where transforming each pixel of the ramp would clamp a
	// run of it flat. Alpha and colour offsets on linear fills, a radial fill
	// and a gradient line; an ancestor's transform; cacheAsBitmap; and as
	// alpha masks, where a mask's own alpha offset of -128 drew nothing in
	// swf2es. A filtered shape's transform applies to what the filters made,
	// pixel by pixel, in adl too; a transform that clamps no stop is drawn as
	// any other.
	public class GradientColorTransforms extends Sprite
	{
		public function GradientColorTransforms()
		{
			shown(0, linear([1, 0]), null);
			shown(1, linear([1, 0]), ct(1, -128));
			shown(2, linear([1, 0]), ct(1, 64));
			shown(3, linear([1, 0]), ct(2, -128));
			// A brightness tint: red offsets past either end.
			shown(4, linear([1, 1], [0x000000, 0xff0000]), ct(1, 0, -128));
			shown(5, linear([1, 1], [0x000000, 0xff0000]), ct(1, 0, 128, 64));

			// cacheAsBitmap, and an ancestor's transform.
			var g:Shape = linear([1, 0]);
			g.cacheAsBitmap = true;
			shown(6, g, ct(1, -128));
			const p:Sprite = new Sprite();
			p.addChild(linear([1, 0]));
			shown(7, p, ct(1, -128));

			// A radial fill.
			const box:Matrix = new Matrix();
			box.createGradientBox(128, 36, 0, 0, 0);
			g = new Shape();
			g.graphics.beginGradientFill(GradientType.RADIAL, [0xff0000, 0x0000ff], [1, 1], [0, 255], box);
			g.graphics.drawRect(0, 0, 128, 36);
			g.graphics.endFill();
			shown(8, g, ct(1, 0, -128));

			// A gradient line, without caps, whose round ends sample the ramp a step from adl's.
			g = new Shape();
			g.graphics.lineStyle(10, 0, 1, false, LineScaleMode.NORMAL, CapsStyle.NONE);
			g.graphics.lineGradientStyle(GradientType.LINEAR, [0x0000ff, 0x0000ff], [1, 0], [0, 255], box);
			g.graphics.moveTo(5, 18);
			g.graphics.lineTo(123, 18);
			shown(9, g, ct(1, -128));

			// A filtered shape.
			g = linear([1, 0]);
			g.filters = [new GlowFilter(0x00aa00, 1, 4, 4, 1, 1)];
			shown(10, g, ct(1, -128));

			// Half alpha, which clamps nothing.
			shown(11, linear([1, 0]), ct(0.5, 0));

			// As alpha masks.
			masked(12, ct(1, -128));
			masked(13, ct(1, 64));
			masked(14, ct(2, -128));
			masked(15, ct(0.5, -32));
			trace("drawn");
		}

		private function cell(i:int):Sprite
		{
			const s:Sprite = new Sprite();
			s.x = 5 + (i % 4) * 140;
			s.y = 5 + int(i / 4) * 45;
			addChild(s);
			return s;
		}

		private function linear(alphas:Array, colors:Array = null):Shape
		{
			const g:Shape = new Shape();
			const box:Matrix = new Matrix();
			box.createGradientBox(128, 36, 0, 0, 0);
			g.graphics.beginGradientFill(GradientType.LINEAR, colors ? colors : [0x0000ff, 0x0000ff], alphas, [0, 255], box);
			g.graphics.drawRect(0, 0, 128, 36);
			g.graphics.endFill();
			return g;
		}

		private function ct(am:Number, ao:Number, ro:Number = 0, go:Number = 0):ColorTransform
		{
			return new ColorTransform(1, 1, 1, am, ro, go, 0, ao);
		}

		private function shown(i:int, g:DisplayObject, t:ColorTransform):void
		{
			if (t)
			{
				g.transform.colorTransform = t;
			}
			cell(i).addChild(g);
		}

		private function masked(i:int, t:ColorTransform):void
		{
			const c:Sprite = cell(i);
			const m:Shape = linear([1, 0]);
			m.transform.colorTransform = t;
			m.cacheAsBitmap = true;
			c.addChild(m);
			const o:Sprite = new Sprite();
			o.graphics.beginFill(0xff0000);
			o.graphics.drawRect(0, 0, 128, 36);
			o.graphics.endFill();
			o.cacheAsBitmap = true;
			c.addChild(o);
			o.mask = m;
		}
	}
}
