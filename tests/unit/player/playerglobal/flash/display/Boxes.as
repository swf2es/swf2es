package
{
	import flash.display.*;
	import flash.geom.*;
	import flash.text.TextField;

	// What scripts read of turned objects within turned objects.
	public class Boxes extends Sprite
	{
		private static function placed(d:DisplayObject, a:Number, b:Number, c:Number, e:Number, x:Number, y:Number):DisplayObject
		{
			d.transform.matrix = new Matrix(a, b, c, e, x, y);
			return d;
		}

		private static function rect(r:Rectangle):String
		{
			return [r.x, r.y, r.width, r.height].join(" ");
		}

		private const _far:Sprite = new Sprite();

		public function Boxes()
		{
			const above:Sprite = new Sprite();
			const back:Sprite = new Sprite();
			const square:Shape = new Shape();
			square.graphics.beginFill(0);
			square.graphics.drawRect(-10, -10, 20, 20);
			placed(above, 0.6, 0.8, -0.8, 0.6, 31.35, 12.65);
			placed(back, 0.6, -0.8, 0.8, 0.6, 1.05, 2.2);
			placed(square, 0.8, 0.6, -0.6, 0.8, 5.15, 7.7);
			back.addChild(square);
			above.addChild(back);
			addChild(above);
			addChild(_far);
			placed(_far, 1.1, 0.35, -0.2, 0.9, -3.3, 8.45);
			show("square", square);
			show("back", back);
			show("above", above);

			const other:Shape = new Shape();
			other.graphics.beginFill(0);
			other.graphics.drawRect(0, 0, 30, 7);
			placed(other, 0.7, 0.7, -0.7, 0.7, 12.4, -20.6);
			back.addChild(other);
			show("two", back);
			back.width = 61.3;
			show("width set", back);
			above.height = 40;
			show("height set", above);

			const nothing:Sprite = new Sprite();
			placed(nothing, 0.6, 0.8, -0.8, 0.6, 3, 4);
			back.addChild(nothing);
			show("nothing", nothing);
			show("with nothing", back);

			const bitmap:Bitmap = new Bitmap(new BitmapData(20, 10));
			above.addChild(placed(bitmap, 0.6, 0.8, -0.8, 0.6, 3.3, -40.45));
			show("bitmap", bitmap);

			above.removeChild(back);
			show("off the list", back);

			const third:Shape = new Shape();
			third.scaleX = 1 / 3;
			trace("a third", third.scaleX, third.transform.matrix.a);
		}

		private function show(name:String, d:DisplayObject):void
		{
			const m:Matrix = d.transform.concatenatedMatrix;
			trace(name, "size", d.width, d.height, "own", rect(d.getBounds(d)));
			trace(name, "parent", d.parent ? rect(d.getBounds(d.parent)) : null, "far", rect(d.getBounds(_far)));
			trace(name, "pixels", rect(d.transform.pixelBounds), "matrix", m.a, m.b, m.c, m.d, m.tx, m.ty);
		}
	}
}
