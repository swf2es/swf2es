// Methods with no parameters, or only primitive and untyped ones, called
// through every path: calls the compiler binds, which pass a count the
// method takes, their arguments converted already, and those it does not,
// through *, a closure, apply and call, which must still count and convert
// them as the method's entry does (ArgumentError 1063, and a valueOf that
// runs only once the count is right). Getters and setters, bound and by
// name; constructors, by new of a known class and of one held untyped, and
// super(); statics; overrides called through the base's type and an
// interface; super calls, getters and setters; optional parameters given
// and left out; methods with a rest or arguments, which count on entry
// still; one that sets the default XML namespace and one that reads it;
// and an override of a method of another ABC, builtin's Error.
package
{
	public interface Sized
	{
		function add(n:int):int;
		function get size():int;
		function label(s:String, k:Number = 1):String;
	}
}
package
{
	public class Box implements Sized
	{
		public var n:int;
		public var name:String;
		public function Box(start:int = 0, name:String = "box")
		{
			n = start;
			this.name = name;
		}
		public function add(n:int):int
		{
			this.n += n;
			return this.n;
		}
		public function get size():int
		{
			return n;
		}
		public function set size(v:int):void
		{
			n = v;
		}
		public function label(s:String, k:Number = 1):String
		{
			return name + ":" + s + "*" + k;
		}
		public function none():String
		{
			return "none " + name;
		}
		public function mixed(a:Number, b:uint, c:Boolean, d:String, e:Object, f:*):String
		{
			return [a, b, c, d, e, f].join("|");
		}
		public function rest(a:int, ...more):int
		{
			return a + more.length;
		}
		public function counted(a:int):int
		{
			return a * 10 + arguments.length;
		}
		public static function twice(x:Number):Number
		{
			return x * 2;
		}
		public function xmlSet(s:String):String
		{
			default xml namespace = "urn:box";
			return s + " " + new XML("<a/>").name();
		}
		public function xmlRead(x:XML):String
		{
			return String(x.b);
		}
		public function loop(times:int):Number
		{
			var sum:Number = 0;
			for (var i:int = 0; i < times; i++)
			{
				sum += size + twice(i);
			}
			return sum;
		}
	}
}
package
{
	public class Big extends Box
	{
		public function Big()
		{
			super(5, "big");
		}
		override public function add(n:int):int
		{
			return super.add(n * 2) + 1000;
		}
		override public function get size():int
		{
			return super.size + 100;
		}
		override public function set size(v:int):void
		{
			super.size = v + 1;
		}
		override public function label(s:String, k:Number = 3):String
		{
			return "big " + super.label(s, k);
		}
		public function superNone():String
		{
			return super.none();
		}
	}
}
package
{
	public class Failure extends Error
	{
		public function Failure(message:String)
		{
			super(message, 7);
		}
		override public function getStackTrace():String
		{
			return "no stack for " + message;
		}
	}
}

function probe(name:String, f:Function):void
{
	try
	{
		trace(name, f());
	}
	catch (e:Error)
	{
		trace(name, e.errorID, e);
	}
}

var log:Array = [];
var loud:Object = {valueOf: function():Number
	{
		log.push("valueOf");
		return 4.5;
	}, toString: function():String
	{
		log.push("toString");
		return "loud";
	}};
