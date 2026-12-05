package
{
	import flash.display.*;

	// Blends stacked in clips drawn as layers for their blend mode alone,
	// most in layer mode, each cell over black and over white, which shows
	// each layer pixel's colour and alpha. The first object covers the left
	// of the cell, the second the right, overlapping it in the middle: adl
	// shows a pixel one object alone drew as the object is, but what is drawn
	// over it later reads it as the object's mode left it over nothing.
	public class BlendFreshStack extends Sprite
	{
		private function rect(g:Graphics, color:uint, alpha:Number, x:Number, y:Number, w:Number, h:Number):void
		{
			g.beginFill(color, alpha);
			g.drawRect(x, y, w, h);
			g.endFill();
		}

		public function BlendFreshStack()
		{
			// The clip's mode, then each object: mode, colour, alpha.
			var probes:Array = [
					["layer", [["invert", 0x2848a0, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 0.5], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["invert", 0x2848a0, 0.5]]],
					["layer", [["invert", 0xff0000, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x000000, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0xffffff, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["difference", 0xc08040, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["subtract", 0xc08040, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["hardlight", 0xc08040, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["multiply", 0xc08040, 1]]],
					["layer", [["subtract", 0x2848a0, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["erase", 0x2848a0, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["alpha", 0x2848a0, 0.5], ["invert", 0x2848a0, 1]]],
					["layer", [["difference", 0x2848a0, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["multiply", 0x2848a0, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["hardlight", 0x2848a0, 0.5], ["invert", 0x2848a0, 1]]],
					["layer", [["normal", 0x2848a0, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["erase", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["alpha", 0x2848a0, 0.5]]],
					["layer", [["invert", 0x2848a0, 1], ["add", 0xc08040, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["screen", 0xc08040, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["lighten", 0xc08040, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["darken", 0xc08040, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["overlay", 0xc08040, 1]]],
					["layer", [["subtract", 0x2848a0, 1], ["subtract", 0xc08040, 1]]],
					["layer", [["subtract", 0x2848a0, 1], ["difference", 0xc08040, 1]]],
					["layer", [["difference", 0x2848a0, 0.5], ["difference", 0xc08040, 1]]],
					["layer", [["subtract", 0x2848a0, 0.5], ["invert", 0x2848a0, 1]]],
					["layer", [["difference", 0xc08040, 1], ["subtract", 0x2848a0, 1]]],
					["layer", [["normal", 0x2848a0, 0.5], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 0.5], ["subtract", 0xc08040, 1]]],
					["layer", [["invert", 0x2848a0, 0.5], ["difference", 0xc08040, 1]]],
					["invert", [["invert", 0x2848a0, 1], ["invert", 0x2848a0, 1]]],
					["invert", [["invert", 0x2848a0, 0.5], ["invert", 0x2848a0, 1]]],
					["difference", [["invert", 0x2848a0, 1], ["subtract", 0xc08040, 1]]],
					["hardlight", [["subtract", 0x2848a0, 1], ["invert", 0x2848a0, 0.5]]],
				];
			var places:Array = [[4, 4, 20, 32], [14, 4, 20, 32], [4, 4, 32, 14]];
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
						var o:Array = probes[p][1][k];
						var s:Shape = new Shape();
						rect(s.graphics, o[1], o[2], places[k][0], places[k][1], places[k][2], places[k][3]);
						s.blendMode = o[0];
						layer.addChild(s);
					}
				}
			}
			trace("drawn");
		}
	}
}
