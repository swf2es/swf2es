// Shadows, bevels and gradient filters cast further than their layers are
// padded for on every side: from objects off the stage onto it, from each
// side and a corner, and from objects on it to off it. Each layer covers
// what of the two can show. Then the last row moves, on frame 2.
package
{
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.filters.BevelFilter;
	import flash.filters.ColorMatrixFilter;
	import flash.filters.DropShadowFilter;
	import flash.filters.GlowFilter;
	import flash.filters.GradientBevelFilter;
	import flash.filters.GradientGlowFilter;

	public class Main extends Sprite
	{
		private const moving:Array = [];

		public function Main()
		{
			// Onto the stage from its left, right, top, bottom and a corner.
			shadowAt(10, 10, 900, 0, 0);
			shadowAt(40, 10, -900, 0, 4);
			shadowAt(70, 10, 0, 800, 0);
			shadowAt(100, 10, 0, -800, 6);
			shadowAt(130, 10, 700, 560, 3);
			// Of a side only: what is off the stage of a wide object, cast onto it.
			square(-1000, 28, 160, 6, [new DropShadowFilter(1000, 0, 0x8000, 1, 2, 2, 1, 1)]);

			// Each kind of filter, onto the stage.
			square(-890, 40, 12, 12, [new BevelFilter(900, 0, 0xffcc00, 1, 0x0000ff, 1, 2, 2, 1, 1, "outer")]);
			square(-860, 40, 12, 12, [new GradientGlowFilter(900, 0, [0xff0000, 0x0000ff], [0, 1], [0, 255], 6, 6, 2, 1, "outer")]);
			square(-830, 40, 12, 12, [new GradientBevelFilter(900, 0, [0xff0000, 0xffffff, 0x00ff], [1, 0, 1], [0, 128, 255], 4, 4, 1, 1, "outer")]);
			square(-800, 40, 12, 12, [new DropShadowFilter(900, 0, 0x808000, 1, 4, 4, 2, 2, false, true)]);
			// And off it: the object as it is, hidden, knocked out, all in shadow.
			square(130, 40, 12, 12, [new DropShadowFilter(1100, 30, 0, 1, 4, 4, 1, 1)]);
			square(150, 40, 12, 12, [new DropShadowFilter(1100, 200, 0, 1, 4, 4, 1, 1, false, false, true)]);
			square(170, 40, 12, 12, [new DropShadowFilter(1100, 100, 0x8000, 1, 4, 4, 1, 1, true)]);
			square(190, 40, 12, 12, [new BevelFilter(1100, 45, 0xffcc00, 1, 0x0000ff, 1, 2, 2, 1, 1, "full")]);
			square(210, 40, 12, 12, [new GradientGlowFilter(1100, 45, [0x00ff00, 0x0000ff], [0, 1], [0, 255], 6, 6, 1, 1, "outer")]);

			// Chains: a glow cast, a cast glowing, a tint cast, and one cast there and back.
			square(-890, 70, 12, 12, [new GlowFilter(0x00ff00, 1, 6, 6, 4, 1), new DropShadowFilter(900, 0, 0xff, 1, 0, 0, 1, 1)]);
			square(-855, 70, 12, 12, [new DropShadowFilter(900, 0, 0xff, 1, 0, 0, 1, 1), new GlowFilter(0x00ff00, 1, 6, 6, 4, 1)]);
			square(-820, 70, 12, 12, [new ColorMatrixFilter([0, 0, 0, 0, 0, 0, 1, 0, 0, 128, 0, 0, 1, 0, 0, 0, 0, 0, 0.5, 0]), new DropShadowFilter(900, 0, 0xff, 1, 2, 2, 2, 1)]);
			square(110, 70, 12, 12, [new DropShadowFilter(600, 0, 0xff, 1, 0, 0, 1, 1), new DropShadowFilter(580, 180, 0x8000, 1, 0, 0, 1, 1)]);

			// An object that runs off the stage, its shadow cast off it, over it and inside it.
			square(150, 70, 700, 8, [new DropShadowFilter(5000, 180, 0xff, 1, 4, 4, 1, 1)]);
			square(150, 82, 700, 8, [new DropShadowFilter(660, 180, 0xff, 1, 4, 4, 1, 1, true)]);

			// A container of two, masked, and one scaled, its cast at the stage's pixels.
			var group:Sprite = new Sprite();
			group.addChild(plain(0, 0, 16, 16));
			group.addChild(plain(20, 4, 8, 8));
			var mask:Shape = plain(6, 2, 18, 9);
			group.x = -690;
			group.y = 100;
			mask.x += group.x;
			mask.y += group.y;
			addChild(mask);
			group.mask = mask;
			group.filters = [new DropShadowFilter(700, 0, 0x800080, 1, 2, 2, 1, 1)];
			addChild(group);
			var scaled:Shape = square(-660, 100, 6, 6, [new DropShadowFilter(720, 0, 0x008080, 1, 2, 2, 1, 1)]);
			scaled.scaleX = scaled.scaleY = 2;

			moving.push(square(-620, 100, 12, 12, [new DropShadowFilter(720, 0, 0xff, 1, 3, 3, 1, 1)]));
			moving.push(square(130, 100, 12, 12, [new DropShadowFilter(720, 180, 0xff, 1, 3, 3, 1, 1)]));
			trace("cast", numChildren);
			addEventListener(Event.ENTER_FRAME, move);
		}

		private function move(e:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, move);
			// Still off the stage, its cast further on; and off it, its cast now on.
			moving[0].x += 9;
			moving[1].x += 760;
		}

		private function shadowAt(x:Number, y:Number, dx:Number, dy:Number, blur:Number):void
		{
			var angle:Number = Math.atan2(dy, dx) * 180 / Math.PI;
			var far:Number = Math.sqrt(dx * dx + dy * dy);
			square(x - dx, y - dy, 12, 12, [new DropShadowFilter(far, angle, 0x0000ff, 1, blur, blur, 1, 2)]);
		}

		private function square(x:Number, y:Number, w:Number, h:Number, filters:Array):Shape
		{
			var s:Shape = plain(0, 0, w, h);
			s.x = x;
			s.y = y;
			s.filters = filters;
			addChild(s);
			return s;
		}

		private function plain(x:Number, y:Number, w:Number, h:Number):Shape
		{
			var s:Shape = new Shape();
			s.graphics.beginFill(0xff0000);
			s.graphics.drawRect(x, y, w, h);
			return s;
		}
	}
}
