package
{
	import flash.display.BitmapData;
	import flash.display.BlendMode;
	import flash.display.CapsStyle;
	import flash.display.GradientType;
	import flash.display.Graphics;
	import flash.display.JointStyle;
	import flash.display.LineScaleMode;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Matrix;
	import flash.geom.Rectangle;

	/**
	 * Lines that cross themselves too often for a union of them to be made,
	 * each crossing shown once: five cleared and drawn anew on every frame,
	 * half clear, by drawPath, of a gradient, faded and in a blend mode; and
	 * three drawn once, one still, one moved on every frame, and a thousand
	 * chords of a square, seen where nothing of it is bare. The others run
	 * along whole pixels, so that every pixel is Flash's.
	 */
	public class DearLines extends Sprite
	{
		private static const REDRAWN:int = 5;

		private const drawings:Vector.<Graphics> = new Vector.<Graphics>();
		private const mover:Sprite = new Sprite();
		private var at:int = 0;
		private var seed:uint = 7;

		public function DearLines()
		{
			for (var i:int = 0; i < 8; i++)
			{
				const under:Shape = new Shape();
				under.graphics.beginFill(0xe0c080);
				under.graphics.drawRect(0, 20, 60, 24);
				const art:Shape = new Shape();
				const place:Sprite = i == 6 ? mover : new Sprite();
				place.x = (i % 4) * 64;
				place.y = int(i / 4) * 64;
				place.addChild(under);
				place.addChild(art);
				addChild(place);
				drawings.push(art.graphics);
				switch (i)
				{
					case 3:
						art.alpha = 0.5;
						break;
					case 4:
						art.blendMode = BlendMode.MULTIPLY;
						break;
					case 5:
					case 6:
						style(art.graphics, i);
						walk(art.graphics, i);
						break;
					case 7:
						art.graphics.lineStyle(4, 0x2040a0, 0.5);
						for (var k:int = 0; k < 1000; k++)
						{
							art.graphics.lineTo(random() * 60, random() * 60);
						}

						place.scrollRect = new Rectangle(16, 16, 28, 28);
						break;
				}
			}

			addEventListener(Event.ENTER_FRAME, step);
			step(null);
		}

		private function random():Number
		{
			seed = seed * 16807 % 2147483647;
			return seed / 2147483647;
		}

		private function style(g:Graphics, kind:int):void
		{
			g.lineStyle(4, 0x2040a0, kind == 3 ? 1 : 0.5, false, LineScaleMode.NORMAL, CapsStyle.SQUARE, JointStyle.MITER);
			if (kind == 2)
			{
				const across:Matrix = new Matrix();
				across.createGradientBox(64, 64);
				g.lineGradientStyle(GradientType.LINEAR, [0xa02040, 0xa02040], [0.5, 0.5], [0, 255], across);
			}
		}

		/** A place on the lines' grid other than `a`. */
		private function other(a:int):int
		{
			var to:int = a;
			while (to == a)
			{
				to = 6 + int(random() * 7) * 8;
			}

			return to;
		}

		/** Across and down by turns, 160 lines, by drawPath where `kind` is 1. */
		private function walk(g:Graphics, kind:int):void
		{
			const commands:Vector.<int> = new <int>[1];
			const data:Vector.<Number> = new <Number>[30, 30];
			for (var i:int = 0; i < 160; i++)
			{
				const x:Number = data[data.length - 2];
				const y:Number = data[data.length - 1];
				commands.push(2);
				data.push(i % 2 ? x : other(x), i % 2 ? other(y) : y);
			}

			if (kind == 1)
			{
				g.drawPath(commands, data);
				return;
			}

			g.moveTo(data[0], data[1]);
			for (i = 2; i < data.length; i += 2)
			{
				g.lineTo(data[i], data[i + 1]);
			}
		}

		private function step(e:Event):void
		{
			for (var i:int = 0; i < REDRAWN; i++)
			{
				drawings[i].clear();
				style(drawings[i], i);
				walk(drawings[i], i);
			}

			mover.x = 128 + at % 3;
			at++;
			if (at == 6)
			{
				trace("drawn");
			}
		}
	}
}
