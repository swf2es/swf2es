package
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Point;
	public class HitRoot extends Sprite
	{
		private var frames:int = 0;
		private var hidden:Sprite = square(200);
		public function HitRoot()
		{
			hidden.alpha = 0;
			addEventListener(Event.ENTER_FRAME, entering);
		}
		private function entering(event:Event):void
		{
			switch (++frames)
			{
				case 2:
					x = 30;
					var first:Sprite = square(100);
					trace("stage first " + under(first, 140) + " root " + hits(first));
					var second:Sprite = square(100);
					trace("root first " + second.hitTestPoint(110, 10, true) + " stage " + under(second, 131) + " " + under(second, 150) + " " + under(second, 151));
					x = 40;
					trace("root moved on, by it " + hits(first));
					x = 0;
					break;
				case 3:
					x = 30;
					break;
				// Set again to where it is, as a game's level that stands still, the root has not moved.
				case 4:
					x = 30;
					// Hidden where the root was drawn, for what stands of its picture as the next is.
					trace("hidden, stage first " + under(hidden, 240) + " root " + hits(hidden));
					break;
				case 5:
					x = 30;
					trace("then by the root first " + hidden.hitTestPoint(210, 10, true) + " stage " + under(hidden, 231) + " " + under(hidden, 250));
					break;
				case 6:
					hidden.x += 5;
					var moved:String = hits(hidden);
					// To what it is: Flash lets go of its picture of what has changed.
					stage.quality = stage.quality;
					trace("moved " + moved + ", and the quality set since " + hits(hidden));
					break;
				case 7:
					trace("the root itself " + hits(this));
					x = 40;
					trace("as it moves on " + hits(this));
					break;
				case 8:
					trace("and drawn there " + hits(this));
					x = 0;
					scaleX = 2;
					break;
				case 9:
					trace("twice as wide " + hits(this));
					break;
			}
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
		/** By getObjectsUnderPoint, whose point is the stage's. */
		private function under(sprite:Sprite, x:Number):Boolean
		{
			return stage.getObjectsUnderPoint(new Point(x, 10)).indexOf(sprite) >= 0;
		}
		/** By hitTestPoint, whose point is the main root's. */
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
