// What of dynamic classes AMF writes: an XMLList, dynamic by its class, has no
// table of dynamic properties, so it is an object of none, its class sealed.
package
{
	import flash.net.*;
	import flash.utils.ByteArray;

	function hex(b:ByteArray):String
	{
		var s:Array = [];
		for (var i:int = 0; i < b.length; i++)
		{
			s.push((b[i] < 16 ? "0" : "") + b[i].toString(16));
		}

		return s.join(" ");
	}

	function written(label:String, value:*):void
	{
		for each (var encoding:uint in [3, 0])
		{
			var b:ByteArray = new ByteArray();
			b.objectEncoding = encoding;
			try
			{
				b.writeObject(value);
				b.position = 0;
				var back:* = b.readObject();
				trace(label, encoding, hex(b), typeof back, back is XMLList);
			}
			catch (e:Error)
			{
				trace(label, encoding, e);
			}
		}
	}

	written("empty list", new XMLList());
	written("list", <><a/><b/></>);
	written("in an object", {list: <><a/><b/></>});
	written("in an array", [new XMLList("<a/>")]);
	written("pattern", /ab/g);
	written("function", function():void {});
	written("class", String);
	written("namespace", new Namespace("a", "b"));
	written("name", new QName("a", "b"));
}
