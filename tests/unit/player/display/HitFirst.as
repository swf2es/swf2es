package
{
	import flash.display.Sprite;
	import flash.events.Event;
	public class HitFirst extends Sprite
	{
		private var kept:Sprite = square(100);
		public function HitFirst()
		{
			story("constructor");
			addEventListener(Event.EXIT_FRAME, function(event:Event):void
				{
					removeEventListener(Event.EXIT_FRAME, arguments.callee);
					story("first frame");
				});
		}
		/** One made and moved, and one kept from the story before. */
		private function story(when:String):void
		{
			var made:Sprite = square(40);
			var line:String = when + ": made " + hits(made);
			made.x += 5;
			line += ", moved " + hits(made);
			removeChild(made);
			made.x += 5;
			addChild(made);
			line += ", put back " + hits(made) + ", kept " + hits(kept);
			kept.x += 5;
			trace(line + ", moved " + hits(kept));
			removeChild(made);
		}
		private function square(at:Number):Sprite
		{
			var made:Sprite = new Sprite();
			made.graphics.beginFill(0);
			made.graphics.drawRect(0, 0, 20, 20);
			made.graphics.endFill();
			made.x = at;
			addChild(made);
			return made;
		}
		private function hits(sprite:Sprite):String
		{
			var from:int = -1;
			for (var i:int = 0; i < 400; i++)
			{
				var hit:Boolean = sprite.hitTestPoint(i, 10, true);
				if (hit && from < 0)
				{
					from = i;
				}

				if (!hit && from >= 0)
				{
					return from + "-" + (i - 1);
				}
			}

			return "none";
		}
	}
}
