// Untyped gets, sets and calls written in a loop, whose name's cache swf2es
// reads at the site (emit/objects/properties.zig), with variables read and
// written in place: each site must find on every kind of object what a
// lookup outside a loop does, as objects of other classes come through it
// and as properties, prototypes and classes change between its rounds.
import flash.utils.ByteArray;
import flash.utils.Dictionary;
import flash.utils.Proxy;
import flash.utils.flash_proxy;

namespace other = "urn:other";

interface Speaks
{
	function m(...rest):*;
}

class Untyped implements Speaks
{
	public var x:* = "untyped";
	public function m(...rest):*
	{
		return "Untyped's m of " + rest.length;
	}
}
class Typed
{
	public var x:int = 1;
	public function m(a:int, b:String = "b"):String
	{
		return "Typed's m " + a + " " + b;
	}
}
class TypedSub extends Typed
{
	override public function m(a:int, b:String = "b"):String
	{
		return "TypedSub's, over " + super.m(a, b);
	}
}
class Text
{
	public var x:String = "text";
	public var m:Function = function(...rest):String
	{
		return "Text's function " + (this === null) + rest.length;
	};
}
class Constant
{
	public const x:String = "constant";
	public const m:Function = null;
}
class Accessor
{
	protected var v_:* = "accessor";
	public function get x():*
	{
		return v_;
	}
	public function set x(v:*):void
	{
		v_ = v;
	}
	public function get m():Function
	{
		return function(...rest):String
		{
			return "got function " + rest.length;
		};
	}
}
class AccessorSub extends Accessor
{
	override public function get x():*
	{
		return "sub " + super.x;
	}
	override public function set x(v:*):void
	{
		super.x = "set " + v;
	}
}
class ReadOnly
{
	public function get x():String
	{
		return "read only";
	}
}
class WriteOnly
{
	public function set x(v:*):void
	{
		trace("  WriteOnly given", v);
	}
}
class Throws
{
	public function get x():*
	{
		throw new Error("get x");
	}
	public function set x(v:*):void
	{
		throw new Error("set x");
	}
	public function m(...rest):*
	{
		throw new Error("m");
	}
}
class Method
{
	public function x(...rest):String
	{
		return "Method's x";
	}
}
class Other
{
	other var x:String = "other's x";
	other function m():String
	{
		return "other's m";
	}
}
class Statics
{
	public static var x:* = "static";
	public static function m(...rest):String
	{
		return "static m " + rest.length;
	}
}
class Sealed
{
}
dynamic class Dynamic
{
	public var x:Number = 0.5;
}
dynamic class DynamicEmpty
{
}
dynamic class Asked extends Proxy
{
	override flash_proxy function getProperty(name:*):*
	{
		return "proxy get " + name;
	}
	override flash_proxy function setProperty(name:*, value:*):void
	{
		trace("  proxy set", name, value);
	}
	override flash_proxy function callProperty(name:*, ...rest):*
	{
		return "proxy call " + name + " " + rest;
	}
}

function failure(e:*):String
{
	return e is Error ? e.name + " " + (e.errorID || e.message) : "thrown " + e;
}

function kinds():Array
{
	var filled:Object = {x: "own", m: function(...rest):String
		{
			return "own function " + rest;
		}};
	var undefinedOwn:Object = {x: undefined, m: undefined};
	var dictionary:Dictionary = new Dictionary();
	dictionary.x = "dictionary's";
	return [
			new Untyped(), new Typed(), new TypedSub(), new Text(), new Constant(),
			new Accessor(), new AccessorSub(), new ReadOnly(), new WriteOnly(), new Throws(),
			new Method(), new Other(), Statics, new Sealed(), new Dynamic(),
			new DynamicEmpty(), new Asked(), filled, undefinedOwn, dictionary,
			<a x="attribute"><x>element</x></a>, [1, 2], new ByteArray(), function():void
		{
		}, 5, -1.5, true, "string", null, undefined
		];
}

const NAMES:Array = [
		"Untyped", "Typed", "TypedSub", "Text", "Constant",
		"Accessor", "AccessorSub", "ReadOnly", "WriteOnly", "Throws",
		"Method", "Other", "Statics", "Sealed", "Dynamic",
		"DynamicEmpty", "Asked", "filled", "undefinedOwn", "dictionary",
		"XML", "Array", "ByteArray", "Function", "int",
		"Number", "Boolean", "String", "null", "undefined"
	];

function shown(v:*):String
{
	return typeof v + " " + (v is Function ? "" : v);
}

// The same three outside a loop, for the loops' to be compared with.
function getOnce(o:*):*
{
	return o.x;
}
function setOnce(o:*, v:*):void
{
	o.x = v;
}
function callOnce(o:*, a:*):*
{
	return o.m(a);
}

function gets():void
{
	var all:Array = kinds();
	for (var round:int = 0; round < 3; round++)
	{
		for (var i:int = 0; i < all.length; i++)
		{
			var o:* = all[i];
			var found:String;
			var once:String;
			try
			{
				found = shown(o.x);
			}
			catch (e:*)
			{
				found = failure(e);
			}

			try
			{
				once = shown(getOnce(o));
			}
			catch (e:*)
			{
				once = failure(e);
			}

			if (round === 0 || found !== once)
			{
				trace("get", NAMES[i], found, found === once);
			}
		}
	}
}

function sets():void
{
	var all:Array = kinds();
	var values:Array = ["7.9", null, undefined, 3];
	for (var i:int = 0; i < all.length; i++)
	{
		for (var k:int = 0; k < values.length; k++)
		{
			var o:* = all[i];
			var after:String;
			try
			{
				o.x = values[k];
				after = shown(o.x);
			}
			catch (e:*)
			{
				after = failure(e);
			}

			trace("set", NAMES[i], values[k], after);
		}
	}
}

