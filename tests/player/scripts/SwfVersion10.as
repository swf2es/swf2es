package
{
	import flash.display.Sprite;

	// What a SWF of version 10 keeps of its player's bugs, which later ones lose.
	public class SwfVersion10 extends Sprite
	{
		public function SwfVersion10()
		{
			XML.prettyPrinting = false;
			var x:XML = <r><a/><b/></r>;
			x.appendChild("<c>1</c>");
			trace("a string is text", x.toXMLString());

			x = <r><a/><b/></r>;
			x.appendChild(x.a[0]);
			trace("a child put last", x.toXMLString());
			x.prependChild(x.b[0]);
			trace("put first", x.toXMLString());
			x.insertChildAfter(x.a[0], x.b[0]);
			trace("put after", x.toXMLString());

			var other:XML = <s/>;
			other.appendChild(x.a[0]);
			trace("put elsewhere", x.toXMLString(), other.toXMLString(), other.a[0].parent() === other);

			var one:Vector.<int> = Vector.<int>([1]);
			trace("concat", one.concat(Vector.<int>([2, 3]), Vector.<int>([4]), Vector.<int>([5])));

			for each (var n:Number in [0, 0.3, 0.5, 0.95, 0.06, 0.006, 0.0006, 1.5, 12.345])
			{
				trace("toFixed", n, n.toFixed(0), n.toFixed(1), n.toFixed(2), (-n).toFixed(0));
			}
		}
	}
}
