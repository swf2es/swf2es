package
{
	import flash.display.BitmapData;
	import flash.display.BlendMode;
	import flash.display.CapsStyle;
	import flash.display.Graphics;
	import flash.display.JointStyle;
	import flash.display.LineScaleMode;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;

	/**
	 * Lines drawn on every frame and never cleared, which cross themselves
	 * hundreds of times: half clear, each crossing shows once. Drawn on by
	 * lineTo and by drawPath, around a fill, of a bitmap, through a mask and
	 * in a blend mode; along whole pixels, so that every pixel is Flash's.
	 */
	public class GrowingLines extends Sprite
	{
		private static const START:int = 30;

		private const drawings:Vector.<Graphics> = new Vector.<Graphics>();
		private const tile:BitmapData = new BitmapData(8, 8, true, 0x8020a040);
		private var at:int = 0;
		private var x0:int = START;
		private var y0:int = START;
		private var seed:uint = 7;

		public function GrowingLines()
		{
			tile.fillRect(tile.rect, 0x8020a040);
			for (var k:int = 0; k < 8; k++)
			{
				tile.setPixel32(k, k, 0xc0a02040);
			}

			for (var i:int = 0; i < 8; i++)
			{
				const under:Shape = new Shape();
				under.graphics.beginFill(0xe0c080);
				under.graphics.drawRect(0, 20, 60, 24);
				const art:Shape = new Shape();
				const place:Sprite = new Sprite();
				place.x = (i % 4) * 64;
				place.y = int(i / 4) * 64;
				place.addChild(under);
				place.addChild(art);
				addChild(place);
				drawings.push(art.graphics);
				style(art, i);
				art.graphics.moveTo(START, START);
			}

			addEventListener(Event.ENTER_FRAME, step);
			step(null);
		}

		private function style(art:Shape, kind:int):void
		{
			const g:Graphics = art.graphics;
			const caps:String = kind % 2 ? CapsStyle.NONE : CapsStyle.SQUARE;
			const whole:Boolean = kind == 4 || kind == 5;
			g.lineStyle(4, 0x2040a0, whole ? 1 : 0.5, false, LineScaleMode.NORMAL, caps, JointStyle.MITER);
			switch (kind)
			{
				case 2:
					g.beginFill(0xa02040, 0.3);
					break;
				case 3:
					g.lineBitmapStyle(tile);
					break;
				case 4:
					art.alpha = 0.5;
					break;
				case 6:
					art.blendMode = BlendMode.MULTIPLY;
					break;
				case 7:
					const mask:Shape = new Shape();
					mask.graphics.beginFill(0);
					mask.graphics.drawRect(8, 8, 40, 40);
					art.parent.addChild(mask);
					art.mask = mask;
					break;
			}
		}

		/** A place on the lines' grid other than `a` and `b`. */
		private function other(a:int, b:int):int
		{
			var to:int = a;
			while (to == a || to == b)
			{
				seed = seed * 16807 % 2147483647;
				to = 6 + seed % 7 * 8;
			}

			return to;
		}

		/**
		 * Four lines on, across and down by turns, to a place beside the first
		 * point: a fill's closing line runs along the pixels too, and turns
		 * into the first line as each does into the next.
		 */
		private function step(e:Event):void
		{
			const commands:Vector.<int> = new <int>[1];
			const data:Vector.<Number> = new <Number>[x0, y0];
			for (var i:int = at ? 0 : 1; i < 4; i++)
			{
				if (i % 2)
				{
					x0 = i == 3 ? START : other(x0, START);
				}
				else
				{
					y0 = other(y0, START);
				}

				commands.push(2);
				data.push(x0, y0);
			}

			for (var k:int = 0; k < 8; k++)
			{
				const g:Graphics = drawings[k];
				if (k == 1)
				{
					g.drawPath(commands, data);
					continue;
				}

				if (k == 5 && at % 9 == 8)
				{
					g.lineStyle(4, at * 0x030507 & 0xffffff, at % 2 ? 1 : 0.5, false, LineScaleMode.NORMAL, CapsStyle.NONE, JointStyle.MITER);
				}

				for (i = 2; i < data.length; i += 2)
				{
					g.lineTo(data[i], data[i + 1]);
				}
			}

			at++;
			if (at == 80)
			{
				trace("drawn");
			}
		}
	}
}
