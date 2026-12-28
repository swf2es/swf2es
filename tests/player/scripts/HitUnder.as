// What getObjectsUnderPoint finds of a container that is in another moved,
// scaled or turned, or in a moved root: the points of the row 100 that hit
// a thing 100 pixels wide at 100, 50 in the container, from 0 to 320.
package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.DisplayObject;
	import flash.display.DisplayObjectContainer;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Point;
	import flash.geom.Rectangle;
	import flash.text.TextField;

	public class HitUnder extends Sprite
	{
		private var cases:Array = [];
		private var frames:int = 0;
		private var parentMoves:Sprite;
		private var containerMoves:Sprite;
		private var redrawn:Sprite;

		public function HitUnder()
		{
			places();
			kinds();
			clips();
			changes();
			addEventListener(Event.ENTER_FRAME, frame);
		}

		private function box(parent:DisplayObjectContainer, x:Number = 0, scale:Number = 1, rotation:Number = 0):Sprite
		{
			var made:Sprite = new Sprite();
			made.x = x;
			made.scaleX = scale;
			made.scaleY = scale;
			made.rotation = rotation;
			parent.addChild(made);
			return made;
		}

		private function square(parent:DisplayObjectContainer, x:Number = 100, y:Number = 50):Sprite
		{
			var made:Sprite = box(parent, x);
			made.y = y;
			made.graphics.beginFill(0xff0000);
			made.graphics.drawRect(0, 0, 100, 100);
			made.graphics.endFill();
			return made;
		}

		private function field(parent:DisplayObjectContainer):TextField
		{
			var made:TextField = new TextField();
			made.x = 100;
			made.y = 50;
			made.width = 100;
			made.height = 100;
			made.text = "a";
			parent.addChild(made);
			return made;
		}

		private function bitmap(parent:DisplayObjectContainer):Bitmap
		{
			var made:Bitmap = new Bitmap(new BitmapData(100, 100));
			made.x = 100;
			made.y = 50;
			parent.addChild(made);
			return made;
		}

		private function add(name:String, container:DisplayObjectContainer, wanted:DisplayObject):void
		{
			cases.push([name, container, wanted]);
		}

		private function places():void
		{
			var container:Sprite = box(this);
			add("at 0", container, square(container));
			container = box(this, 30);
			add("container at 30", container, square(container));
			container = box(box(this, 30));
			add("parent at 30", container, square(container));
			container = box(box(this, -30));
			add("parent at -30", container, square(container));
			container = box(box(this, -30));
			add("parent at -30, square at 100.35", container, square(container, 100.35));
			container = box(box(this, 30), 60);
			add("parent at 30, container at 60", container, square(container));
			container = box(box(box(this, 30), 20));
			add("two parents at 30 and 20", container, square(container));
			container = box(box(this, 0, 1.5));
			add("parent at 1.5", container, square(container, 60));
			container = box(box(this, 200, 1, 90));
			add("parent turned", container, square(container, 60, 30));
			container = box(box(this, 30));
			add("parent at 30, in one more", container, square(box(container)));
			container = box(box(this, 30));
			var inner:Sprite = square(container);
			square(inner, -100, 0);
			add("parent at 30, with a child past it", container, inner);
			container = box(box(this, 30));
			var held:Sprite = square(container);
			add("asked of the root", this, held);
			add("asked of the stage", stage, held);
		}

		private function kinds():void
		{
			for each (var x:int in [0, 30])
			{
				var container:Sprite = box(box(this, x));
				add("field " + x, container, field(container));
				container = box(box(this, x));
				add("bitmap " + x, container, bitmap(container));
				container = box(box(this, x));
				var faint:Bitmap = bitmap(container);
				faint.alpha = 0.5;
				add("faint bitmap " + x, container, faint);
			}

			container = box(box(this, 30, 1.5));
			var scaled:TextField = field(container);
			scaled.x = 60;
			add("scaled field", container, scaled);
			container = box(box(this, 30, 1.5));
			var larger:Bitmap = bitmap(container);
			larger.x = 60;
			add("scaled bitmap", container, larger);
			container = box(box(this, 30));
			container.parent.blendMode = "layer";
			add("bitmap in a layer", container, bitmap(container));
		}

		private function clips():void
		{
			for each (var x:int in [0, 30])
			{
				for each (var kind:Function in [square, field, bitmap])
				{
					var name:String = (kind == square ? "square " : kind == field ? "field " : "bitmap ") + x;
					var container:Sprite = box(box(this, x));
					var wanted:DisplayObject = kind(container);
					wanted.mask = square(container, 140, 20);
					add(name + " masked", container, wanted);
					container = box(box(this, x));
					wanted = kind(container);
					container.mask = square(container.parent, 140, 20);
					add(name + ", container masked", container, wanted);
					container = box(box(this, x));
					wanted = kind(container);
					container.parent.mask = square(this, x + 140, 20);
					add(name + ", parent masked", container, wanted);
					container = box(box(this, x));
					wanted = kind(container);
					container.scrollRect = new Rectangle(90, 0, 60, 300);
					add(name + ", container scrolled", container, wanted);
					container = box(box(this, x));
					wanted = kind(container);
					container.parent.scrollRect = new Rectangle(90, 0, 60, 300);
					add(name + ", parent scrolled", container, wanted);
				}
			}
		}

		private function changes():void
		{
			var container:Sprite = box(box(this, 30));
			container.parent.visible = false;
			add("parent hidden", container, square(container));
			container = box(box(this, 30));
			container.parent.alpha = 0;
			add("parent clear", container, square(container));
			container = box(box(this, 30));
			parentMoves = Sprite(container.parent);
			add("parent moved on", container, square(container));
			container = box(box(this, 30));
			containerMoves = container;
			add("container moved on", container, square(container));
			container = box(box(this, 30));
			redrawn = square(container);
			add("drawn into", container, redrawn);
		}

		private function frame(event:Event):void
		{
			switch (++frames)
			{
				case 3:
				{
					parentMoves.x = 50;
					containerMoves.x = 20;
					redrawn.graphics.beginFill(0);
					redrawn.graphics.drawRect(-20, 0, 20, 100);
					said("");
					x = 45;
					break;
				}
				case 5:
				{
					said("root at 45, ");
					cases = [];
					x = 0;
					places();
					kinds();
					clips();
					said("new, ");
					break;
				}
			}
		}

		private function said(when:String):void
		{
			for each (var one:Array in cases)
			{
				trace(when + one[0] + ": " + row(one[1], one[2]));
			}
		}

		private function row(container:DisplayObjectContainer, wanted:DisplayObject):String
		{
			var from:int = -1;
			var to:int = -1;
			for (var x:int = 0; x < 320; x++)
			{
				if (container.getObjectsUnderPoint(new Point(x + 0.5, 100)).indexOf(wanted) >= 0)
				{
					from = from < 0 ? x : from;
					to = x;
				}
			}

			return from < 0 ? "none" : from + "-" + to;
		}
	}
}
