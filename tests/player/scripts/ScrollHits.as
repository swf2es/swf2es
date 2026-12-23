// Where a scrolled object is hit by its bounds, and its pixelBounds: hit
// tests by bounds take the rectangle it shows where it shows it, though
// getBounds has that rectangle's size at the object's origin; pixelBounds
// leaves the object's own scroll out, as concatenatedMatrix does, and counts
// a scrolled parent's and a scrolled child's. Asked of an object at twice
// its size, of one in a parent, of the parent and of one in the scrolled
// object, before a scrollRect, as it is set, and once it has taken effect.
package
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Rectangle;

	public class ScrollHits extends Sprite
	{
		private var _frame:int = 0;
		private var _scrolled:Sprite;
		private var _inside:Sprite;
		private var _beside:Sprite;
		private var _parent:Sprite;
		private var _child:Sprite;

		public function ScrollHits()
		{
			_scrolled = box(this, 0xff0000, 10, 20, 100, 80);
			_scrolled.x = 50;
			_scrolled.y = 40;
			_scrolled.scaleX = 2;
			_scrolled.scaleY = 2;
			_inside = box(_scrolled, 0x00ff00, 0, 0, 20, 20);
			_inside.x = 30;
			_inside.y = 40;
			_beside = box(this, 0x0000ff, 0, 0, 20, 20);
			_beside.x = 125;
			_beside.y = 95;
			_parent = new Sprite();
			_parent.x = 300;
			_parent.y = 20;
			addChild(_parent);
			_child = box(_parent, 0x00ff00, 10, 20, 100, 80);
			_child.x = 5;
			_child.y = 5;
			addEventListener(Event.ENTER_FRAME, tick);
		}

		private function tick(e:Event):void
		{
			_frame++;
			switch (_frame)
			{
				case 2:
					report("before");
					_scrolled.scrollRect = new Rectangle(20, 10, 40, 30);
					_child.scrollRect = new Rectangle(20, 30, 40, 50);
					report("set");
					break;
				case 4:
					report("after");
					removeEventListener(Event.ENTER_FRAME, tick);
					break;
			}
		}

		private function report(at:String):void
		{
			var hits:String = "";
			for (var x:int = 5; x < 300; x += 10)
			{
				hits += (_scrolled.hitTestPoint(x, 90, false) ? 1 : 0) + (_scrolled.hitTestPoint(x, 90, true) ? 1 : 0);
			}

			trace(at, "point", hits);
			trace(at, "object", _scrolled.hitTestObject(_beside), _beside.hitTestObject(_scrolled), _inside.hitTestObject(_beside));
			trace(at, "bounds", _scrolled.getBounds(this), _child.getBounds(_parent));
			trace(at, "pixel", _scrolled.transform.pixelBounds, _inside.transform.pixelBounds);
			trace(at, "nested", _parent.transform.pixelBounds, _child.transform.pixelBounds);
		}

		private function box(parent:Sprite, color:uint, x:Number, y:Number, w:Number, h:Number):Sprite
		{
			const s:Sprite = new Sprite();
			s.graphics.beginFill(color);
			s.graphics.drawRect(x, y, w, h);
			s.graphics.endFill();
			parent.addChild(s);
			return s;
		}
	}
}
