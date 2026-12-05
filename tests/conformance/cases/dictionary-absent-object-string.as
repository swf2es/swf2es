// `in` a Dictionary with an object key it does not have, whose string,
// looked for on the prototypes, Object.prototype.toString gives, unless
// the key's class, the key itself or a prototype before Object.prototype
// gives it another toString, or a script replaced Object.prototype's: each
// toString that runs traces, and the strings the builtin gives, "[object
// Name]" by the key's class, are put on the prototypes and taken off. Then
// keys whose toString is another: a Proxy, XML, Date, Error, RegExp, Vectors,
// a class and the global object; toStrings that throw or are no function;
// a var or a setter named toString; and the builtin under another name.
package pkg
{
	public class Packaged
	{
	}
}

import flash.utils.Dictionary;
import flash.utils.Proxy;
import flash.utils.flash_proxy;
import pkg.Packaged;

class Plain
{
}

class Sub extends Plain
{
}

class Declares
{
	public function toString():String
	{
		trace("  Declares.toString");
		return "declared";
	}
}

class Inherits extends Declares
{
}

class Getter
{
	public function get toString():Function
	{
		trace("  Getter.get toString");
		return function():String
		{
			return "got";
		};
	}
}

dynamic class Open
{
}

class Traced extends Proxy
{
	override flash_proxy function callProperty(name:*, ...rest):*
	{
		trace("  Traced.callProperty", name);
		return "proxied";
	}

	override flash_proxy function getProperty(name:*):*
	{
		trace("  Traced.getProperty", name);
		return undefined;
	}

	override flash_proxy function hasProperty(name:*):Boolean
	{
		trace("  Traced.hasProperty", name);
		return false;
	}
}

class Throws
{
	public function toString():String
	{
		trace("  Throws.toString");
		throw new Error("thrown", 7);
	}
}

class VarToString
{
	public var toString:Function = function():String
	{
		trace("  VarToString.toString");
		return "var";
	};
}

class SetterOnly
{
	public function set toString(f:Function):void
	{
		trace("  SetterOnly.set toString");
	}
}

class Unset
{
}

class Three
{
}

class Locale
{
}

function probe(label:String, f:Function):void
{
	try
	{
		trace(label, f());
	}
	catch (e:Error)
	{
		trace(label, "error", e.errorID);
	}
}

var builtin:Function = Object.prototype.toString;
var global:Object = this;

