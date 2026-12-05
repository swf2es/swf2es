package
{
	import flash.display.*;

	// Blends stacked in clips drawn as layers for their blend mode alone, as
	// BlendFreshStack, where the player cannot tell how what is below reads: a
	// normal shape over a pixel drawn as it is, and a blend over two objects
	// that meet, a third object covering the top of the cell across both.
	public class BlendFreshStackGap extends Sprite
	{
		private function rect(g:Graphics, color:uint, alpha:Number, x:Number, y:Number, w:Number, h:Number):void
		{
			g.beginFill(color, alpha);
			g.drawRect(x, y, w, h);
			g.endFill();
		}

		public function BlendFreshStackGap()
		{
			// The clip's mode, then each object: mode, colour, alpha.
			var probes:Array = [
					["layer", [["invert", 0x2848a0, 1], ["normal", 0xc08040, 0.5]]],
					["layer", [["invert", 0x2848a0, 0.5], ["normal", 0xc08040, 0.5]]],
					["layer", [["invert", 0x2848a0, 1], ["invert", 0x2848a0, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["normal", 0xc08040, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["erase", 0x2848a0, 1], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 0.5], ["normal", 0xc08040, 0.5], ["invert", 0x2848a0, 1]]],
					["layer", [["subtract", 0x2848a0, 1], ["normal", 0xc08040, 0.5], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 1], ["subtract", 0xc08040, 0.5], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 0.5], ["difference", 0xc08040, 0.5], ["invert", 0x2848a0, 1]]],
					["layer", [["invert", 0x2848a0, 0.5], ["invert", 0x2848a0, 0.5], ["invert", 0x2848a0, 0.5]]],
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
