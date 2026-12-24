package
{
	import flash.display.BitmapData;
	import flash.display.GradientType;
	import flash.display.Graphics;
	import flash.display.GraphicsPathWinding;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Matrix;

	/**
	 * Fills of one contour that crosses itself some 200,000 times, too often
	 * for each crossing to be made a vertex: a solid one by lineTo, a bitmap
	 * by drawPath non-zero, and a gradient that masks what it is drawn over.
	 * Each is a square with a bar within it wound again, bare by even-odd,
	 * and thousands of chords gone over there and back, which cover nothing
	 * by either rule, so that every pixel is Flash's.
	 */
	public class DearFills extends Sprite
	{
		private const commands:Vector.<int> = new Vector.<int>();
		private const data:Vector.<Number> = new Vector.<Number>();
		private var seed:uint = 7;

		public function DearFills()
		{
			walk();
			const solid:Graphics = place(0);
			solid.beginFill(0x2040a0);
			solid.moveTo(data[0], data[1]);
			for (var i:int = 2; i < data.length; i += 2)
			{
				solid.lineTo(data[i], data[i + 1]);
			}

			const bitmap:Graphics = place(1);
			bitmap.beginBitmapFill(new BitmapData(8, 8, false, 0xffa02040));
			bitmap.drawPath(commands, data, GraphicsPathWinding.NON_ZERO);
			const under:Graphics = place(2);
			under.beginFill(0x208040);
			under.drawRect(-8, 4, 56, 24);
			const gradient:Graphics = place(2);
			const across:Matrix = new Matrix();
			across.createGradientBox(40, 40);
			gradient.beginGradientFill(GradientType.LINEAR, [0xff0000, 0x0000ff], [1, 1], [0, 255], across);
			gradient.drawPath(commands, data);
			getChildAt(2).mask = getChildAt(3);
			addEventListener(Event.ENTER_FRAME, step);
		}

		private function step(e:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, step);
			trace(hits(0), hits(1), hits(3));
		}

		private function place(column:int):Graphics
		{
			const art:Shape = new Shape();
			art.x = column * 64 + 12;
			art.y = 12;
			addChild(art);
			return art.graphics;
		}

		/** Whether each drawing is hit left of its bar, in it and outside the square. */
		private function hits(child:int):String
		{
			const art:Shape = getChildAt(child) as Shape;
			return [8.5, 20.5, 50.5].map(function(x:Number, ...rest):Boolean
			{
				return art.hitTestPoint(art.x + x, art.y + 20.5, true);
			}).join();
		}

		private function random():Number
		{
			seed = seed * 16807 % 2147483647;
			return seed / 2147483647;
		}

		private function walk():void
		{
			data.push(0, 0, 0, 40, 40, 40, 40, 0, 0, 0, 16, 0, 16, 40, 24, 40, 24, 0, 0, 0);
			const from:int = data.length;
			for (var i:int = 0; i < 4000; i++)
			{
				data.push(i * 36 / 4000 + random() * 4, (i % 2) * 36 + random() * 4);
			}

			for (i = data.length - 2; i >= from; i -= 2)
			{
				data.push(data[i], data[i + 1]);
			}

			commands.push(1);
			while (commands.length < data.length / 2)
			{
				commands.push(2);
			}
		}
	}
}
