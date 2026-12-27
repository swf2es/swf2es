// A Proxy as writeObject writes one: its sealed properties, and where its
// class is dynamic, what its nextNameIndex, nextName and nextValue list.
package
{
	import flash.utils.Proxy;
	import flash.utils.flash_proxy;
	use namespace flash_proxy;
	public dynamic class Listed extends Proxy
	{
		public var sealed:int = 7;
		private var names:Array;
		private var values:Array;
		public function Listed(names:Array, values:Array)
		{
			this.names = names;
			this.values = values;
		}
		override flash_proxy function nextNameIndex(index:int):int
		{
			trace("  nextNameIndex", index);
			return index < names.length ? index + 1 : 0;
		}
		override flash_proxy function nextName(index:int):String
		{
			trace("  nextName", index);
			return names[index - 1];
		}
		override flash_proxy function nextValue(index:int):*
		{
			trace("  nextValue", index);
			return values[index - 1];
		}
	}
}
package
{
	public class Fixed extends Listed
	{
		public function Fixed(names:Array, values:Array)
		{
			super(names, values);
		}
	}
}
import flash.utils.*;

function bytes(o:*):String
{
	var b:ByteArray = new ByteArray();
	b.writeObject(o);
	var s:Array = [];
	for (var i:int = 0; i < b.length; i++)
	{
		s.push(b[i].toString(16));
	}
	b.position = 0;
	var read:* = b.readObject();
	var names:Array = [];
	for (var k:String in read)
	{
		names.push(k + "=" + read[k]);
	}
	return s.join(" ") + " | " + names.sort();
}

function t(name:String, f:Function):void
{
	try
	{
		trace(name, f());
	}
	catch (e:*)
	{
		trace(name, "threw", String(e).substr(0, 30));
	}
}

var names:Array = ["one", "two", "", "f", "4", null, "inner"];
var values:Array = [1, "2", "empty", function() {}, undefined, 6, {a: 1}];
for each (var c:Class in [Listed, Fixed])
{
	t("AMF3", function() { return bytes(new c(names, values)); });
	t("AMF3 none", function() { return bytes(new c([], [])); });
}