// Object.prototype.toString put back by assignment is enumerable, so this
// for each reaches it after the two elements: a third pass, a weak one.
for each (var weak:Boolean in [false, true])
{
	trace(weak ? "weak" : "strong");
	var d:Dictionary = new Dictionary(weak);
	var held:Object = {};
	d[held] = 1;

	probe("object", function():*
		{
			return {} in d;
		});
	probe("plain", function():*
		{
			return new Plain() in d;
		});
	probe("sub", function():*
		{
			return new Sub() in d;
		});
	probe("declares", function():*
		{
			return new Declares() in d;
		});
	probe("inherits", function():*
		{
			return new Inherits() in d;
		});
	probe("getter", function():*
		{
			return new Getter() in d;
		});

	// The builtin's strings on the prototypes.
	Object.prototype["[object Plain]"] = 1;
	Dictionary.prototype["[object Sub]"] = 1;
	Object.prototype["declared"] = 1;
	probe("plain on Object.prototype", function():*
		{
			return new Plain() in d;
		});
	probe("sub on Dictionary.prototype", function():*
		{
			return new Sub() in d;
		});
	probe("object not there", function():*
		{
			return {} in d;
		});
	probe("declares on Object.prototype", function():*
		{
			return new Declares() in d;
		});
	delete Object.prototype["[object Plain]"];
	delete Dictionary.prototype["[object Sub]"];
	delete Object.prototype["declared"];
	probe("plain gone", function():*
		{
			return new Plain() in d;
		});
	probe("sub gone", function():*
		{
			return new Sub() in d;
		});

	// A toString on the key, on its class's prototype, and the builtin's
	// put on its class's prototype.
	var own:Open = new Open();
	own.toString = function():String
	{
		trace("  own toString");
		return "[object Object]";
	};
	probe("own", function():*
		{
			return own in d;
		});
	Plain.prototype.toString = function():String
	{
		trace("  Plain.prototype.toString");
		return "[object Plain]";
	};
	probe("plain prototype", function():*
		{
			return new Plain() in d;
		});
	probe("sub through plain prototype", function():*
		{
			return new Sub() in d;
		});
	Plain.prototype.toString = builtin;
	Object.prototype["[object Sub]"] = 1;
	probe("sub with the builtin on plain prototype", function():*
		{
			return new Sub() in d;
		});
	delete Object.prototype["[object Sub]"];
	delete Plain.prototype.toString;

	// A function's instance, its prototype an object of the builtin's, then
	// of its own toString.
	var Made:Function = function():void
	{
	};
	var made:Object = new Made();
	probe("made", function():*
		{
			return made in d;
		});
	Made.prototype.toString = function():String
	{
		trace("  Made.prototype.toString");
		return "made";
	};
	probe("made with toString", function():*
		{
			return made in d;
		});

	// Object.prototype.toString replaced, taken away, and put back.
	Object.prototype.toString = function():String
	{
		trace("  replaced toString");
		return "[object Object]";
	};
	probe("object replaced", function():*
		{
			return {} in d;
		});
	probe("plain replaced", function():*
		{
			return new Plain() in d;
		});
	probe("held replaced", function():*
		{
			return held in d;
		});
	delete Object.prototype.toString;
	probe("object without toString", function():*
		{
			return {} in d;
		});
	Object.prototype.toString = builtin;
	probe("object restored", function():*
		{
			return {} in d;
		});
	probe("plain restored", function():*
		{
			return new Plain() in d;
		});

	// A Proxy, whose names go through its flash_proxy methods.
	probe("proxy", function():*
		{
			return new Traced() in d;
		});

	// Builtins with toStrings of their own.
	probe("xml", function():*
		{
			return new XML("<a/>") in d;
		});
	probe("xml list", function():*
		{
			return new XMLList("<a/><b/>") in d;
		});
	probe("date", function():*
		{
			return new Date(0) in d;
		});
	probe("error", function():*
		{
			return new Error("e") in d;
		});
	probe("regexp", function():*
		{
			return /a/g in d;
		});
	probe("vector of int", function():*
		{
			return new <int>[1, 2] in d;
		});
	Object.prototype["[object Packaged]"] = 1;
	Object.prototype["1,2"] = 1;
	probe("vector of int on Object.prototype", function():*
		{
			return new <int>[1, 2] in d;
		});
	probe("vector of a packaged class", function():*
		{
			var packaged:Vector.<Packaged> = new Vector.<Packaged>();
			packaged.push(new Packaged());
			return packaged in d;
		});
	probe("packaged", function():*
		{
			return new Packaged() in d;
		});
	delete Object.prototype["[object Packaged]"];
	delete Object.prototype["1,2"];
	probe("packaged gone", function():*
		{
			return new Packaged() in d;
		});

	// A class, and the global object.
	probe("class", function():*
		{
			return Plain in d;
		});
	Object.prototype["[class Plain]"] = 1;
	probe("class on Object.prototype", function():*
		{
			return Plain in d;
		});
	delete Object.prototype["[class Plain]"];
	probe("global", function():*
		{
			return global in d;
		});
	Object.prototype["[object global]"] = 1;
	probe("global on Object.prototype", function():*
		{
			return global in d;
		});
	delete Object.prototype["[object global]"];

	// A toString that throws, ones that are no function, and other
	// bindings named toString.
	probe("throws", function():*
		{
			return new Throws() in d;
		});
	Unset.prototype.toString = undefined;
	probe("prototype toString undefined", function():*
		{
			return new Unset() in d;
		});
	delete Unset.prototype.toString;
	Three.prototype.toString = 3;
	probe("prototype toString 3", function():*
		{
			return new Three() in d;
		});
	delete Three.prototype.toString;
	var unsetOwn:Open = new Open();
	unsetOwn.toString = undefined;
	probe("own toString undefined", function():*
		{
			return unsetOwn in d;
		});
	probe("var toString", function():*
		{
			return new VarToString() in d;
		});
	probe("setter only", function():*
		{
			return new SetterOnly() in d;
		});

	// The builtin under another name.
	Locale.prototype.toString = Object.prototype.toLocaleString;
	Object.prototype["[object Locale]"] = 1;
	probe("toLocaleString", function():*
		{
			return new Locale() in d;
		});
	delete Object.prototype["[object Locale]"];
	delete Locale.prototype.toString;

	// A sealed key while Object.prototype.toString is taken away.
	delete Object.prototype.toString;
	probe("plain without toString", function():*
		{
			return new Plain() in d;
		});
	Object.prototype.toString = builtin;
	probe("plain with toString again", function():*
		{
			return new Plain() in d;
		});
}
