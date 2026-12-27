package bench
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Rectangle;

	/** Each frame one phase of run.ts's: CALLS tests by bounds of one kind on one scene, whose names run.ts has in this order. */
	public class HitBoxes extends Sprite
	{
		private static const CALLS:int = 20000;
		private static const OBJECTS:int = 40;

		private const scenes:Array = [];
		private const places:Array = [];
		private var frame:int = 0;
		private var hits:int = 0;

		public function HitBoxes()
		{
			for (var kind:int = 0; kind < 6; kind++)
			{
				const objects:Vector.<Sprite> = new Vector.<Sprite>();
				for (var i:int = 0; i < OBJECTS; i++)
				{
					objects.push(make(kind, i));
				}

				scenes.push(objects);
			}

			for each (var scene:Vector.<Sprite> in scenes)
			{
				const middles:Vector.<Rectangle> = new Vector.<Rectangle>();
				for each (var o:Sprite in scene)
				{
					const r:Rectangle = o.getBounds(this);
					middles.push(new Rectangle(r.x + r.width / 2, r.y + r.height / 2));
				}

				places.push(middles);
			}

			addEventListener(Event.ENTER_FRAME, test);
		}

		private function make(kind:int, i:int):Sprite
		{
			var parent:Sprite = this;
			const above:int = kind == 1 ? 8 : kind == 2 ? 4 : 0;
			for (var level:int = 0; level < above; level++)
			{
				const p:Sprite = new Sprite();
				p.x = 1.35;
				p.y = -0.4;
				if (kind == 2)
				{
					p.rotation = 13;
					p.scaleX = 0.9;
				}

				parent.addChild(p);
				parent = p;
			}

			const parts:Boolean = kind == 3 || kind == 4;
			const o:Sprite = parts ? new Sprite() : square();
			o.x = (i % 8) * 200 + 0.35;
			o.y = int(i / 8) * 200 + 0.6;
			for (var c:int = 0; parts && c < 20; c++)
			{
				const part:Sprite = square();
				part.x = c * 3;
				part.y = c * 2;
				part.rotation = c * 17;
				o.addChild(part);
			}

			parent.addChild(o);
			return o;
		}

		private static function square():Sprite
		{
			const s:Sprite = new Sprite();
			s.graphics.beginFill(0x336699);
			s.graphics.drawRect(0, 0, 20, 20);
			s.graphics.endFill();
			return s;
		}

		private function test(e:Event):void
		{
			const phase:int = frame++ % 24;
			const objects:Vector.<Sprite> = scenes[int(phase / 4)];
			const middles:Vector.<Rectangle> = places[int(phase / 4)];
			for (var i:int = 0; i < CALLS; i++)
			{
				if (phase >> 2 == 4 && i % (OBJECTS * 10) == 0)
				{
					movePart(objects, i);
				}

				const at:int = i % OBJECTS;
				const o:Sprite = objects[at];
				var hit:Boolean;
				if (phase >> 2 == 5)
				{
					o.x += i / OBJECTS & 1 ? -1 : 1;
				}

				switch (phase & 3)
				{
					case 0:
						hit = o.hitTestPoint(-300, i & 255);
						break;
					case 1:
						hit = o.hitTestObject(objects[(at + 1 + int(i / OBJECTS) % (OBJECTS - 1)) % OBJECTS]);
						break;
					case 2:
						hit = o.hitTestPoint(middles[at].x, middles[at].y);
						break;
					case 3:
						hit = o.hitTestObject(o);
						break;
				}

				if (hit)
				{
					hits++;
				}
			}
		}

		/** One part in each moves, there and back, before each is tested ten times. */
		private static function movePart(objects:Vector.<Sprite>, i:int):void
		{
			for each (var o:Sprite in objects)
			{
				const part:Sprite = o.getChildAt(i % 7) as Sprite;
				part.x += part.x % 3 < 1 ? 1 : -1;
			}
		}
	}
}
