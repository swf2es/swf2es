// Conversions of values that join where branches meet, as `a || b`,
// `a && b` and `c ? a : b` leave them: one branch's value of its type and
// the other's made untyped (coerce_a), which the verifier joins as
// untyped. What follows converts the value whatever its branch: a class
// with the same class, a subclass, a sibling and an unrelated one, with
// null and undefined, an interface, which a common base does not
// implement, int with int, uint, Number, Boolean and String, values
// joined around a loop, an untyped local set again before it is read,
// one a handler reads after its try set it, and one set on one path
// alone, in a finally, by a closure and by for-in and for-each. A join is
// converted too where it is passed as an argument, returned and stored
// in a typed slot.
package
{
	public interface Named
	{
		function get name():String;
	}
}
package
{
	public class Node
	{
		public var parent:Branch;
		public var maskee:Node;
		public var twin:Node;
		public var id:int = 7;
		public var count:uint = 4000000000;
		public var ratio:Number = 2.5;
		public var label:String = "node";
		public var on:Boolean = true;
		public var visits:int;
		public function toString():String
		{
			return label;
		}
	}
}
package
{
	public class Branch extends Node implements Named
	{
		public function get name():String
		{
			return "branch " + label;
		}
	}
}
package
{
	public class Leaf extends Node implements Named
	{
		public function get name():String
		{
			return "leaf " + label;
		}
	}
}
package
{
	public class Stone implements Named
	{
		public function get name():String
		{
			return "stone";
		}
		public function toString():String
		{
			return "a stone";
		}
	}
}
package
{
	public class Joins
	{
		public var any:*;
		public var held:Branch;
		public function sameClass(n:Node):Node
		{
			const r:Node = n.maskee || n.twin;
			return r;
		}
		public function subclass(n:Node):Node
		{
			const r:Node = n.parent || n.maskee;
			return r;
		}
		public function subclassLast(n:Node):Node
		{
			const r:Node = n.maskee || n.parent;
			return r;
		}
		// The join is a Node; a Branch it may not be.
		public function narrowed(n:Node):Branch
		{
			const r:Branch = Branch(n.parent || n.maskee);
			return r;
		}
		public function siblings(flag:Boolean, b:Branch, l:Leaf):Node
		{
			const r:Node = flag ? b : l;
			return r;
		}
		public function unrelated(flag:Boolean, b:Branch, s:Stone):Object
		{
			const r:Object = flag ? b : s;
			return r;
		}
		public function unrelatedAsNode(flag:Boolean, b:Branch, s:Stone):Node
		{
			const mixed:* = flag ? b : s;
			const r:Node = mixed;
			return r;
		}
		public function throughInterface(flag:Boolean, b:Branch, l:Leaf):String
		{
			const r:Named = flag ? b : l;
			return r.name;
		}
		public function interfaceOfUnrelated(flag:Boolean, b:Branch, s:Stone):String
		{
			const r:Named = flag ? b : s;
			return r.name;
		}
		// A Node is not Named, though both of its subclasses here are.
		public function interfaceOfBase(flag:Boolean, b:Branch, n:Node):String
		{
			const mixed:* = flag ? b : n;
			const r:Named = mixed;
			return r == null ? "null" : r.name;
		}
		public function withNull(flag:Boolean, n:Node):Node
		{
			const r:Node = flag ? n : null;
			return r;
		}
		public function nullFirst(flag:Boolean, n:Node):Node
		{
			const r:Node = flag ? null : n;
			return r;
		}
		public function withUndefined(flag:Boolean, n:Node):Node
		{
			const r:Node = flag ? n : undefined;
			return r;
		}
		public function stringOrNull(flag:Boolean, n:Node):String
		{
			const r:String = flag ? n.label : null;
			return r;
		}
		public function stringOrUndefined(flag:Boolean, n:Node):String
		{
			const r:String = flag ? n.label : undefined;
			return r;
		}
		public function ints(flag:Boolean, n:Node):int
		{
			const r:int = flag ? n.id : 0;
			return r;
		}
		public function intOfUint(flag:Boolean, n:Node):int
		{
			const r:int = flag ? n.count : 0;
			return r;
		}
		public function uintOfInt(flag:Boolean, n:Node):uint
		{
			const r:uint = flag ? n.id : -1;
			return r;
		}
		public function intOfNumber(flag:Boolean, n:Node):int
		{
			const r:int = flag ? n.ratio : 1;
			return r;
		}
		public function numberOfInt(flag:Boolean, n:Node):Number
		{
			const r:Number = flag ? n.id : n.ratio;
			return r;
		}
		public function intOfUndefined(flag:Boolean, n:Node):int
		{
			const r:int = flag ? n.id : undefined;
			return r;
		}
		public function numberOfUndefined(flag:Boolean, n:Node):Number
		{
			const r:Number = flag ? n.ratio : undefined;
			return r;
		}
		public function intOfString(flag:Boolean, n:Node):int
		{
			const r:int = flag ? n.id : "12";
			return r;
		}
		public function intOfBoolean(flag:Boolean, n:Node):int
		{
			const r:int = flag ? n.on : 5;
			return r;
		}
		public function booleans(n:Node):Boolean
		{
			const r:Boolean = n.on && n.id != 0 && n.maskee == null;
			return r;
		}
		public function truthOfClass(n:Node):String
		{
			return (n.parent || n.maskee) ? "set" : "unset";
		}
		public function truthOfString(flag:Boolean, n:Node):String
		{
			return (flag ? n.label : "") ? "text" : "empty";
		}
		public function truthOfNumber(flag:Boolean, n:Node):String
		{
			return (flag ? n.ratio : NaN) ? "nonzero" : "zero";
		}
		public function andClass(n:Node):Node
		{
			const r:Node = n.parent && n.maskee;
			return r;
		}
		public function nested(a:Boolean, b:Boolean, n:Node):Node
		{
			const r:Node = a ? (b ? n.parent : n.maskee) : (b ? n.twin : null);
			return r;
		}
		// As a walk up a tree: joined before the loop and again in it.
		public function walk(n:Node):int
		{
			var steps:int = 0;
			var p:Node = n.parent || n.maskee;
			while (p && p.visits != -1)
			{
				p.visits++;
				steps++;
				p = p.parent || p.maskee;
			}
			return steps;
		}
		// An untyped local keeps what it was set from until it is set again.
		public function untypedLocal(n:Node):String
		{
			var v:* = n.id;
			const first:int = v;
			v = n.label;
			const second:int = v;
			v = n;
			const third:Node = v;
			return first + " " + second + " " + third;
		}
		// Each kind of value through an untyped local, converted to every other.
		public function untypedKinds(n:Node):String
		{
			const out:Array = [];
			var v:* = undefined;
			out.push(each(v, int(v), uint(v), Number(v), Boolean(v), String(v)));
			const fromUndefined:Node = v;
			const textOfUndefined:String = v;
			const objectOfUndefined:Object = v;
			out.push(fromUndefined + " " + textOfUndefined + " " + objectOfUndefined);
			v = null;
			const fromNull:Node = v;
			const textOfNull:String = v;
			const intOfNull:int = v;
			const numberOfNull:Number = v;
			const truthOfNull:Boolean = v;
			const objectOfNull:Object = v;
			out.push([fromNull, textOfNull, intOfNull, numberOfNull, truthOfNull, objectOfNull].join(" "));
			v = n.id - 10;
			const a:uint = v;
			const b:Number = v;
			const c:Boolean = v;
			const d:String = v;
			const e:Object = v;
			out.push([a, b, c, d, e].join(" "));
			v = n.count;
			const f:int = v;
			const g:Number = v;
			const h:Boolean = v;
			const j:String = v;
			out.push([f, g, h, j].join(" "));
			v = n.ratio * -1e10;
			const k:int = v;
			const l:uint = v;
			const m:Boolean = v;
			const o:String = v;
			out.push([k, l, m, o].join(" "));
			v = n.on;
			const p:int = v;
			const q:uint = v;
			const r:Number = v;
			const s:String = v;
			const t:Object = v;
			out.push([p, q, r, s, t].join(" "));
			v = n.label;
			const u:int = v;
			const w:Number = v;
			const x:Boolean = v;
			const y:Object = v;
			out.push([u, w, x, y].join(" "));
			v = n;
			const z:Boolean = v;
			const text:String = v;
			const number:Number = v;
			const object:Object = v;
			out.push([z, text, number, object].join(" "));
			return out.join(" | ");
		}
		private function each(... values):String
		{
			return values.join(" ");
		}
		public function untypedInLoop(n:Node):String
		{
			var v:* = n.id;
			var out:String = "";
			for (var i:int = 0; i < 3; i++)
			{
				const r:int = v;
				out += r + ",";
				v = i == 0 ? "41" : n.ratio;
			}
			return out;
		}
		public function untypedInHandler(n:Node, fail:Boolean):String
		{
			var v:* = n.id;
			try
			{
				v = n.label;
				if (fail)
				{
					throw new Error("failed");
				}
				v = n.ratio;
			}
			catch (e:Error)
			{
				const caught:int = v;
				return "caught " + caught;
			}
			const r:int = v;
			return "passed " + r;
		}
		public function untypedField(flag:Boolean, n:Node):String
		{
			any = flag ? n.id : n.label;
			const r:int = any;
			return String(r);
		}
		public function swapped(n:Node):String
		{
			var a:* = n.id;
			var b:* = n.label;
			const t:* = a;
			a = b;
			b = t;
			const x:String = a;
			const y:int = b;
			return x + " " + y;
		}
		private function takeBranch(b:Branch):String
		{
			return "took " + b;
		}
		private function takeNamed(n:Named):String
		{
			return n == null ? "no one" : n.name;
		}
		private function takeInt(i:int):int
		{
			return i;
		}
		private function takeUint(u:uint):uint
		{
			return u;
		}
		// A join converted where it is passed, returned and stored.
		public function argument(flag:Boolean, b:Branch, n:Node):String
		{
			return takeBranch(flag ? b : n);
		}
		public function argumentNamed(flag:Boolean, b:Branch, l:Leaf):String
		{
			return takeNamed(flag ? b : l);
		}
		public function argumentNamedOfBase(flag:Boolean, b:Branch, n:Node):String
		{
			return takeNamed(flag ? b : n);
		}
		public function argumentNumbers(flag:Boolean, x:Number):String
		{
			return takeInt(flag ? x : 1) + " " + takeUint(flag ? x : -1) + " " + takeInt(flag ? NaN : 3) + " " + takeInt(flag ? 2147483648.0 : 0);
		}
		public function returned(flag:Boolean, b:Branch, n:Node):Branch
		{
			return flag ? b : n;
		}
		public function stored(flag:Boolean, b:Branch, n:Node):String
		{
			held = flag ? b : n;
			return "held " + held;
		}
		// An untyped local set again on one path alone, of a class and one below it.
		public function ifElse(flag:Boolean, n:Node, b:Branch):Branch
		{
			var v:* = n;
			if (flag)
			{
				v = b;
			}
			const r:Branch = v;
			return r;
		}
		private function fail():void
		{
			throw new Error("failed");
		}
		public function inFinally(n:Node, s:Stone):String
		{
			var v:* = n;
			var out:String = "";
			try
			{
				try
				{
					v = s;
					fail();
				}
				finally
				{
					const r:Node = v;
					out += "finally " + r;
				}
			}
			catch (e:Error)
			{
				out += "outer " + e.errorID;
			}
			return out;
		}
		// Set by a closure, and by a loop over an object's names and values.
		public function captured(n:Node, s:Stone):String
		{
			var v:* = n;
			const f:Function = function():void
			{
				v = s;
			};
			f();
			const r:Node = v;
			return "captured " + r;
		}
		public function forIn(n:Node):String
		{
			var v:* = n;
			const o:Object = {a: 1};
			for (v in o)
			{
			}
			const r:Node = v;
			return "for in " + r;
		}
		public function forEach(n:Node, values:Array):String
		{
			var v:* = n;
			for each (v in values)
			{
			}
			const r:Node = v;
			return "for each " + r;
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
		trace(name, "threw", e.errorID, e);
	}
}

const joins:Joins = new Joins();
const top:Branch = new Branch();
top.label = "top";
const middle:Branch = new Branch();
middle.label = "middle";
middle.parent = top;
const node:Node = new Node();
node.parent = middle;
const masked:Node = new Node();
masked.label = "masked";
masked.maskee = node;
masked.twin = top;
const lone:Node = new Node();
lone.label = "";
lone.id = 0;
lone.ratio = 0;
lone.on = false;
const leaf:Leaf = new Leaf();
leaf.label = "leaf";
leaf.twin = masked;
const stone:Stone = new Stone();

for (var i:int = 0; i < 3; i++)
{
	probe("same class " + i, function():*
		{
			return [joins.sameClass(masked), joins.sameClass(leaf), joins.sameClass(lone)].join(" ");
		});
	probe("subclass " + i, function():*
		{
			return [joins.subclass(node), joins.subclass(masked), joins.subclass(lone), joins.subclassLast(node), joins.subclassLast(masked)].join(" ");
		});
	probe("narrowed " + i, function():*
		{
			return joins.narrowed(node) + " " + joins.narrowed(lone);
		});
	probe("narrowed wrong " + i, function():*
		{
			return joins.narrowed(masked);
		});
	probe("siblings " + i, function():*
		{
			return [joins.siblings(true, top, leaf), joins.siblings(false, top, leaf), joins.siblings(false, top, null)].join(" ");
		});
	probe("unrelated " + i, function():*
		{
			return [joins.unrelated(true, top, stone), joins.unrelated(false, top, stone), joins.unrelated(false, top, null)].join(" ");
		});
	probe("unrelated as a class " + i, function():*
		{
			return joins.unrelatedAsNode(true, top, stone);
		});
	probe("unrelated as a class wrong " + i, function():*
		{
			return joins.unrelatedAsNode(false, top, stone);
		});
	probe("interface " + i, function():*
		{
			return [joins.throughInterface(true, top, leaf), joins.throughInterface(false, top, leaf), joins.interfaceOfUnrelated(true, top, stone), joins.interfaceOfUnrelated(false, top, stone)].join(", ");
		});
	probe("interface of a base " + i, function():*
		{
			return joins.interfaceOfBase(true, top, node) + ", " + joins.interfaceOfBase(false, top, null);
		});
	probe("interface of a base wrong " + i, function():*
		{
			return joins.interfaceOfBase(false, top, node);
		});
	probe("null " + i, function():*
		{
			return [joins.withNull(true, node), joins.withNull(false, node), joins.nullFirst(true, node), joins.nullFirst(false, node), joins.withUndefined(true, node), joins.withUndefined(false, node)].join(" ");
		});
	probe("strings " + i, function():*
		{
			return [joins.stringOrNull(true, node), joins.stringOrNull(false, node), joins.stringOrUndefined(true, lone) === "", joins.stringOrUndefined(false, node)].join(" ");
		});
	probe("ints " + i, function():*
		{
			return [joins.ints(true, node), joins.ints(false, node), joins.intOfUint(true, node), joins.intOfUint(false, node), joins.uintOfInt(true, node), joins.uintOfInt(false, node)].join(" ");
		});
	probe("numbers " + i, function():*
		{
			return [joins.intOfNumber(true, node), joins.intOfNumber(false, node), joins.numberOfInt(true, node), joins.numberOfInt(false, node), joins.intOfUndefined(true, node), joins.intOfUndefined(false, node), joins.numberOfUndefined(true, node), joins.numberOfUndefined(false, node)].join(" ");
		});
	probe("other primitives " + i, function():*
		{
			return [joins.intOfString(true, node), joins.intOfString(false, node), joins.intOfBoolean(true, node), joins.intOfBoolean(false, node), joins.booleans(node), joins.booleans(lone), joins.booleans(masked)].join(" ");
		});
	probe("truth " + i, function():*
		{
			return [joins.truthOfClass(node), joins.truthOfClass(lone), joins.truthOfString(true, node), joins.truthOfString(true, lone), joins.truthOfString(false, node), joins.truthOfNumber(true, node), joins.truthOfNumber(true, lone), joins.truthOfNumber(false, node)].join(" ");
		});
	probe("and " + i, function():*
		{
			return [joins.andClass(node), joins.andClass(masked), joins.andClass(lone)].join(" ");
		});
	probe("nested " + i, function():*
		{
			return [joins.nested(true, true, node), joins.nested(true, false, masked), joins.nested(false, true, masked), joins.nested(false, false, masked)].join(" ");
		});
	probe("walk " + i, function():*
		{
			return joins.walk(masked) + " " + joins.walk(lone) + " " + top.visits + " " + middle.visits + " " + node.visits;
		});
	probe("untyped local " + i, function():*
		{
			return joins.untypedLocal(node) + " | " + joins.untypedInLoop(node);
		});
	probe("untyped kinds " + i, function():*
		{
			return joins.untypedKinds(node);
		});
	probe("untyped kinds of nothing " + i, function():*
		{
			return joins.untypedKinds(lone);
		});
	probe("untyped local set again " + i, function():*
		{
			node.label = "9";
			try
			{
				return joins.untypedLocal(node);
			}
			finally
			{
				node.label = "node";
			}
		});
	probe("argument " + i, function():*
		{
			return joins.argument(true, top, node) + ", " + joins.argument(false, top, null) + ", " + joins.argument(false, top, middle);
		});
	probe("argument wrong " + i, function():*
		{
			return joins.argument(false, top, node);
		});
	probe("argument of an interface " + i, function():*
		{
			return [joins.argumentNamed(true, top, leaf), joins.argumentNamed(false, top, leaf), joins.argumentNamed(false, top, null), joins.argumentNamedOfBase(true, top, node), joins.argumentNamedOfBase(false, top, middle)].join(", ");
		});
	probe("argument of an interface wrong " + i, function():*
		{
			return joins.argumentNamedOfBase(false, top, node);
		});
	probe("argument numbers " + i, function():*
		{
			return joins.argumentNumbers(true, 2.75) + " | " + joins.argumentNumbers(false, 2.75) + " | " + joins.argumentNumbers(true, -3.5);
		});
	probe("returned " + i, function():*
		{
			return joins.returned(true, top, node) + " " + joins.returned(false, top, middle) + " " + joins.returned(false, top, null);
		});
	probe("returned wrong " + i, function():*
		{
			return joins.returned(false, top, node);
		});
	probe("stored " + i, function():*
		{
			return joins.stored(true, top, node) + ", " + joins.stored(false, top, middle) + ", " + joins.stored(false, top, null);
		});
	probe("stored wrong " + i, function():*
		{
			return joins.stored(false, top, node);
		});
	probe("if else " + i, function():*
		{
			return joins.ifElse(true, node, top) + " " + joins.ifElse(false, middle, top) + " " + joins.ifElse(false, null, top);
		});
	probe("if else wrong " + i, function():*
		{
			return joins.ifElse(false, node, top);
		});
	probe("finally " + i, function():*
		{
			return joins.inFinally(node, stone);
		});
	probe("captured " + i, function():*
		{
			return joins.captured(node, stone);
		});
	probe("for in " + i, function():*
		{
			return joins.forIn(node);
		});
	probe("for each " + i, function():*
		{
			return joins.forEach(node, []) + ", " + joins.forEach(node, [1, leaf]) + ", " + joins.forEach(node, [leaf, null]);
		});
	probe("for each wrong " + i, function():*
		{
			return joins.forEach(node, [leaf, stone]);
		});
	probe("handler " + i, function():*
		{
			return joins.untypedInHandler(node, true) + ", " + joins.untypedInHandler(node, false);
		});
	probe("field " + i, function():*
		{
			return joins.untypedField(true, node) + " " + joins.untypedField(false, node) + " " + joins.swapped(node);
		});
}
