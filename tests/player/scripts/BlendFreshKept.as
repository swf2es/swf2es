package
{
	import flash.display.*;
	import flash.events.*;
	import flash.filters.*;

	// Objects drawn over a pixel one object alone drew as it is in a clip
	// drawn as a layer for its blend mode alone, each cell over black and
	// over white: filtered children, whose filters' output Flash draws again
	// on later frames, or, drawn again each frame, filters again, and
	// blended children kept as bitmaps of several fills. adl reads such a
	// pixel, under each, as the first object's mode left it over nothing.
	public class BlendFreshKept extends Sprite
	{
		// The shapes of "redrawn" cells, drawn again the same each frame.
		private var _redrawn:Array = [];

		private function rect(g:Graphics, color:uint, alpha:Number, x:Number, y:Number, w:Number, h:Number):void
		{
			g.beginFill(color, alpha);
			g.drawRect(x, y, w, h);
			g.endFill();
		}

		// mode, colour, alpha, kind: a shape; "glow", "glow6" or "blur", a
		// filtered clip of one, "redrawn" a blurred one drawn again each
		// frame; "group", a clip kept as a bitmap of two fills, "split" of
		// two that leave a gap between them; "frac", a shape placed between
		// pixels; "turn", one turned.
		private function object(o:Array, place:Array):DisplayObject
		{
			var kind:String = o[3];
			var w:Number = place[2];
			var h:Number = place[3];
			var s:Shape = new Shape();
			var d:DisplayObject = s;
			switch (kind)
			{
				case "turn":
					rect(s.graphics, o[1], o[2], -w / 2, -h / 2, w, h);
					s.x = place[0] + w / 2;
					s.y = place[1] + h / 2;
					s.rotation = 20;
					break;
				case "frac":
					rect(s.graphics, o[1], o[2], 0, 0, w, h);
					s.x = place[0] + 0.4;
					s.y = place[1] + 0.3;
					break;
				case "group":
				case "split":
					var gap:Number = kind == "split" ? 6 : 0;
					rect(s.graphics, o[1], o[2], place[0], place[1], w, h / 2 - gap);
					rect(s.graphics, 0x40a060, o[2], place[0], place[1] + h / 2 + gap, w, h / 2 - gap);
					var group:Sprite = new Sprite();
					group.addChild(s);
					group.cacheAsBitmap = true;
					d = group;
					break;
				case "glow":
				case "glow6":
				case "blur":
				case "redrawn":
					rect(s.graphics, o[1], o[2], place[0], place[1], w, h);
					if (kind == "redrawn")
					{
						_redrawn.push([s, o, place]);
					}
					var filtered:Sprite = new Sprite();
					filtered.addChild(s);
					var glow:Number = kind == "glow6" ? 6 : 4;
					filtered.filters = kind == "blur" || kind == "redrawn" ? [new BlurFilter(4, 4)] : [new GlowFilter(0x60c0e0, 1, glow, glow, 2)];
					d = filtered;
					break;
				default:
					rect(s.graphics, o[1], o[2], place[0], place[1], w, h);
			}
			d.blendMode = o[0];
			return d;
		}

		public function BlendFreshKept()
		{
			// The clip's mode, then each object: mode, colour, alpha, kind.
			var probes:Array = [
					["layer", [["invert", 0x2848a0, 1, ""], ["normal", 0xc08040, 1, "blur"]]],
					["layer", [["subtract", 0x2848a0, 1, ""], ["normal", 0xc08040, 1, "blur"]]],
					["layer", [["erase", 0x2848a0, 1, ""], ["normal", 0xc08040, 1, "blur"]]],
					["layer", [["alpha", 0x2848a0, 0.5, ""], ["normal", 0xc08040, 1, "blur"]]],
					["layer", [["invert", 0x2848a0, 1, ""], ["invert", 0xc08040, 1, "blur"]]],
					["layer", [["invert", 0x2848a0, 1, ""], ["screen", 0xc08040, 1, "blur"]]],
					["layer", [["invert", 0x2848a0, 1, ""], ["normal", 0xc08040, 0.5, "blur"]]],
					["layer", [["invert", 0x2848a0, 1, ""], ["add", 0xc08040, 1, "group"]]],
					["layer", [["invert", 0x2848a0, 1, ""], ["multiply", 0xc08040, 1, "group"]]],
					["layer", [["subtract", 0x2848a0, 1, ""], ["screen", 0xc08040, 1, "group"]]],
					["layer", [["erase", 0x2848a0, 1, ""], ["add", 0xc08040, 1, "blur"]]],
					["invert", [["invert", 0x2848a0, 1, ""], ["normal", 0xc08040, 1, "blur"]]],
					["layer", [["invert", 0x2848a0, 1, ""], ["difference", 0xc08040, 1, "blur"]]],
					["layer", [["alpha", 0x2848a0, 0.5, ""], ["hardlight", 0xc08040, 1, "group"]]],
					["layer", [["invert", 0x2848a0, 1, ""], ["normal", 0xc08040, 1, "redrawn"]]],
					["layer", [["subtract", 0x2848a0, 1, ""], ["screen", 0xc08040, 1, "redrawn"]]],
					["layer", [["erase", 0x2848a0, 1, ""], ["invert", 0xc08040, 1, "redrawn"]]],
				];
			var places:Array = [[4, 4, 20, 32], [14, 4, 20, 32]];
			for (var g:int = 0; g < 2; g++)
			{
				for (var p:int = 0; p < probes.length; p++)
				{
					var x:Number = (p % 7) * 40;
					var y:Number = (int(p / 7) * 2 + g) * 40;
					rect(graphics, g ? 0xffffff : 0x000000, 1, x, y, 40, 40);
					var layer:Sprite = new Sprite();
					layer.blendMode = probes[p][0];
					layer.x = x;
					layer.y = y;
					addChild(layer);
					for (var k:int = 0; k < probes[p][1].length; k++)
					{
						layer.addChild(object(probes[p][1][k], places[k]));
					}
				}
			}
			addEventListener(Event.ENTER_FRAME, redraw);
			trace("drawn");
		}

		private function redraw(e:Event):void
		{
			for (var i:int = 0; i < _redrawn.length; i++)
			{
				var r:Array = _redrawn[i];
				r[0].graphics.clear();
				rect(r[0].graphics, r[1][1], r[1][2], r[2][0], r[2][1], r[2][2], r[2][3]);
			}
		}
	}
}
