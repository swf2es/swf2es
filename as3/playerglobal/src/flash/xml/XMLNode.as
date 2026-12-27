// From Ruffle (https://github.com/ruffle-rs/ruffle), core/src/avm2/globals/flash/xml/XMLNode.as:
// MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
// _escapeXML renamed escapeXML, the player's native (packages/player/src/playerglobal/flash/xml/XMLDocument.ts).

package flash.xml
{
	import flash.xml.XMLNodeType;

	public class XMLNode
	{
		internal var _children:Array = [];

		public var nodeType:uint;

		private var _attributes:Object;

		public var nodeName:String;
		public var nodeValue:String;

		// [NA] parentNode, xChild and xSibling are settable in Flash. It makes no sense though and 100% would break things.
		// Oh well. Less work for us.
		public var parentNode:XMLNode;

		public var firstChild:XMLNode;
		public var lastChild:XMLNode;

		public var previousSibling:XMLNode;
		public var nextSibling:XMLNode;

		public function XMLNode(type:uint, input:String)
		{
			nodeType = type;
			if (type == XMLNodeType.ELEMENT_NODE)
			{
				nodeName = input;
			}
			else
			{
				nodeValue = input;
			}
		}

		public function get attributes():Object
		{
			if (this._attributes == null)
			{
				this._attributes = {};
			}
			return this._attributes;
		}

		public function set attributes(value:Object):void
		{
			this._attributes = value;
		}

		public function get childNodes():Array
		{
			return _children;
		}

		// By firstChild, as toString() reads the children by their siblings: what a
		// script does to childNodes' Array changes neither (Flash Player 32).
		public function hasChildNodes():Boolean
		{
			return firstChild != null;
		}

		public function cloneNode(deep:Boolean):XMLNode
		{
			const clone:XMLNode = new XMLNode(nodeType, nodeType == XMLNodeType.ELEMENT_NODE ? nodeName : nodeValue);
			for (var key:String in attributes)
			{
				clone.attributes[key] = attributes[key];
			}

			if (deep)
			{
				for (var i:int = 0; i < childNodes.length; i++)
				{
					clone.appendChild(childNodes[i].cloneNode(true));
				}
			}

			return clone;
		}

		public function removeNode():void
		{
			if (parentNode)
			{
				if (parentNode.firstChild === this)
				{
					parentNode.firstChild = nextSibling;
				}
				if (parentNode.lastChild === this)
				{
					parentNode.lastChild = previousSibling;
				}
				const index:int = parentNode.childNodes.indexOf(this);
				if (index > -1)
				{
					// For some reason ASC doesn't add the AS3 namespace here;
					// we need to add it manually since removeAt is only defined
					// in the AS3 namespace
					parentNode.childNodes.AS3::removeAt(index);
				}
			}

			if (previousSibling)
			{
				previousSibling.nextSibling = nextSibling;
			}
			if (nextSibling)
			{
				nextSibling.previousSibling = previousSibling;
			}

			parentNode = null;
			previousSibling = null;
			nextSibling = null;
		}

		public function insertBefore(node:XMLNode, before:XMLNode):void
		{
			if (before == null)
			{
				appendChild(node);
				return;
			}

			if (before.previousSibling != null)
			{
				// inserting in the middle
				before.previousSibling.nextSibling = node;

				for (var i:int = 0; i < childNodes.length; i++)
				{
					if (childNodes[i] === before)
					{
						childNodes.splice(i, 0, node);
						break;
					}
				}
			}
			else
			{
				// inserting at the start
				firstChild = node;
			}

			node.previousSibling = before.previousSibling;
			before.previousSibling = node;
			node.nextSibling = before;
			node.parentNode = this;
		}

		public function appendChild(node:XMLNode):void
		{
			if (node.parentNode === this)
			{
				return;
			}
			if (lastChild != null)
			{
				lastChild.nextSibling = node;
				node.previousSibling = lastChild;
			}
			else
			{
				firstChild = node;
				node.previousSibling = null;
			}
			node.nextSibling = null;
			node.parentNode = this;
			lastChild = node;

			_children.push(node);
		}

		public function getNamespaceForPrefix(prefix:String):String
		{
			for (var attr:String in attributes)
			{
				if (attr.indexOf("xmlns:") != 0)
				{
					continue;
				}
				if (attr.substring(6) == prefix)
				{
					return attributes[attr];
				}
			}

			if (parentNode)
			{
				return parentNode.getNamespaceForPrefix(prefix);
			}

			return null;
		}

		public function getPrefixForNamespace(ns:String):String
		{
			for (var attr:String in attributes)
			{
				if (attr.indexOf("xmlns:") != 0)
				{
					continue;
				}
				if (attributes[attr] == ns)
				{
					return attr.substring(6);
				}
			}

			if (parentNode)
			{
				return parentNode.getPrefixForNamespace(ns);
			}

			return null;
		}

		public function get localName():String
		{
			if (nodeName == null)
			{
				return null;
			}
			const index:int = nodeName.indexOf(":");
			if (index > -1)
			{
				return nodeName.substring(index + 1);
			}
			else
			{
				return nodeName;
			}
		}

		public function get prefix():String
		{
			if (nodeName == null)
			{
				return null;
			}
			const index:int = nodeName.indexOf(":");
			if (index > -1)
			{
				return nodeName.substring(0, index);
			}
			else
			{
				return "";
			}
		}

		public function get namespaceURI():String
		{
			if (prefix)
			{
				return getNamespaceForPrefix(prefix);
			}

			var node:XMLNode = this;
			do
			{
				if (node.attributes.xmlns)
				{
					return node.attributes.xmlns;
				}

				node = node.parentNode;
			}
			while (node);

			return null;
		}

		public function toString():String
		{
			if (nodeType != XMLNodeType.ELEMENT_NODE)
			{
				return nodeValue != null ? escapeXML(nodeValue) : "";
			}

			var result:String = "";
			if (nodeName != null)
			{
				result += "<" + nodeName;
			}

			for (var key:String in this.attributes)
			{
				result += " " + key + "=\"" + escapeXML(this.attributes[key]) + "\"";
			}

			if (hasChildNodes())
			{
				if (nodeName != null)
				{
					result += ">";
				}
				for (var child:XMLNode = firstChild; child != null; child = child.nextSibling)
				{
					result += child.toString();
				}
				if (nodeName != null)
				{
					result += "</" + nodeName + ">";
				}
			}
			else if (nodeName != null)
			{
				result += " />";
			}

			return result;
		}

		private native static function escapeXML(text:String):String;

		internal function clear():void
		{
			_children = [];

			attributes = {};

			parentNode = null;

			firstChild = null;
			lastChild = null;

			previousSibling = null;
			nextSibling = null;
		}
	}
}
