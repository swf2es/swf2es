// A class whose name ends in $: its instances lose it from their qualified name.
package p
{
	public class Base$
	{
	}
}

package p
{
	public class Sub$ extends Base$
	{
	}
}

package p
{
	public class Plain extends Base$
	{
	}
}

package
{
	import p.*;
	import avmplus.*;

	trace(Base$, new Base$(), Sub$, new Sub$(), new Plain(), new Base$().constructor);
	trace(getQualifiedClassName(Base$), getQualifiedClassName(new Base$()), getQualifiedClassName(Sub$), getQualifiedClassName(new Sub$()));
	trace(getQualifiedSuperclassName(Sub$), getQualifiedSuperclassName(new Sub$()), getQualifiedSuperclassName(Plain), getQualifiedSuperclassName(new Plain()));
	trace(getQualifiedClassName(new Vector.<Base$>()), getQualifiedClassName(Vector.<Base$>), Vector.<Base$>);
	trace(getQualifiedClassName(Vector.<int>), getQualifiedClassName(new Vector.<int>()), Vector.<int>, Vector.<Number>);
}
