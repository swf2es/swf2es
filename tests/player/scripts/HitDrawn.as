// What hitTestPoint finds of a shape changed since the last frame was
// drawn: of the row 110, the points hit from 0 to 330, in the frame that
// changes it and in the next. A square is 20 pixels wide, at 100 where
// nothing else is said, and nothing tests it before.
package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.DisplayObject;
	import flash.display.DisplayObjectContainer;
	import flash.display.Shape;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.filters.BlurFilter;
	import flash.geom.Matrix;
	import flash.geom.Point;
	import flash.geom.Rectangle;

	public class HitDrawn extends Sprite
	{
		private var cases:Array = [];
		private var steps:Array = [];
		private var frames:int = 0;
		private var pixels:BitmapData = new BitmapData(200, 200);

		public function HitDrawn()
		{
			moves();
			nested();
			undrawn();
			clipped();
			lists();
			kinds();
			letGo();
			addEventListener(Event.ENTER_FRAME, frame);
		}

		private function fill(shape:Object, x:Number = 0):void
		{
			shape.graphics.beginFill(0xff0000);
			shape.graphics.drawRect(x, 0, 20, 20);
			shape.graphics.endFill();
		}

		private function square(x:Number = 100, parent:DisplayObjectContainer = null, y:Number = 100):Sprite
		{
			var made:Sprite = new Sprite();
			fill(made);
			made.x = x;
			made.y = y;
			(parent || this).addChild(made);
			return made;
		}

		private function box(parent:DisplayObjectContainer = null):Sprite
		{
			var made:Sprite = new Sprite();
			(parent || this).addChild(made);
			return made;
		}

		private function test(name:String, tested:DisplayObject, change:Function):void
		{
			cases.push({name: name, tested: tested, change: change});
		}

		private function move(o:DisplayObject, by:Number):Function
		{
			return function():void
			{
				o.x += by;
			};
		}

		private function set(o:Object, property:String, value:*):Function
		{
			return function():void
			{
				o[property] = value;
			};
		}

		private function moves():void
		{
			var s:Sprite;
			for each (var by:Number in [5, -5, 0.5, 20, 21, 40])
			{
				s = square();
				test("moved " + by, s, move(s, by));
			}

			s = square();
			test("down 10", s, set(s, "y", 110));
			s = square();
			test("down 11", s, set(s, "y", 111));
			s = square();
			test("twice as wide", s, set(s, "scaleX", 2));
			s = square();
			test("half as wide", s, set(s, "scaleX", 0.5));
			s = square();
			test("turned a quarter", s, set(s, "rotation", 90));
			s = square();
			test("another matrix", s, set(s.transform, "matrix", new Matrix(1, 0, 0, 1, 103, 100)));
			s = square();
			test("moved and back", s, both(move(s, 40), move(s, -40)));
		}

		private function both(one:Function, other:Function):Function
		{
			return function():void
			{
				one();
				other();
			};
		}

		private function nested():void
		{
			var c:Sprite = box();
			square(100, c);
			test("its parent moved", c, move(c, 5));

			c = box();
			var s:Sprite = square(100, c);
			test("its parent moved, itself tested", s, move(c, 5));

			c = box();
			s = square(100, c);
			test("moved in a parent moved back", c, both(move(c, 40), move(s, -40)));

			c = box(box());
			s = square(100, c);
			test("moved in two parents moved", c.parent, both(both(move(c.parent, 3), move(c, 3)), move(s, 3)));

			c = box();
			s = square(100, c);
			square(200, c);
			test("one of two moved", c, move(s, 5));
		}

		private function undrawn():void
		{
			var s:Sprite = square();
			s.visible = false;
			test("invisible", s, move(s, 5));

			s = square();
			s.visible = false;
			test("invisible until moved", s, both(set(s, "visible", true), move(s, 5)));

			s = square();
			test("invisible once moved", s, both(set(s, "visible", false), move(s, 5)));

			var c:Sprite = box();
			s = square(100, c);
			c.visible = false;
			test("in one invisible", s, move(c, 5));

			s = square();
			s.alpha = 0;
			test("of alpha 0", s, move(s, 5));

			s = square(-400);
			test("from off the stage", s, set(s, "x", 100));

			s = square(100, null, 2000);
			test("from below the stage", s, set(s, "y", 100));
		}

		private function clipped():void
		{
			var c:Sprite = box();
			var s:Sprite = square(100, c);
			var m:Sprite = square(110, c);
			s.mask = m;
			test("its mask moved", s, move(m, 5));

			c = box();
			s = square(100, c);
			m = square(110, c);
			s.mask = m;
			test("moved under its mask", s, move(s, 5));

			c = box();
			c.scrollRect = new Rectangle(0, 0, 20, 200);
			c.x = 100;
			square(0, c);
			test("scrolled, moved", c, move(c, 5));

			c = box();
			c.scrollRect = new Rectangle(0, 0, 20, 200);
			c.x = 100;
			s = square(60, c);
			test("moved into a scroll", s, set(s, "x", 5));
		}

		private function lists():void
		{
			var s:Sprite = square();
			var pooled:Sprite = s;
			test("taken off, put on and moved", s, both(function():void
					{
						removeChild(pooled);
						addChild(pooled);
					}, move(s, 5)));

			var raised:Sprite = square();
			test("raised and moved", raised, both(function():void
					{
						setChildIndex(raised, numChildren - 1);
					}, move(raised, 5)));

			var handed:Sprite = square();
			var c:Sprite = box();
			c.x = 5;
			test("into another parent", handed, function():void
				{
					c.addChild(handed);
				});

			var fresh:Sprite = new Sprite();
			fill(fresh);
			fresh.x = fresh.y = 100;
			test("new, moved", fresh, both(function():void
					{
						addChild(fresh);
					}, move(fresh, 5)));

			var asked:Sprite = new Sprite();
			fill(asked);
			asked.x = asked.y = 100;
			test("new, tested, moved", asked, both(function():void
					{
						addChild(asked);
						asked.hitTestPoint(110, 110, true);
					}, move(asked, 5)));
		}

		private function kinds():void
		{
			var shape:Shape = new Shape();
			fill(shape);
			shape.x = shape.y = 100;
			addChild(shape);
			test("a Shape", shape, move(shape, 5));

			var face:Shape = new Shape();
			fill(face);
			var button:SimpleButton = new SimpleButton(face, face, face, face);
			button.x = button.y = 100;
			addChild(button);
			test("a SimpleButton", button, move(button, 5));

			var bitmap:Bitmap = new Bitmap(new BitmapData(20, 20));
			bitmap.x = bitmap.y = 100;
			addChild(bitmap);
			test("a Bitmap", bitmap, move(bitmap, 5));

			var s:Sprite = square();
			s.cacheAsBitmap = true;
			test("cached", s, move(s, 5));

			s = square();
			s.filters = [new BlurFilter()];
			test("filtered", s, move(s, 5));

			var drawn:Sprite = square();
			test("drawn in, moved", drawn, both(function():void
					{
						fill(drawn, 40);
					}, move(drawn, 5)));

			var c:Sprite = box();
			c.y = 100;
			square(100, c, 0);
			test("its parent drawn in, moved", c, both(function():void
					{
						fill(c, 200);
					}, move(c, 5)));
		}

		/** What has Flash let go of its picture, before the move and after it, each on a frame of its own. */
		private function letGo():void
		{
			var other:Sprite = square(300);
			step("stage.quality set to what it is", function():void
				{
					stage.quality = stage.quality;
				});
			step("a BitmapData draws another", function():void
				{
					pixels.draw(other);
				});
			step("a BitmapData draws a BitmapData", function():void
				{
					pixels.draw(new BitmapData(20, 20));
				});
			step("bounds, boxes, colours", function():void
				{
					other.getBounds(stage);
					other.hitTestPoint(5, 5);
					other.hitTestObject(cases[0].tested);
					other.alpha = 0.5;
					stage.invalidate();
				});
			step("another quality", function():void
				{
					stage.quality = "low";
				});
			step("the first quality", function():void
				{
					stage.quality = "high";
				});
		}

		private function step(name:String, call:Function):void
		{
			steps.push({name: name, call: call, before: square(), after: square()});
		}

		private function hits(tested:DisplayObject):String
		{
			var out:Array = [];
			var from:int = -1;
			for (var i:int = 0; i <= 330; i++)
			{
				var hit:Boolean = i < 330 && tested.hitTestPoint(i, 110, true);
				if (hit && from < 0)
				{
					from = i;
				}

				if (!hit && from >= 0)
				{
					out.push(from + "-" + (i - 1));
					from = -1;
				}
			}

			return out.length ? out.join(",") : "none";
		}

		private function under(x:Number, o:DisplayObject):Boolean
		{
			return stage.getObjectsUnderPoint(new Point(x, 110)).indexOf(o) >= 0;
		}

		private function frame(event:Event):void
		{
			frames++;
			var c:Object;
			if (frames == 3)
			{
				for each (c in cases)
				{
					c.change();
					c.changed = hits(c.tested);
				}

				var moved:Sprite = cases[0].tested;
				trace("under 103, 107, 122:", under(103, moved), under(107, moved), under(122, moved));
				trace("in its box at 103, 107, 122:", moved.hitTestPoint(103, 110), moved.hitTestPoint(107, 110), moved.hitTestPoint(122, 110));
			}
			else if (frames == 4)
			{
				for each (c in cases)
				{
					trace(c.name + ": " + c.changed + ", then " + hits(c.tested));
				}
			}
			else if (frames >= 6 && frames % 2 == 0 && steps.length)
			{
				c = steps.shift();
				c.after.x += 5;
				c.call();
				c.before.x += 5;
				trace(c.name + ", moved before: " + hits(c.after) + ", after: " + hits(c.before));
			}
		}
	}
}
