// What hitTest and hitTestPoint find by an object's shape where masks and
// scrolls clip it, its own and those above it, in AVM1 movies that Loaders
// hold and in AS3; and the spaces AVM1's points are in there, the main SWF's
// root moved and the movies' holders with it (cases/scripting.ts has them).
package
{
	import flash.display.DisplayObject;
	import flash.display.Loader;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Rectangle;
	import flash.system.LoaderContext;
	import flash.utils.ByteArray;
	import flash.utils.getDefinitionByName;

	public class HitHosted extends Sprite
	{
		private var movies:Array = ["Plain", "LoaderMask", "HolderMask", "HolderScroll", "LoaderScroll", "OwnMask", "ParentMask", "ParentScroll", "Scaled", "OnStage", "OffStage"];
		private var sprites:Array = [];
		private var kept:Array = [];
		private var frames:int = 0;

		public function HitHosted()
		{
			x = 30;
			y = 5;

			for (var i:int = 0; i < movies.length; i++)
			{
				var context:LoaderContext = new LoaderContext();
				context.allowCodeImport = true;
				var loader:Loader = new Loader();
				loader.loadBytes(new (getDefinitionByName(movies[i]))() as ByteArray, context);
				hold(i, loader, 0);
				var sprite:Sprite = new Sprite();
				sprite.addChild(box(40));
				sprites.push(sprite);
				hold(i, sprite, 100);
			}

			addEventListener(Event.ENTER_FRAME, frame);
		}

		private function box(width:int):Shape
		{
			var shape:Shape = new Shape();
			shape.graphics.beginFill(0x00ff00);
			shape.graphics.drawRect(0, 0, width, 40);
			return shape;
		}

		/** Puts `inner` at (100, y) in a holder of its own, clipped to its left half as the `i`th movie is. */
		private function hold(i:int, inner:DisplayObject, y:int):void
		{
			var holder:Sprite = new Sprite();
			holder.x = 100;
			holder.y = y;
			switch (movies[i])
			{
				case "OnStage":
					inner.x = 100;
					inner.y = y;
					stage.addChild(inner);
					return;
				case "OffStage":
					kept.push(holder);
					break;
				case "Scaled":
					holder.scaleX = 2;
				default:
					addChild(holder);
			}

			holder.addChild(inner);
			switch (movies[i])
			{
				case "LoaderMask":
				case "HolderMask":
					var half:Shape = box(20);
					half.x = 100;
					half.y = y;
					addChild(half);
					(movies[i] == "LoaderMask" ? inner : holder).mask = half;
					break;
				case "HolderScroll":
					holder.scrollRect = new Rectangle(0, 0, 20, 40);
					break;
				case "LoaderScroll":
					inner.scrollRect = new Rectangle(0, 0, 20, 40);
					break;
			}
		}

		private function frame(event:Event):void
		{
			// The movies have asked by then. AIR has AS3's points on the stage, Flash Player 32 in the root's space.
			if (++frames == 10)
			{
				x = 0;
				y = 0;
			}

			if (frames != 12)
			{
				return;
			}

			for (var i:int = 0; i < sprites.length; i++)
			{
				var found:String = "";
				for each (var at:int in[105, 125, 135, 145, 155, 165, 175])
				{
					found += sprites[i].hitTestPoint(at, 110, true) ? "1" : "0";
				}

				trace("AS3 " + movies[i] + " " + found);
			}
		}
	}
}
