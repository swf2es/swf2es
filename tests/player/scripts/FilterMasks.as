package
{
	import flash.display.*;
	import flash.events.Event;
	import flash.filters.*;
	import flash.geom.*;

	// Masked objects with filters: adl masks the object before it filters it,
	// whether the mask clips by its shape or, both cached as bitmaps, by its
	// alpha, so a glow follows the masked outline past the mask, and the
	// bitmap of the filters is the masked object padded. A mask on a parent
	// of a filtered object clips what the filters made. Each cell holds a red
	// square of 20, glowing green, and a mask over its left 12 pixels and
	// more; at the third frame some masks move, change, go, or go on or off
	// the list, which turns a mask by alpha into one by shape and back,
	// all of which the filters' kept output follows.
	public class FilterMasks extends MovieClip
	{
		private var _moved:Shape;
		private var _redrawn:Shape;
		private var _unmasked:Sprite;
		private var _removed:Shape;
		private var _added:Shape;
		private var _frame:int = 0;

		public function FilterMasks()
		{
			var i:int = 0;
			var c:Sprite;
			var o:Sprite;
			var m:Shape;
			var s:Sprite;

			// A Shape beside it as its mask.
			c = cell(i++);
			o = object();
			m = mask(c);
			c.addChild(o);
			o.mask = m;

			// A Sprite beside it.
			c = cell(i++);
			o = object();
			s = new Sprite();
			s.addChild(maskShape());
			c.addChild(s);
			c.addChild(o);
			o.mask = s;

			// A child of its own.
			c = cell(i++);
			o = object();
			m = maskShape();
			m.x = -25;
			m.y = -25;
			o.addChild(m);
			c.addChild(o);
			o.mask = m;

			// Turned.
			c = cell(i++);
			o = object();
			m = mask(c);
			m.rotation = 15;
			m.x = 6;
			m.y = -4;
			c.addChild(o);
			o.mask = m;

			// Off the display list, placed in the stage's space.
			c = cell(i++);
			o = object();
			m = maskShape();
			m.x = c.x;
			m.y = c.y;
			c.addChild(o);
			o.mask = m;

			// On the parent: the glow is clipped.
			c = cell(i++);
			s = new Sprite();
			s.addChild(object());
			m = mask(c);
			c.addChild(s);
			s.mask = m;

			// A blur, a drop shadow cast right, and a glow in multiply mode over yellow.
			c = cell(i++);
			o = object([new BlurFilter(8, 8, 2)]);
			m = mask(c);
			c.addChild(o);
			o.mask = m;
			c = cell(i++);
			o = object([new DropShadowFilter(8, 0, 0x000000, 1, 4, 4, 1, 2)]);
			m = mask(c);
			c.addChild(o);
			o.mask = m;
			c = cell(i++);
			fill(c.graphics, 0xffff00, 0, 0, 70, 70);
			o = object();
			o.blendMode = BlendMode.MULTIPLY;
			m = mask(c);
			c.addChild(o);
			o.mask = m;

			// Cached as bitmaps, the mask and what it masks: by its alpha, a gradient's and a glow's.
			c = cell(i++);
			o = object();
			o.cacheAsBitmap = true;
			m = gradientMask(c);
			c.addChild(o);
			o.mask = m;
			c = cell(i++);
			o = object();
			s = new Sprite();
			fill(s.graphics, 0x0000ff, 5, 5, 32, 60);
			s.filters = [new GlowFilter(0x0000ff, 1, 16, 16, 4, 2)];
			c.addChild(s);
			c.addChild(o);
			o.mask = s;

			// Moved right by 4, drawn wider, and taken off at the third frame.
			c = cell(i++);
			o = object();
			_moved = mask(c);
			c.addChild(o);
			o.mask = _moved;
			c = cell(i++);
			o = object();
			_redrawn = mask(c);
			c.addChild(o);
			o.mask = _redrawn;
			c = cell(i++);
			_unmasked = object();
			m = mask(c);
			c.addChild(_unmasked);
			_unmasked.mask = m;

			// Drawn into a BitmapData, the mask and what it masks in a container.
			s = new Sprite();
			o = object();
			m = mask(s);
			s.addChild(o);
			o.mask = m;
			var bitmap:BitmapData = new BitmapData(70, 70, false, 0xffffff);
			bitmap.draw(s);
			cell(i++).addChild(new Bitmap(bitmap));

			// An alpha mask in a half transparent parent, which adl leaves out, filtered and not.
			c = cell(i++);
			o = object();
			o.cacheAsBitmap = true;
			s = new Sprite();
			s.alpha = 0.5;
			c.addChild(s);
			m = gradientMask(s);
			c.addChild(o);
			o.mask = m;
			c = cell(i++);
			o = object([]);
			o.cacheAsBitmap = true;
			s = new Sprite();
			s.alpha = 0.5;
			c.addChild(s);
			m = gradientMask(s);
			c.addChild(o);
			o.mask = m;

			// An alpha mask on the root, taken off the list at the third frame, and one put on it then:
			// off the list, either masks by its shape, which nothing in it moving says.
			c = cell(i++);
			o = object();
			o.cacheAsBitmap = true;
			_removed = gradientMask(this, c.x, c.y);
			c.addChild(o);
			o.mask = _removed;
			c = cell(i++);
			o = object();
			o.cacheAsBitmap = true;
			_added = gradientMask(null, c.x, c.y);
			c.addChild(o);
			o.mask = _added;

			addEventListener(Event.ENTER_FRAME, step);
			trace("drawn");
		}

		private function step(e:Event):void
		{
			_frame++;
			if (_frame == 2)
			{
				_moved.x = 4;
				_redrawn.graphics.clear();
				fill(_redrawn.graphics, 0x0000ff, 5, 5, 36, 60);
				_unmasked.mask = null;
				removeChild(_removed);
				addChild(_added);
			}
		}

		private function cell(i:int):Sprite
		{
			var c:Sprite = new Sprite();
			c.x = (i % 7) * 70;
			c.y = int(i / 7) * 70;
			addChild(c);
			return c;
		}

		private function fill(g:Graphics, color:uint, x:Number, y:Number, width:Number, height:Number):void
		{
			g.beginFill(color);
			g.drawRect(x, y, width, height);
			g.endFill();
		}

		// A red square of 20 at (25, 25) in its cell, glowing green unless given other filters.
		private function object(filters:Array = null):Sprite
		{
			var o:Sprite = new Sprite();
			fill(o.graphics, 0xff0000, 0, 0, 20, 20);
			o.x = 25;
			o.y = 25;
			o.filters = filters ? filters : [new GlowFilter(0x00aa00, 1, 8, 8, 2, 2)];
			return o;
		}

		// Over the square's left 12 pixels and plenty around them.
		private function maskShape():Shape
		{
			var m:Shape = new Shape();
			fill(m.graphics, 0x0000ff, 5, 5, 32, 60);
			return m;
		}

		private function mask(parent:Sprite):Shape
		{
			var m:Shape = maskShape();
			parent.addChild(m);
			return m;
		}

		// Opaque at its left, clear at its right, 40 past x + 5, cached as a bitmap; in `parent`, if any.
		private function gradientMask(parent:Sprite, x:Number = 0, y:Number = 0):Shape
		{
			var m:Shape = new Shape();
			var box:Matrix = new Matrix();
			box.createGradientBox(40, 60, 0, x + 5, y + 5);
			m.graphics.beginGradientFill(GradientType.LINEAR, [0x0000ff, 0x0000ff], [1, 0], [0, 255], box);
			m.graphics.drawRect(x + 5, y + 5, 40, 60);
			m.graphics.endFill();
			m.cacheAsBitmap = true;
			if (parent)
			{
				parent.addChild(m);
			}

			return m;
		}
	}
}
