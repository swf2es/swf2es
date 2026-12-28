package bench
{
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;

	// run.ts beside it says what is timed.
	public class Bounds extends Sprite
	{
		private static const CALLS:int = 2000;

		private static function square():Shape
		{
			const s:Shape = new Shape();
			s.graphics.beginFill(0x336699);
			s.graphics.drawRect(0, 0, 20, 20);
			s.graphics.endFill();
			return s;
		}

		private static function placed(d:Sprite, i:int, turned:Boolean):Sprite
		{
			d.x = i * 7.35;
			d.y = i * 3.6;

			if (turned)
			{
				d.rotation = 13 + i * 17;
				d.scaleX = 0.9;
			}

			return d;
		}

		private const _scenes:Array = [];
		private const _parts:Array = [];
		private var _frame:int = 0;
		private var _sum:Number = 0;

		public function Bounds()
		{
			for (var kind:int = 0; kind < 5; kind++)
			{
				const turned:Boolean = kind == 2 || kind == 4;
				const o:Sprite = placed(new Sprite(), 1, turned);
				const parts:Array = [];

				if (kind == 0)
				{
					o.addChild(square());
				}

				for (var i:int = 0; kind > 0 && i < 12; i++)
				{
					const p:Sprite = placed(new Sprite(), i, turned);

					for (var j:int = 0; j < 8; j++)
					{
						const s:Shape = square();
						s.x = j * 2.4;
						s.rotation = turned ? j * 11 : 0;
						p.addChild(s);
					}

					o.addChild(p);
					parts.push(p);
				}

				addChild(o);
				_scenes.push(o);
				_parts.push(parts);
			}

			addEventListener(Event.ENTER_FRAME, step);
		}

		private function step(e:Event):void
		{
			const phase:int = _frame++ % 25;
			const kind:int = phase / 5;
			const o:Sprite = _scenes[kind];
			const parts:Array = _parts[kind];

			for (var i:int = 0; i < CALLS; i++)
			{
				if (kind == 3)
				{
					const p:Sprite = parts[i % 12];
					p.x += i / 12 & 1 ? -1 : 1;
				}
				else if (kind == 4)
				{
					for each (var part:Sprite in parts)
					{
						part.rotation += i & 1 ? -1 : 1;
					}
				}

				switch (phase % 5)
				{
					case 0:
						_sum += o.width;
						break;
					case 1:
						_sum += o.getBounds(o).width;
						break;
					case 2:
						_sum += o.getBounds(this).width;
						break;
					case 3:
						_sum += o.transform.pixelBounds.width;
						break;
					default:
						o.width = 100 + (i & 15);
				}
			}

			if (phase % 5 == 4)
			{
				o.scaleX = o.scaleY = 1;
			}
		}
	}
}