var nothing:* = undefined;
var k:Box = new Box(1, "k");
var b:Box = new Big();
var u:* = k;
var ub:* = b;
var sized:Sized = b;
var C:Class = Box;
var D:* = Big;
var S:* = Box;
var failure:Error = new Failure("broken");
var plain:XML = <a><b>plain</b></a>;
for (var i:int = 0; i < 3; i++)
{
	log.length = 0;
	probe("bound add " + i, function():*
		{
			return k.add(i);
		});
	probe("bound none " + i, function():*
		{
			return k.none();
		});
	probe("bound size " + i, function():*
		{
			k.size = i + 3;
			return k.size;
		});
	probe("bound label " + i, function():*
		{
			return k.label("a") + " " + k.label("b", i);
		});
	probe("bound mixed " + i, function():*
		{
			return k.mixed(i, i, true, "s", null, nothing);
		});
	probe("bound mixed converted " + i, function():*
		{
			log.length = 0;
			return k.mixed(loud, 3, loud, "d", nothing, loud) + " " + log;
		});
	probe("bound static " + i, function():*
		{
			return Box.twice(i + 0.5);
		});
	probe("bound loop " + i, function():*
		{
			return k.loop(4 + i);
		});
	probe("override " + i, function():*
		{
			return b.add(i) + " " + b.size + " " + b.label("o") + " " + b.label("p", 2);
		});
	probe("override setter " + i, function():*
		{
			b.size = i;
			return b.size;
		});
	probe("super none " + i, function():*
		{
			return Big(b).superNone();
		});
	probe("interface " + i, function():*
		{
			return sized.add(1) + " " + sized.size + " " + sized.label("i");
		});
	probe("untyped add " + i, function():*
		{
			return u.add("7") + " " + u.add(2.9);
		});
	probe("untyped add too few " + i, function():*
		{
			return u.add();
		});
	probe("untyped add too many " + i, function():*
		{
			return u.add(1, 2);
		});
	probe("untyped none too many " + i, function():*
		{
			return u.none(1);
		});
	probe("untyped label too many " + i, function():*
		{
			return u.label("a", 1, 2);
		});
	probe("untyped label too few " + i, function():*
		{
			return u.label();
		});
	probe("untyped mixed " + i, function():*
		{
			log.length = 0;
			return u.mixed(loud, "12", 0, 12, nothing, loud) + " " + log;
		});
	probe("untyped mixed too few " + i, function():*
		{
			log.length = 0;
			try
			{
				return u.mixed(loud, loud);
			}
			finally
			{
				trace("  log", log);
			}
		});
	probe("untyped getter " + i, function():*
		{
			return u.size + " " + ub.size;
		});
	probe("untyped setter " + i, function():*
		{
			u.size = "9";
			ub.size = loud;
			return u.size + " " + ub.size;
		});
	probe("untyped override too many " + i, function():*
		{
			return ub.add(1, 2);
		});
	probe("untyped static " + i, function():*
		{
			return S.twice("3") + " " + S.twice(loud);
		});
	probe("untyped static too few " + i, function():*
		{
			return S.twice();
		});
	probe("closure " + i, function():*
		{
			var f:Function = k.add;
			var g:Function = k.none;
			return f("2") + " " + g() + " " + f.length + " " + g.length;
		});
	probe("closure too many " + i, function():*
		{
			var g:Function = k.none;
			return g(1);
		});
	probe("closure too few " + i, function():*
		{
			var f:Function = b.add;
			return f();
		});
	probe("apply " + i, function():*
		{
			return k.label.apply(null, ["x", "5"]) + " " + b.label.apply(null, ["y"]);
		});
	probe("apply too many " + i, function():*
		{
			return k.none.apply(null, [1, 2]);
		});
	probe("call too few " + i, function():*
		{
			return k.mixed.call(null, 1, 2, 3);
		});
	probe("call static too many " + i, function():*
		{
			return Box.twice.call(null, 1, 2);
		});
	probe("new " + i, function():*
		{
			var x:Box = new Box();
			var y:Box = new Box(i);
			var z:Box = new Box(i, "z");
			return x.n + x.name + " " + y.n + y.name + " " + z.n + z.name;
		});
	probe("new untyped " + i, function():*
		{
			var x:Box = new C("4", 5);
			return x.n + x.name + " " + new D().size;
		});
	probe("new untyped too many " + i, function():*
		{
			return new C(1, "a", 3);
		});
	probe("new untyped subclass too many " + i, function():*
		{
			return new D(1);
		});
	probe("rest " + i, function():*
		{
			return k.rest(1) + " " + k.rest(1, 2, 3) + " " + u.rest(1, 2);
		});
	probe("rest too few " + i, function():*
		{
			return u.rest();
		});
	probe("arguments " + i, function():*
		{
			return k.counted(2) + " " + u.counted("3");
		});
	probe("arguments too many " + i, function():*
		{
			return u.counted(1, 2);
		});
	probe("xml set " + i, function():*
		{
			return k.xmlSet("s") + " " + new XML("<a/>").name();
		});
	probe("xml set too few " + i, function():*
		{
			return u.xmlSet();
		});
	probe("xml read " + i, function():*
		{
			default xml namespace = "urn:outer";
			return k.xmlRead(plain) + "," + u.xmlRead(plain) + "," + plain.b;
		});
	probe("xml read too many " + i, function():*
		{
			return u.xmlRead(<a/>, 1);
		});
	probe("other ABC " + i, function():*
		{
			return failure.getStackTrace() + " " + failure.errorID + " " + Error.getErrorMessage(1063);
		});
	probe("other ABC too many " + i, function():*
		{
			var e:* = failure;
			return e.getStackTrace(1);
		});
}
