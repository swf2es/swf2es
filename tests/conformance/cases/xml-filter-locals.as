// x.(...) where x is a parameter or a local: checkfilter leaves the value
// it checks on the stack, where the compiler had written nothing, the
// stack's being a copy of the local's, so that the filter found nothing.
var doc:XML = <a><b i="1"/><b i="2">t</b><c i="3"><b i="4"/></c></a>;

function parameters(x:XML, l:XMLList, o:*):void
{
	trace("list", l.(@i == 2).toXMLString());
	trace("xml", x.(b.length() == 2).length(), x.(b.length() == 3).length());
	trace("untyped", o.(@i == 1).length());
	trace("descendants", x..b.(@i > 1).length());
}

function locals(x:XML):void
{
	var l:XMLList = x.b;
	var o:* = l;
	var same:XMLList = l.(true);
	trace("typed", l.(@i == 1).toXMLString());
	trace("untyped", o.(@i == 2).toXMLString());
	trace("both", l.(@i == 1).length() + o.(@i == 1).length());
	trace("assigned", same.length(), l.length());
	l = l.(@i == 2);
	trace("to itself", l.toXMLString());
	l.(@i == 2).@seen = "yes";
	trace("written", x.b[1].@seen);
	for each (var e:XML in x.*)
	{
		trace("each", e.(@i == 3).length());
	}
}

function chosen(l:XMLList, wanted:int):void
{
	trace("chained", l.(@i > 0).(@i == wanted).@i);
	trace("choice", (wanted > 1 ? l : null).(@i == wanted).length());
}

function refused(v:*):void
{
	try
	{
		v.(true);
		trace("no error");
	}
	catch (e:Error)
	{
		trace(e.name, e.errorID);
	}
}

parameters(doc, doc.b, doc.b);
locals(doc.copy());
chosen(doc.b, 2);
refused(5);
refused({});
refused(null);
refused(undefined);
refused("text");
