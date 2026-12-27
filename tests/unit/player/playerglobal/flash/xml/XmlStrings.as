package
{
	import flash.display.Sprite;
	import flash.xml.XMLDocument;
	import flash.xml.XMLNode;

	public class XmlStrings extends Sprite
	{
		public function XmlStrings()
		{
			var document:XMLDocument = new XMLDocument();
			document.nodeName = "own";
			document.attributes = {a: 1};
			trace("empty", document);
			document.xmlDecl = "<?xml version=\"1.0\"?>";
			document.docTypeDecl = "<!DOCTYPE r>";
			trace("declared", document);
			document.appendChild(new XMLNode(3, "a<b"));
			trace("of text", document);

			document = new XMLDocument("<r><a/><b/><c/></r>");
			const root:XMLNode = document.firstChild;
			root.childNodes.reverse();
			trace("reversed", document, root.childNodes);
			root.firstChild.nextSibling = root.lastChild;
			trace("skipped", document, root.childNodes.length);
			root.firstChild = null;
			trace("no first", document, root.hasChildNodes(), root.childNodes.length);

			const node:XMLNode = new XMLNode(1, "e");
			node.nodeName = null;
			node.appendChild(new XMLNode(3, "t<t"));
			trace("no name", node);
			node.nodeType = 3;
			trace("text of null", "[" + node + "]");
		}
	}
}