function calls():void
{
	var all:Array = kinds();
	for (var round:int = 0; round < 3; round++)
	{
		for (var i:int = 0; i < all.length; i++)
		{
			var o:* = all[i];
			var found:String;
			var once:String;
			try
			{
				found = shown(o.m(round));
			}
			catch (e:*)
			{
				found = failure(e);
			}

			try
			{
				once = shown(callOnce(o, round));
			}
			catch (e:*)
			{
				once = failure(e);
			}

			if (round === 0 || found !== once)
			{
				trace("call", NAMES[i], found, found === once);
			}
		}
	}
}

// Too few and too many arguments, and ones converted, of compiled and native methods.
function counts():void
{
	var typed:* = new Typed();
	var bytes:* = new ByteArray();
	var list:* = [3, 1, 2];
	for (var i:int = 0; i < 3; i++)
	{
		try
		{
			trace("one", typed.m("12.7"));
			trace("two", typed.m(true, 5));
			trace("none", typed.m());
		}
		catch (e:Error)
		{
			trace("none", failure(e));
		}

		try
		{
			typed.m(1, 2, 3);
		}
		catch (e:Error)
		{
			trace("three", failure(e));
		}

		try
		{
			bytes.writeByte("65");
			bytes.writeUTFBytes(12);
			trace("bytes", bytes.length, bytes);
			bytes.writeByte();
		}
		catch (e:Error)
		{
			trace("native none", failure(e));
		}

		try
		{
			bytes.writeByte(1, 2);
		}
		catch (e:Error)
		{
			trace("native two", failure(e));
		}

		trace("list", list.push(i, "x"), list.join("-"), list.slice(1, "3"), list.concat());
	}
}

// Closures read off an object: the same each time, and bound to it.
function closures():void
{
	var a:* = new Typed();
	var b:* = new TypedSub();
	for (var i:int = 0; i < 3; i++)
	{
		var f:* = a.m;
		var g:* = b.m;
		trace("closure", f === a.m, f === g, f(i), g.call(a, i));
		try
		{
			a.m = null;
		}
		catch (e:Error)
		{
			trace("method set", failure(e));
		}
	}
}

// What a site found, changed before it runs again.
function changes():void
{
	var o:* = new DynamicEmpty();
	var sealed:* = new Sealed();
	for (var i:int = 0; i < 12; i++)
	{
		switch (i)
		{
			case 1:
				o.x = "own";
				break;
			case 2:
				o.x = undefined;
				break;
			case 3:
				DynamicEmpty.prototype.x = "class's prototype";
				Sealed.prototype.x = "sealed's prototype";
				break;
			case 4:
				delete o.x;
				break;
			case 5:
				DynamicEmpty.prototype.x = undefined;
				break;
			case 6:
				delete DynamicEmpty.prototype.x;
				Object.prototype.x = "Object's";
				break;
			case 7:
				Sealed.prototype.x = function():String
				{
					return "called " + (this === sealed);
				};
				break;
			case 8:
				delete Sealed.prototype.x;
				break;
			case 9:
				delete Object.prototype.x;
				break;
			case 10:
				o.setPropertyIsEnumerable("x", false);
				o.x = "last";
				break;
		}

		trace("changed", i, shown(o.x), o.hasOwnProperty("x"));
		try
		{
			trace("  sealed", shown(sealed.x));
			trace("  sealed called", sealed.x());
		}
		catch (e:Error)
		{
			trace("  sealed", failure(e));
		}

		try
		{
			sealed.x = i;
		}
		catch (e:Error)
		{
			trace("  sealed set", failure(e));
		}
	}
}

// Names the code writes as strings, and of namespaces.
function names():void
{
	var all:Array = [new Untyped(), new Typed(), new Accessor(), {x: 1}, new Other()];
	use namespace other;

	for (var i:int = 0; i < all.length * 2; i++)
	{
		var o:* = all[i % all.length];
		try
		{
			o["x"] = o["x"] + 1;
			trace("string name", o["x"], o.x, o["m"] is Function);
			trace("other's", o.other::x);
		}
		catch (e:Error)
		{
			trace("other's", failure(e));
		}
	}
}

// The object, then the arguments and the value, are all evaluated before the
// lookup, once each.
function order():void
{
	var log:Array = [];
	function step(name:String, v:*):*
	{
		log.push(name);
		return v;
	}

	var holder:* = {a: new Untyped(), none: null};
	for (var i:int = 0; i < 2; i++)
	{
		step("object", holder.a).x = step("value", i);
		step("object", holder.a).m(step("first", 1), step("second", holder.a.m(holder.a.x)));
		try
		{
			step("null", holder.none).x = step("value", 1);
		}
		catch (e:Error)
		{
			log.push(failure(e));
		}

		try
		{
			step("undefined", holder.missing).m(step("argument", 1));
		}
		catch (e:Error)
		{
			log.push(failure(e));
		}

		// Arguments long enough that no engine is given them twice.
		var n:int = i + 3;
		holder.a.x = ((n * 7 + i) & 255) + ((n * 11 - i) & 127) + ((n ^ i) << 3) + (n - i) * 13;
		log.push(holder.a.m(((n * 7 + i) & 255) + ((n * 11 - i) & 127) + ((n ^ i) << 3), n * i), holder.a.x);
		// The register an update reads is the one it writes.
		var next:* = holder;
		next = next.a;
		next.x++;
		next.x += next.x;
		next = next.x;
		log.push(next);
	}

	trace("order", log.join(" | "));
}

gets();
sets();
calls();
counts();
closures();
changes();
names();
order();
