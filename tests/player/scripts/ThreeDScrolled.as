package
{
	import flash.display.DisplayObject;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.PerspectiveProjection;
	import flash.geom.Point;
	import flash.geom.Rectangle;
	import flash.geom.Vector3D;

	// Cards in 3D under a scrollRect, as a game scrolls a world of walls
	// under a camera: set on the container whose projection draws them, on
	// one between, on both, and on one under the root's. The third frame
	// scrolls each on.
	public class ThreeDScrolled extends Sprite
	{
		private var scrolled:Array = [];
		private var cards:Array = [];
		private var frame:int = 0;

		public function ThreeDScrolled()
		{
			// The projection's own container scrolled.
			var own:Sprite = projector(5, 5);
			scroll(own, 200, 100);
			fill(own, 200, 100);

			// One in it scrolled.
			var outer:Sprite = projector(170, 5);
			var inner:Sprite = new Sprite();
			outer.addChild(inner);
			scroll(inner, 200, 100);
			fill(inner, 200, 100);

			// Both, the inner one placed away.
			var both:Sprite = projector(335, 5);
			var second:Sprite = new Sprite();
			second.x = 300;
			second.y = -50;
			both.addChild(second);
			scroll(both, 300, -50);
			scroll(second, 200, 100);
			fill(second, 200, 100);

			// Under the root's projection.
			var plain:Sprite = new Sprite();
			plain.x = 5;
			plain.y = 175;
			addChild(plain);
			scroll(plain, 200, 100);
			fill(plain, 200, 100);

			// The projection's container scaled as well.
			var scaled:Sprite = projector(170, 175);
			scaled.scaleX = scaled.scaleY = 0.5;
			scroll(scaled, 200, 100);
			fill(scaled, 200, 100);

			addEventListener(Event.ENTER_FRAME, step);
		}

		private function step(e:Event):void
		{
			frame++;
			if (frame == 2)
			{
				for each (var o:DisplayObject in scrolled)
				{
					var r:Rectangle = o.scrollRect;
					r.offset(20, -20);
					o.scrollRect = r;
				}
			}

			if (frame == 1 || frame == 3)
			{
				for each (var c:DisplayObject in cards)
				{
					trace(frame, c.local3DToGlobal(new Vector3D(10, 20, 30)),
							c.getBounds(stage), c.getBounds(c.parent));
				}
			}
		}

		private function projector(x:Number, y:Number):Sprite
		{
			var s:Sprite = new Sprite();
			s.x = x;
			s.y = y;
			var pp:PerspectiveProjection = new PerspectiveProjection();
			pp.fieldOfView = 80;
			pp.projectionCenter = new Point(80, 80);
			s.transform.perspectiveProjection = pp;
			addChild(s);
			return s;
		}

		private function scroll(s:Sprite, x:Number, y:Number):void
		{
			s.scrollRect = new Rectangle(x, y, 160, 160);
			scrolled.push(s);
		}

		private function fill(s:Sprite, x:Number, y:Number):void
		{
			s.graphics.beginFill(0xdddddd);
			s.graphics.drawRect(x - 100, y - 100, 360, 360);
			s.graphics.endFill();
			card(s, x + 40, y + 50, 0x3366cc).rotationY = 70;
			card(s, x + 110, y + 60, 0xcc6633).rotationX = -70;
			card(s, x + 80, y + 120, 0x33aa55).z = 80;
		}

		private function card(to:Sprite, x:Number, y:Number, color:uint):Sprite
		{
			var s:Sprite = new Sprite();
			s.graphics.beginFill(color);
			s.graphics.drawRect(-30, -30, 60, 60);
			s.graphics.beginFill(0xffffff);
			s.graphics.drawRect(-25, -25, 15, 15);
			s.graphics.endFill();
			s.x = x;
			s.y = y;
			to.addChild(s);
			cards.push(s);
			return s;
		}
	}
}
