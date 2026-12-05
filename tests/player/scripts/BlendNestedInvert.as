package
{
	import flash.display.*;
	import flash.filters.DropShadowFilter;
	import flash.geom.Rectangle;

	// Blends inside clips drawn as layers, whose pixels are clear but for
	// what the clip draws: adl draws a square blended over a layer's pixel
	// nothing drew as it is, in any mode, but blends it over one drawn and
	// erased, and over a filter's or a cached bitmap's clear pixels, by its
	// mode's formula. The top eight rows hold each layer over black and over
	// white, which shows each layer pixel's colour and alpha: a square in a
	// mode half over a sibling, half over nothing; or over a sibling half
	// erased; or in a filtered, cached, scrolled or masked clip, or one
	// drawn into a clear bitmap. The rows below nest an inverted square in
	// clips of other modes, and in inverted clips, over coloured bands.
	public class BlendNestedInvert extends Sprite
	{
		private function rect(g:Graphics, color:uint, alpha:Number, x:Number, y:Number, w:Number, h:Number):void
		{
			g.beginFill(color, alpha);
			g.drawRect(x, y, w, h);
			g.endFill();
		}

		private function square(mode:String, color:uint, alpha:Number):Shape
		{
			var s:Shape = new Shape();
			rect(s.graphics, color, alpha, 8, 8, 24, 24);
			s.blendMode = mode;
			return s;
		}

		private function clip(parent:DisplayObjectContainer, mode:String, x:Number, y:Number):Sprite
		{
			var s:Sprite = new Sprite();
			s.blendMode = mode;
			s.x = x;
			s.y = y;
			parent.addChild(s);
			return s;
		}

		public function BlendNestedInvert()
		{
			// Mode, square's colour and alpha, sibling's alpha (0 for none), and the clip: in layer
			// mode (the default), erased, filtered, both in layer mode and filtered, cached, scrolled,
			// masked, or drawn into a bitmap.
			var probes:Array = [
					["invert", 0x2848a0, 1, 1],
					["invert", 0xffffff, 1, 0.5],
					["invert", 0x2848a0, 0.5, 1],
					["invert", 0x2848a0, 0.5, 0.5],
					["invert", 0x2848a0, 1, 0],
					["alpha", 0x2848a0, 0.5, 1],
					["erase", 0x2848a0, 0.5, 1],
					["invert", 0x2848a0, 1, 0.02],
					["erase", 0x2848a0, 1, 0.02],
					["alpha", 0x2848a0, 1, 0.02],
					["subtract", 0x2848a0, 1, 1],
					["subtract", 0x2848a0, 0.5, 0.5],
					["erase", 0x2848a0, 1, 0.5],
					["hardlight", 0x2848a0, 0.5, 0.5],
					["invert", 0x2848a0, 1, 1, "erased"],
					["subtract", 0x2848a0, 1, 1, "erased"],
					["invert", 0x2848a0, 1, 1, "filtered"],
					["subtract", 0x2848a0, 1, 1, "filtered"],
					["erase", 0x2848a0, 1, 1, "erased"],
					["alpha", 0x2848a0, 0.5, 1, "erased"],
					["invert", 0x2848a0, 1, 1, "layer filtered"],
					["invert", 0x2848a0, 1, 1, "cached"],
					["erase", 0x2848a0, 1, 1, "cached"],
					["invert", 0x2848a0, 1, 1, "scrolled"],
					["invert", 0x2848a0, 1, 1, "masked"],
					["invert", 0x2848a0, 1, 1, "drawn"],
					["erase", 0x2848a0, 1, 1, "drawn"],
				];
			for (var g:int = 0; g < 2; g++)
			{
				for (var p:int = 0; p < probes.length; p++)
				{
					var x:Number = (p % 7) * 40;
					var y:Number = (int(p / 7) * 2 + g) * 40;
					rect(graphics, g ? 0xffffff : 0x000000, 1, x, y, 40, 40);
					var kind:String = probes[p].length > 4 ? probes[p][4] : "layer";
					var holder:Sprite = kind == "drawn" ? new Sprite() : this;
					var layer:Sprite = clip(holder, kind == "filtered" ? "normal" : "layer", x, y);
					layer.cacheAsBitmap = kind == "cached";
					if (kind == "scrolled")
					{
						layer.scrollRect = new Rectangle(0, 0, 40, 40);
					}
					if (kind == "masked")
					{
						var mask:Shape = new Shape();
						rect(mask.graphics, 0, 1, x, y, 40, 40);
						addChild(mask);
						layer.mask = mask;
					}
					if (kind == "filtered" || kind == "layer filtered")
					{
						layer.filters = [new DropShadowFilter(100, 45, 0, 0, 2, 2)];
					}
					if (kind == "erased")
					{
						rect(layer.graphics, 0x336699, 1, 4, 4, 32, 32);
						var eraser:Shape = new Shape();
						rect(eraser.graphics, 0, 1, 20, 4, 16, 32);
						eraser.blendMode = "erase";
						layer.addChild(eraser);
					}
					else if (probes[p][3] > 0)
					{
						rect(layer.graphics, 0x336699, probes[p][3], 4, 4, 16, 32);
					}
					layer.addChild(square(probes[p][0], probes[p][1], probes[p][2]));
					if (kind == "drawn")
					{
						// Drawn into a clear bitmap, shown over the ground.
						layer.x = layer.y = 0;
						var pixels:BitmapData = new BitmapData(40, 40, true, 0);
						pixels.draw(holder);
						var shown:Bitmap = new Bitmap(pixels);
						shown.x = x;
						shown.y = y;
						addChild(shown);
					}
				}
			}

			var top:Number = int((probes.length + 6) / 7) * 80;
			var colors:Array = [0xe05030, 0x30a050, 0x3050e0, 0xf0d040, 0x202020, 0xd0d0d0, 0x8040a0];
			for (var b:int = 0; b < 28; b++)
			{
				rect(graphics, colors[b % colors.length], 1, b * 10, top, 10, 80);
			}

			// The outer clip's mode, then the modes of the clips between it and the square,
			// and the square's alpha.
			var nests:Array = [
					["invert", [], 1],
					["layer", [], 1],
					["add", [], 1],
					["difference", [], 1],
					["multiply", [], 1],
					["invert", [], 0.5],
					["invert", ["invert"], 1],
					["layer", ["invert"], 1],
					["invert", ["layer"], 1],
					["normal", ["invert"], 1],
					["screen", [], 1],
					["subtract", [], 1],
					["hardlight", [], 1],
					["overlay", [], 1],
				];
			for (var n:int = 0; n < nests.length; n++)
			{
				var outer:Sprite = clip(this, nests[n][0], (n % 7) * 40, top + int(n / 7) * 40);
				var parent:Sprite = outer;
				for (var i:int = 0; i < nests[n][1].length; i++)
				{
					parent = clip(parent, nests[n][1][i], 0, 0);
				}
				parent.addChild(square("invert", 0x2848a0, nests[n][2]));
			}
			trace("drawn");
		}
	}
}
