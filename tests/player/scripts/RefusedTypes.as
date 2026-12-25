// Values of the wrong type given to what is typed: natives' parameters and
// setters by calls the compiler cannot bind, by closures and by calls it
// binds, variables, Vectors, E4X on what is not XML. Each line is the
// error's text as the debugger player gives it, the address of an object
// left out, and twice the method its stack begins with.
package
{
	import flash.display.*;
	import flash.events.Event;
	import flash.geom.*;
	import flash.media.Sound;
	import flash.net.*;
	import flash.text.*;
	import flash.text.engine.*;
	import flash.utils.*;

	public class RefusedTypes extends Sprite
	{
		public function RefusedTypes()
		{
			super();
			natives();
			order();
			closures();
			values();
			vectors();
			xml();
		}

		public static function shared():void
		{
		}

		private function of(what:String, f:Function):void
		{
			try
			{
				const value:* = f();
				trace(what + ":", value === undefined ? "none" : value);
			}
			catch (e:Error)
			{
				trace(what + ":", hidden(String(e)));
			}
		}

		private function hidden(text:String):String
		{
			return text.replace(/@[0-9a-f]+/g, "@");
		}

		// The error and the method it came to: no native has a line of its own.
		private function called(e:Error):String
		{
			return hidden(e.getStackTrace().split("\n").slice(0, 2).join("\n"));
		}

		private function call(o:*, name:String, ...args):void
		{
			of(name, function():*
				{
					const result:* = o[name].apply(o, args);
					return result is DisplayObject ? "an object" : result;
				});
		}

		private function put(o:*, name:String, value:*):void
		{
			of(name + " =", function():*
				{
					o[name] = value;
				});
		}

		private function natives():void
		{
			const o:Object = {};
			const sprite:Sprite = new Sprite();
			const data:BitmapData = new BitmapData(4, 4);
			call(sprite, "addChild", o);
			call(sprite, "addChild", "text");
			call(sprite, "addChild", 5);
			call(sprite, "addChild", undefined);
			call(sprite, "addChild", data);
			call(sprite, "addChild");
			call(sprite, "addChildAt", o, 9);
			call(sprite, "addChildAt", o);
			call(sprite, "contains", o);
			call(sprite, "contains", null);
			call(sprite, "getBounds", new Point());
			call(sprite, "globalToLocal", o);
			call(sprite, "startDrag", false, o);
			call(sprite, "addEventListener", "x", o);
			call(sprite, "dispatchEvent", "x");
			call(sprite, "removeEventListener", "x", 5);
			put(sprite, "mask", o);
			put(sprite, "mask", new Shape());
			put(sprite, "hitArea", new Shape());
			put(sprite, "transform", o);
			put(sprite, "scrollRect", new Point());
			put(sprite, "scale9Grid", 5);
			put(sprite.transform, "matrix", o);
			call(sprite.graphics, "beginBitmapFill", o);
			call(sprite.graphics, "beginGradientFill", "linear", o);
			call(data, "draw", o);
			call(data, "draw", sprite, o);
			call(data, "copyPixels", data, o, o);
			call(data, "fillRect", o, 0);
			call(new TextField(), "setTextFormat", o);
			call(new ByteArray(), "writeBytes", o);
			call(new Loader(), "loadBytes", o);
			call(new Loader(), "load", o);
			call(new URLStream(), "load", o);
			call(new Sound(), "load", o);
			call(new Matrix(), "concat", o);
			call(new Rectangle(), "containsPoint", o);
			put(new TextBlock(), "content", o);
			of("new Bitmap", function():*
				{
					const type:Class = Bitmap;
					new type(o);
				});
		}

		// The arguments in turn, each converted whether or not a later one is refused.
		private function order():void
		{
			const sprite:* = new Sprite();
			const data:* = new BitmapData(4, 4);
			of("index left", function():*
				{
					sprite.addChildAt({}, read("index", 0));
				});
			of("lock read", function():*
				{
					sprite.startDrag(read("lock", 0), {});
				});
			of("two read", function():*
				{
					data.getPixel(read("x", 1), read("y", 1));
				});
		}

		private function read(name:String, value:int):Object
		{
			return {valueOf: function():int
				{
					trace("  read", name);
					return value;
				}
			};
		}

		private function closures():void
		{
			const add:Function = new Sprite().addChild;
			of("closure", function():*
				{
					add({});
				});
			of("applied", function():*
				{
					add.apply(null, [new Event("x")]);
				});
			of("definition", function():*
				{
					const define:Function = getDefinitionByName;
					define();
				});
			try
			{
				add({});
			}
			catch (e:Error)
			{
				trace(called(e));
			}
			try
			{
				const sprite:* = new Sprite();
				sprite.mask = {};
			}
			catch (e:Error)
			{
				trace(called(e));
			}
		}

		// A Point is what each of them is not.
		private function point(what:String, value:*):void
		{
			of(what, function():*
				{
					const converted:Point = value;
					return converted === null ? "null" : "a Point";
				});
		}

		private function values():void
		{
			point("null", null);
			point("Object", {});
			point("hidden class's", new Hidden());
			point("internal class's", new RefusedInternal());
			point("Array", []);
			point("empty string", "");
			point("quotes", "a\"b");
			point("Number", 1.5);
			point("-Infinity", -Infinity);
			point("uint", 4294967295);
			point("Boolean", true);
			point("Date", new Date(NaN));
			point("RegExp", /a/);
			point("Error", new Error("x"));
			point("class", Sprite);
			point("hidden class", Hidden);
			point("internal class", RefusedInternal);
			point("Class", Class);
			point("prototype", Sprite.prototype);
			point("function", function():void
				{
				});
			point("method", shared);
			point("native method", addChild);
			point("Namespace", new Namespace("a", "b"));
			point("Vector", new <Sprite>[]);
			point("Vector of ints", new <int>[]);
			point("Vector's class", Vector.<int>);
		}

		private function vectors():void
		{
			const o:* = {};
			of("to Vector.<int>", function():*
				{
					const v:Vector.<int> = o;
				});
			of("to Vector.<*>", function():*
				{
					const v:Vector.<*> = o;
				});
			of("to Vector.<Sprite>", function():*
				{
					const v:Vector.<Sprite> = o;
				});
			of("to Vector.<Vector.<int>>", function():*
				{
					const v:Vector.<Vector.<int>> = o;
				});
			of("pushed", function():*
				{
					const v:* = new <Sprite>[];
					v.push("abc");
				});
			of("missing", function():*
				{
					const v:* = new <Sprite>[];
					v.missing;
				});
			of("elements", function():*
				{
					const group:* = new GroupElement();
					group.setElements(new <Sprite>[]);
				});
			of("graphicsData", function():*
				{
					const graphics:* = new Sprite().graphics;
					graphics.drawGraphicsData([]);
				});
		}

		private function xml():void
		{
			const sprite:* = new Sprite();
			of("descendants of a Sprite", function():*
				{
					sprite..x;
				});
			of("a Sprite filtered", function():*
				{
					sprite.(x == 1);
				});
			of("a number filtered", function():*
				{
					const n:* = 4;
					n.(x == 1);
				});
			of("a Vector filtered", function():*
				{
					const v:* = new <int>[];
					v.(x == 1);
				});
		}
	}
}

// The unnamed package's own: no namespace to leave out of its name.
package
{
	internal class RefusedInternal
	{
	}
}

class Hidden
{
}
