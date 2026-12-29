package
{
	import flash.display.DisplayObject;
	import flash.display.Sprite;
	import flash.geom.Point;

	// What getObjectsUnderPoint finds of the row 60 in containers on no list,
	// a container at 7 in a parent at 30, 15, and in those on the stage itself.
	public class HitOff extends Sprite
	{
		public function HitOff()
		{
			var parent:Sprite = new Sprite();
			parent.x = 30;
			parent.y = 15;
			var container:Sprite = new Sprite();
			container.x = 7;
			parent.addChild(container);
			var circle:Sprite = new Sprite();
			circle.graphics.beginFill(0xff0000);
			circle.graphics.drawCircle(150, 100, 50);
			container.addChild(circle);
			trace("off, circle " + row(container, circle));

			var masked:Sprite = square(container);
			masked.mask = square(container, 120);
			trace("masked " + row(container, masked));
			masked.visible = false;
			trace("hidden " + row(container, masked));

			stage.addChild(parent);
			var shown:Sprite = square(container);
			trace("on the stage " + row(container, shown));
		}

		private function square(container:Sprite, x:Number = 100):Sprite
		{
			var made:Sprite = new Sprite();
			made.graphics.beginFill(0xff0000);
			made.graphics.drawRect(0, 0, 100, 100);
			made.x = x;
			container.addChild(made);
			return made;
		}

		private function row(container:Sprite, wanted:DisplayObject):String
		{
			var from:int = -1;
			var to:int = -1;
			for (var x:int = 0; x < 320; x++)
			{
				if (container.getObjectsUnderPoint(new Point(x, 60)).indexOf(wanted) >= 0)
				{
					from = from < 0 ? x : from;
					to = x;
				}
			}

			return from < 0 ? "none" : from + "-" + to;
		}
	}
}
