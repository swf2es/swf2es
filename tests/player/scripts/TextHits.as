// Which points hit a text field by the shape, alone and in a sprite, its
// box at places within a pixel, turned, hidden, masked, empty, and moved or
// resized since the last frame was drawn: hitTestPoint and
// getObjectsUnderPoint, which take the whole box and all of its edges.
package
{
	import flash.display.DisplayObject;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Point;
	import flash.text.TextField;

	public class TextHits extends Sprite
	{
		private static const PLACES:Array = [0, 0.1, 0.15, 0.25, 0.35, 0.5, 0.65, 0.75, 0.85, 0.9, 0.95, 1.25, 1.5, 1.75];

		private var _holder:Sprite;
		private var _field:TextField;

		public function TextHits()
		{
			_holder = new Sprite();
			_field = field("Hi");
			_holder.addChild(_field);
			addChild(_holder);
			addEventListener(Event.ENTER_FRAME, tick);
		}

		private function tick(e:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, tick);
			for each (var quality:String in ["high", "medium", "low"])
			{
				stage.quality = quality;
				for each (var place:Number in PLACES)
				{
					_holder.x = 20 + place;
					_holder.y = 20 + place;
					trace(quality, place, "sprite", hits(_holder), "field", hits(_field), "under", under());
				}
			}

			stage.quality = "high";
			_holder.x = 20;
			_holder.y = 20;
			_field.text = "";
			trace("empty", hits(_holder));
			_field.visible = false;
			trace("hidden", hits(_holder), "under", under());
			_field.visible = true;
			_field.alpha = 0;
			trace("clear", hits(_holder), "under", under());
			_holder.rotation = 30;
			trace("turned", hits(_holder));
			_holder.rotation = 0;
			_holder.scaleX = 1.5;
			trace("scaled", hits(_holder));
			_holder.scaleX = 1;

			const mask:Sprite = new Sprite();
			mask.graphics.beginFill(0);
			mask.graphics.drawRect(0, 0, 30, 30);
			mask.x = 20;
			mask.y = 20;
			addChild(mask);
			_holder.mask = mask;
			trace("masked", hits(_holder));
			_holder.mask = null;
			removeChild(mask);
			addEventListener(Event.ENTER_FRAME, move);
		}

		private function move(e:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, move);
			trace("drawn", hits(_holder));
			_field.x = 7;
			trace("field moved", hits(_holder));
			_holder.x += 5;
			trace("sprite moved", hits(_holder));
			_field.width = 21;
			trace("narrower", hits(_holder));
			_holder.removeChild(_field);
			trace("taken off", hits(_holder));
			_holder.addChild(field("new"));
			trace("new", hits(_holder));
		}

		private function field(text:String):TextField
		{
			const f:TextField = new TextField();
			f.width = 40;
			f.height = 24;
			f.text = text;
			return f;
		}

		/** The first and last points of a row and of a column that hit `d`. */
		private function hits(d:DisplayObject):String
		{
			return ends(function(at:Number):Boolean { return d.hitTestPoint(at, 30, true); }) + " " + ends(function(at:Number):Boolean { return d.hitTestPoint(30, at, true); });
		}

		private function under():String
		{
			return ends(function(at:Number):Boolean { return finds(at, 30); }) + " " + ends(function(at:Number):Boolean { return finds(30, at); });
		}

		private function finds(x:Number, y:Number):Boolean
		{
			return getObjectsUnderPoint(new Point(x, y)).indexOf(_field) >= 0;
		}

		private function ends(hit:Function):String
		{
			var first:Number = -1;
			var last:Number = -1;
			for (var i:int = 0; i <= 320; i++)
			{
				const at:Number = i * 0.25;
				if (hit(at))
				{
					first = first < 0 ? at : first;
					last = at;
				}
			}

			return first + ".." + last;
		}
	}
}
