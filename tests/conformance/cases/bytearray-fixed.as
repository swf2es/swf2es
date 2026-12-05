// ByteArray's reads and writes of a fixed size, on values typed ByteArray,
// which the compiler writes in place: each width and sign, with values
// that wrap; floats and doubles at their edges, NaN among them; booleans
// as written and as read from any byte; both byte orders; writes inside
// the bytes, across their end and past it, and past a length lowered
// from what the ByteArray holds; a short read of each, which leaves the
// position; classes below ByteArray, one that overrides some
// of the methods and one that overrides none; the same calls through an
// interface and on an untyped value; a null ByteArray; the domain
// memory read and written through its ByteArray; the bytes after compress,
// uncompress, clear and a copy from and to themselves; a write at the last
// position there is; and a class below ByteArray that a domain made later
// loads, which the code compiled before it must still call.
package
{
	import flash.utils.ByteArray;

	// A value typed ByteArray still calls these.
	public class Masked extends ByteArray
	{
		public var calls:int = 0;
		override public function writeByte(value:int):void
		{
			calls++;
			super.writeByte(value ^ 0xFF);
		}
		override public function readUnsignedByte():uint
		{
			calls++;
			return super.readUnsignedByte() ^ 0xFF;
		}
		override public function writeFloat(value:Number):void
		{
			calls++;
			super.writeFloat(-value);
		}
		override public function readBoolean():Boolean
		{
			calls++;
			return !super.readBoolean();
		}
	}
}
package
{
	import flash.utils.ByteArray;

	public class Tagged extends ByteArray
	{
		public var tag:String = "tagged";
	}
}
package
{
	import avmplus.Domain;
	import flash.utils.ByteArray;
	import flash.utils.IDataInput;
	import flash.utils.IDataOutput;
	import avm2.intrinsics.memory.*;

	public class Fixed
	{
		public static function hex(b:ByteArray):String
		{
			var s:String = "";
			for (var i:int = 0; i < b.length; i++)
			{
				s += (b[i] < 16 ? "0" : "") + b[i].toString(16);
			}
			return s + " @" + b.position + "/" + b.length;
		}
		private static function signed(b:ByteArray):String
		{
			b.position = 0;
			return [b.readByte(), b.readShort(), b.readInt(), b.readInt()].join(" ");
		}
		private static function unsigned(b:ByteArray):String
		{
			b.position = 0;
			return [b.readUnsignedByte(), b.readUnsignedShort(), b.readUnsignedInt(), b.readUnsignedInt()].join(" ");
		}
		public static function ints(b:ByteArray, v:int):String
		{
			b.length = 0;
			b.writeByte(v);
			b.writeShort(v);
			b.writeInt(v);
			b.writeUnsignedInt(v);
			return hex(b) + " = " + signed(b) + " = " + unsigned(b);
		}
		public static function uints(b:ByteArray, v:uint):String
		{
			b.length = 0;
			b.writeByte(v);
			b.writeShort(v);
			b.writeInt(v);
			b.writeUnsignedInt(v);
			return hex(b) + " = " + signed(b) + " = " + unsigned(b);
		}
		public static function numbers(b:ByteArray, v:Number):String
		{
			b.length = 0;
			b.writeByte(v);
			b.writeShort(v);
			b.writeInt(v);
			b.writeUnsignedInt(v);
			return hex(b) + " = " + signed(b) + " = " + unsigned(b);
		}
		public static function untyped(b:ByteArray, v:*):String
		{
			b.length = 0;
			b.writeByte(v);
			b.writeShort(v);
			b.writeInt(v);
			b.writeUnsignedInt(v);
			b.writeBoolean(v);
			const written:String = hex(b);
			b.length = 0;
			b.writeFloat(v);
			b.writeDouble(v);
			b.position = 0;
			return written + " = " + b.readFloat() + " " + b.readDouble();
		}
		// Values the compiler holds as text until they are read.
		public static function computed(b:ByteArray, v:int, x:Number, y:Number):String
		{
			b.length = 0;
			b.writeByte((v & 0x7F) | 0x80);
			b.writeShort(v * 3 + 1);
			b.writeInt(v << 20);
			b.writeUnsignedInt(v - 1000);
			b.writeBoolean(v > 3);
			b.writeBoolean(y != y);
			b.writeFloat(x * 0.5 + 1);
			b.writeDouble(-x / 3);
			const written:String = hex(b);
			b.position = 0;
			const high:int = b.readUnsignedByte() << 8 | b.readUnsignedByte();
			const sum:Number = b.readByte() + b.readInt() * 2 + b.readUnsignedInt();
			var flags:String = "";
			if (b.readBoolean())
			{
				flags += "first";
			}
			flags += b.readBoolean() ? " second" : " none";
			return written + " = " + high + " " + sum + " " + flags + " " + (b.readFloat() - b.readDouble());
		}
		// A read whose value is the next write's, and whose position is where it writes.
		public static function chained(b:ByteArray):String
		{
			b.length = 0;
			b.writeInt(0x01020304);
			b.writeInt(0);
			b.position = 0;
			b.writeByte(b.readByte() + b.readByte());
			b.writeShort(b.readUnsignedByte());
			b.position = 3;
			b.writeInt(b.readInt() + 1);
			return hex(b);
		}
		public static function floats(b:ByteArray, v:Number):String
		{
			b.length = 0;
			b.writeFloat(v);
			b.writeDouble(v);
			const written:String = v != v ? "nan @" + b.position + "/" + b.length : hex(b);
			b.position = 0;
			const f:Number = b.readFloat();
			const d:Number = b.readDouble();
			return written + " = " + f + " " + d + " " + (1 / f) + " " + (f == v) + " " + (d == v) + " " + (f != f) + " " + (d != d);
		}
		public static function booleans(b:ByteArray):String
		{
			b.length = 0;
			b.writeBoolean(true);
			b.writeBoolean(false);
			b.writeByte(2);
			b.writeByte(128);
			b.writeByte(255);
			b.writeByte(256);
			const written:String = hex(b);
			b.position = 0;
			const read:Array = [];
			while (b.bytesAvailable > 0)
			{
				read.push(b.readBoolean());
			}
			return written + " = " + read.join(" ");
		}
		public static function orders(b:ByteArray, write:String, read:String):String
		{
			b.length = 0;
			b.endian = write;
			b.writeShort(0x1234);
			b.writeInt(0x12345678);
			b.writeUnsignedInt(0x9ABCDEF0);
			b.writeFloat(1.5);
			b.writeDouble(-2.25);
			b.writeByte(0x7F);
			b.writeBoolean(true);
			const written:String = hex(b);
			b.position = 0;
			b.endian = read;
			const out:Array = [b.readShort(), b.readUnsignedShort(), b.readUnsignedShort(), b.readInt()];
			b.position = 2;
			out.push(b.readUnsignedInt(), b.readInt(), b.readFloat(), b.readDouble(), b.readByte(), b.readBoolean());
			b.endian = "bigEndian";
			return written + " = " + out.join(" ");
		}
		public static function positions(b:ByteArray):String
		{
			const out:Array = [];
			b.length = 0;
			b.length = 8;
			b.position = 2;
			b.writeShort(0xBEEF);
			out.push(hex(b));
			// Across the end, which grows by what is past it.
			b.position = 6;
			b.writeInt(0x01020304);
			out.push(hex(b));
			// Past the end: zeroes between.
			b.position = 12;
			b.writeByte(7);
			out.push(hex(b));
			b.position = 20;
			out.push(shortRead(b, 1));
			b.position = b.length;
			out.push(shortRead(b, 0));
			b.position = b.length - 1;
			out.push(shortRead(b, 2) + " " + shortRead(b, 5));
			b.position = 30;
			b.writeBoolean(true);
			out.push(hex(b));
			return out.join(" | ");
		}
		// Reader `which` at the position: its value, or its error, and where the position is after.
		public static function shortRead(b:ByteArray, which:int):String
		{
			var value:String = "";
			try
			{
				switch (which)
				{
					case 0:
						value = String(b.readBoolean());
						break;
					case 1:
						value = String(b.readByte());
						break;
					case 2:
						value = String(b.readUnsignedByte());
						break;
					case 3:
						value = String(b.readShort());
						break;
					case 4:
						value = String(b.readUnsignedShort());
						break;
					case 5:
						value = String(b.readInt());
						break;
					case 6:
						value = String(b.readUnsignedInt());
						break;
					case 7:
						value = String(b.readFloat());
						break;
					case 8:
						value = String(b.readDouble());
						break;
				}
			}
			catch (e:Error)
			{
				value = "error " + e.errorID;
			}
			return value + " @" + b.position + "+" + b.bytesAvailable;
		}
		public static const SIZES:Array = [1, 1, 1, 2, 2, 4, 4, 4, 8];
		public static function ends(b:ByteArray, which:int):String
		{
			const size:int = SIZES[which];
			const out:Array = [];
			b.length = 0;
			for (var i:int = 0; i < size + 1; i++)
			{
				b.writeByte(0x81 + i);
			}
			// One byte too few, none at all, all of them, and all but the first.
			b.length = size - 1;
			b.position = 0;
			out.push(shortRead(b, which));
			b.position = size - 1;
			out.push(shortRead(b, which));
			b.length = size;
			b.position = 0;
			out.push(shortRead(b, which));
			b.position = 1;
			out.push(shortRead(b, which));
			b.length = size + 1;
			b.position = 1;
			out.push(shortRead(b, which));
			return out.join(", ");
		}
		public static function growth(b:ByteArray):String
		{
			const out:Array = [];
			b.length = 0;
			b.writeByte(1);
			out.push(b.length);
			b.writeShort(2);
			out.push(b.length);
			b.writeInt(3);
			out.push(b.length);
			b.writeUnsignedInt(4);
			out.push(b.length);
			b.writeFloat(5);
			out.push(b.length);
			b.writeDouble(6);
			out.push(b.length);
			b.writeBoolean(true);
			out.push(b.length);
			b.position = 22;
			b.writeInt(-2);
			out.push(b.length + " " + b.position);
			// Far enough for the bytes to move, more than once.
			for (var i:int = 0; i < 5000; i++)
			{
				b.writeInt(i * 3);
				b.writeByte(i);
			}
			out.push(b.length + " " + b.position);
			b.position = 26 + 5 * 4321;
			out.push(b.readInt() + " " + b.readUnsignedByte() + " " + b.position);
			return out.join(" ");
		}
		// Writes past the length into what the ByteArray holds already, which it keeps
		// when its length is lowered: the length follows each write.
		public static function appends(b:ByteArray):String
		{
			const out:Array = [];
			b.length = 0;
			for (var i:int = 0; i < 40; i++)
			{
				b.writeByte(0xA0 + i);
			}
			b.length = 4;
			b.position = 4;
			b.writeByte(1);
			out.push(hex(b));
			b.writeShort(0x0203);
			out.push(hex(b));
			b.writeInt(0x04050607);
			out.push(hex(b));
			b.writeUnsignedInt(0x08090A0B);
			b.writeFloat(1.5);
			b.writeDouble(-2);
			b.writeBoolean(true);
			out.push(hex(b));
			// Past the lowered length, bytes written before in between.
			b.length = 2;
			b.position = 6;
			b.writeShort(0x1112);
			out.push(hex(b));
			// From inside the length to past it.
			b.position = 6;
			b.writeDouble(3);
			out.push(hex(b));
			b.length = 0;
			b.writeInt(-2);
			out.push(hex(b));
			return out.join(" | ");
		}
		// In place again after what replaces the bytes or moves them: compress and
		// uncompress, clear, and the ByteArray's own bytes written to it and read into it.
		public static function replaced(b:ByteArray):String
		{
			const out:Array = [];
			b.length = 0;
			for (var i:int = 0; i < 64; i++)
			{
				b.writeInt(7);
			}
			b.compress();
			const packed:uint = b.length;
			out.push(packed < 256, b.position == packed);
			b.writeInt(0x0A0B0C0D);
			out.push(b.length - packed, b.position - packed);
			b.position = packed;
			out.push(b.readInt());
			b.length = packed;
			b.uncompress();
			out.push(b.length, b.position, b.readInt(), b.position);
			b.position = b.length;
			b.writeByte(5);
			b.position = 252;
			out.push(b.length, b.readInt(), b.readByte(), shortRead(b, 1));
			b.clear();
			out.push(b.length, b.position, shortRead(b, 5));
			b.writeDouble(1.5);
			b.writeByte(2);
			b.position = 0;
			out.push(b.readDouble(), b.readByte(), b.length);
			b.length = 0;
			b.writeInt(0x01020304);
			b.writeBytes(b, 0, 4);
			b.writeShort(0x0506);
			out.push(hex(b));
			b.position = 0;
			b.readBytes(b, 8, 4);
			out.push(hex(b), b.readInt());
			b.position = 8;
			out.push(b.readInt());
			b.writeByte(9);
			out.push(hex(b));
			return out.join(" ");
		}
		// At the last position there is: a write would end past what a ByteArray can hold.
		public static function farWrite(b:ByteArray, position:uint, which:int):String
		{
			b.length = 0;
			b.writeInt(1);
			b.position = position;
			var result:String = "written";
			try
			{
				switch (which)
				{
					case 0:
						b.writeByte(1);
						break;
					case 1:
						b.writeBoolean(true);
						break;
					case 2:
						b.writeShort(1);
						break;
					case 3:
						b.writeInt(1);
						break;
					default:
						b.writeDouble(1);
				}
			}
			catch (e:Error)
			{
				result = e.errorID + " " + e.name;
			}
			return result + " @" + b.position + "/" + b.length;
		}
		// A write gives nothing, in place or called.
		public static function results(b:ByteArray):String
		{
			b.length = 0;
			var r:* = b.writeByte(1);
			var out:String = String(r);
			r = b.writeBoolean(true);
			out += " " + r;
			r = b.writeShort(2);
			out += " " + r;
			r = b.writeInt(3);
			out += " " + r;
			r = b.writeUnsignedInt(4);
			out += " " + r;
			r = b.writeFloat(5);
			out += " " + r;
			r = b.writeDouble(6);
			return out + " " + r + " " + b.length;
		}
		public static function through(b:ByteArray):String
		{
			b.length = 0;
			b.writeByte(0x0F);
			b.writeFloat(1.5);
			b.writeBoolean(true);
			b.writeShort(-2);
			const written:String = hex(b);
			b.position = 0;
			return written + " = " + [b.readUnsignedByte(), b.readFloat(), b.readBoolean(), b.readShort()].join(" ");
		}
		public static function throughMasked(b:Masked):String
		{
			b.length = 0;
			b.writeByte(0x0F);
			b.writeFloat(1.5);
			b.writeBoolean(true);
			b.writeShort(-2);
			const written:String = hex(b);
			b.position = 0;
			return written + " = " + [b.readUnsignedByte(), b.readFloat(), b.readBoolean(), b.readShort()].join(" ");
		}
		public static function throughTagged(b:Tagged):String
		{
			b.length = 0;
			b.writeByte(0x0F);
			b.writeFloat(1.5);
			b.writeBoolean(true);
			b.writeShort(-2);
			const written:String = hex(b);
			b.position = 0;
			return written + " = " + [b.readUnsignedByte(), b.readFloat(), b.readBoolean(), b.readShort()].join(" ") + " " + b.tag;
		}
		public static function throughAny(b:*):String
		{
			b.length = 0;
			b.writeByte(0x0F);
			b.writeFloat(1.5);
			b.writeBoolean(true);
			b.writeShort(-2);
			const written:String = hex(b);
			b.position = 0;
			return written + " = " + [b.readUnsignedByte(), b.readFloat(), b.readBoolean(), b.readShort()].join(" ");
		}
		public static function throughInterfaces(o:IDataOutput, i:IDataInput, b:ByteArray):String
		{
			b.length = 0;
			o.writeByte(0x0F);
			o.writeFloat(1.5);
			o.writeBoolean(true);
			o.writeShort(-2);
			const written:String = hex(b);
			b.position = 0;
			return written + " = " + [i.readUnsignedByte(), i.readFloat(), i.readBoolean(), i.readShort()].join(" ");
		}
		// The value is made before the ByteArray is found null.
		public static function onNull(b:ByteArray, log:Array):String
		{
			const out:Array = [];
			try
			{
				b.writeInt(note(log, 5));
			}
			catch (e:Error)
			{
				out.push(e.errorID);
			}
			try
			{
				out.push(b.readInt());
			}
			catch (e:Error)
			{
				out.push(e.errorID);
			}
			try
			{
				b.writeBoolean(note(log, 6) > 5);
			}
			catch (e:Error)
			{
				out.push(e.errorID);
			}
			return out.join(" ") + " " + log.join(",");
		}
		private static function note(log:Array, v:int):int
		{
			log.push(v);
			return v;
		}
		// The domain memory, little-endian whatever its ByteArray's order.
		public static function memory(b:ByteArray):String
		{
			const out:Array = [];
			b.length = 0;
			b.length = 1024;
			b.endian = "littleEndian";
			Domain.currentDomain.domainMemory = b;
			try
			{
				b.position = 16;
				b.writeInt(0x11223344);
				b.writeShort(-2);
				b.writeFloat(1.5);
				b.writeDouble(-2.25);
				out.push(li32(16), li16(20), lf32(22), lf64(26));
				si32(-5, 40);
				si16(0x8001, 44);
				sf32(0.25, 46);
				sf64(1e100, 50);
				si8(0x90, 58);
				b.position = 40;
				out.push(b.readInt(), b.readShort(), b.readFloat(), b.readDouble(), b.readByte(), b.position);
				// A write across its end grows it: the memory is as long from then on.
				b.position = 1022;
				b.writeInt(0x55667788);
				out.push(b.length, li32(1022), li16(1024));
				b.endian = "bigEndian";
				b.position = 16;
				out.push(b.readInt(), li32(16));
			}
			finally
			{
				Domain.currentDomain.domainMemory = null;
				b.endian = "bigEndian";
			}
			// No longer the memory, it grows untold; the memory again, all of it is there,
			// and what it grows by then too.
			b.position = b.length;
			b.writeInt(0x0A0B0C0D);
			Domain.currentDomain.domainMemory = b;
			try
			{
				out.push(b.length, li32(b.length - 4));
				b.writeShort(0x0102);
				out.push(b.length, li16(b.length - 2));
			}
			finally
			{
				Domain.currentDomain.domainMemory = null;
			}
			b.writeByte(9);
			out.push(b.length, b[b.length - 1]);
			return out.join(" ");
		}
		public static function shareable(b:ByteArray):String
		{
			b.length = 0;
			b.shareable = true;
			b.writeInt(-3);
			b.writeDouble(0.5);
			b.position = 2;
			b.writeShort(0x7FFF);
			b.position = 0;
			return hex(b) + " = " + b.readInt() + " " + b.readDouble() + " " + b.shareable;
		}
	}
}
import avmplus.Domain;
import flash.utils.ByteArray;

// package late's class Late, a ByteArray that counts its calls of writeByte, which
// writes one more, and of readInt, which negates: for a domain made as this runs.
const LATE:String =
	"10002e00020000000d0563616c6c730003696e74097772697465427974650772656164496e74044c" +
	"617465046c617465094279746541727261790b666c6173682e7574696c7304766f69640576616c75" +
	"65064f626a65637404160216071609000907010107010307010407010507020607030807010a0701" +
	"0c050000000001070204800b00020500000000000000000000010506010004030100000201030321" +
	"00010421000203000100010504000005010302000116d0305d01660175915d012b6101d0d12401a0" +
	"4e0301470000020201000113d0305d01660175915d012b6101d04504009048000003000100000147" +
	"0000040101000106d030d04900470000000301000312d030650060083060062a3058001d1d680547" +
	"0000";

function unhex(hex:String):ByteArray
{
	const b:ByteArray = new ByteArray();
	for (var i:int = 0; i < hex.length; i += 2)
	{
		b.writeByte(parseInt(hex.substr(i, 2), 16));
	}
	return b;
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

const bytes:ByteArray = new ByteArray();
const READERS:Array = ["readBoolean", "readByte", "readUnsignedByte", "readShort", "readUnsignedShort", "readInt", "readUnsignedInt", "readFloat", "readDouble"];
for (var round:int = 0; round < 2; round++)
{
	for each (var i:int in [0, 1, -1, 127, 128, 255, 256, -128, -129, 32767, 32768, 65535, 65536, -32768, -32769, 0x12345678, 2147483647, -2147483648])
	{
		trace("int", i, Fixed.ints(bytes, i));
	}
	for each (var u:uint in [0, 200, 40000, 2147483648, 4294967295, 0x89ABCDEF])
	{
		trace("uint", u, Fixed.uints(bytes, u));
	}
	for each (var n:Number in [300.7, -1.5, 0.99, -0.99, 2147483648, -2147483649, 4294967301, 1e20, -1e20, NaN, Infinity, -Infinity])
	{
		trace("number", n, Fixed.numbers(bytes, n));
	}
	for each (var v:* in ["12", "0x10", " 7 ", "abc", "", null, undefined, true, false, 2.5, {valueOf: function():*
			{
				return -3;
			}
		}])
	{
		trace("untyped", v is String ? "'" + v + "'" : typeof v == "object" && v ? "object" : v, Fixed.untyped(bytes, v));
	}
	for each (var c:int in [0, 5, 300, -7, 4000])
	{
		trace("computed", c, Fixed.computed(bytes, c, c / 4, c == 5 ? NaN : c));
	}
	trace("chained", Fixed.chained(bytes));
	for each (var f:Number in [0, -0.0, 0.1, 1.5, -2.25, 16777217, 3.4028234663852886e38, 3.4028235677973366e38, 1e39, -1e39, 1e-46, 1.401298464324817e-45, 5e-324, 1.7976931348623157e308, Infinity, -Infinity, NaN, 0 / 0])
	{
		trace("float", f, Fixed.floats(bytes, f));
	}
	trace("booleans", Fixed.booleans(bytes));
	for each (var write:String in ["bigEndian", "littleEndian"])
	{
		for each (var read:String in ["bigEndian", "littleEndian"])
		{
			trace("order", write, read, Fixed.orders(bytes, write, read));
		}
	}
	trace("positions", Fixed.positions(bytes));
	for (var which:int = 0; which < READERS.length; which++)
	{
		trace("ends", READERS[which], Fixed.ends(bytes, which));
	}
	probe("results", function():*
		{
			const empty:ByteArray = new ByteArray();
			return Fixed.results(empty) + " | " + Fixed.results(empty) + " | " + Fixed.results(new Masked());
		});
	probe("growth", function():*
		{
			return Fixed.growth(bytes) + " | " + Fixed.growth(new ByteArray());
		});
	probe("appends", function():*
		{
			const masked:Masked = new Masked();
			return Fixed.appends(bytes) + " || " + Fixed.appends(new ByteArray()) + " || " + Fixed.appends(new Tagged()) + " || " + Fixed.appends(masked) + " " + masked.calls;
		});
	probe("replaced", function():*
		{
			const masked:Masked = new Masked();
			return Fixed.replaced(bytes) + " | " + Fixed.replaced(new Tagged()) + " | " + Fixed.replaced(masked) + " " + masked.calls;
		});
	for (var far:int = 0; far < 5; far++)
	{
		probe("far write " + far, function():*
			{
				return Fixed.farWrite(bytes, 0xFFFFFFFF, far) + " | " + Fixed.farWrite(bytes, 0xFFFFFFFC, far) + " | " + Fixed.farWrite(new Masked(), 0xFFFFFFFF, far);
			});
	}
	probe("far read", function():*
		{
			bytes.length = 4;
			bytes.position = 0xFFFFFFFF;
			return Fixed.shortRead(bytes, 1) + " " + Fixed.shortRead(bytes, 5) + " " + Fixed.shortRead(bytes, 8);
		});
	probe("class loaded later", function():*
		{
			const domain:Domain = new Domain(Domain.currentDomain);
			domain.loadBytes(unhex(LATE));
			const Late:Class = domain.getClass("late.Late");
			const late:ByteArray = new Late();
			return Fixed.through(late) + " " + late["calls"] + " | " + Fixed.appends(late) + " " + late["calls"] + " | " + Fixed.ints(late, -2) + " " + late["calls"];
		});
	probe("subclass overriding", function():*
		{
			const masked:Masked = new Masked();
			return Fixed.through(masked) + " " + masked.calls + " | " + Fixed.throughMasked(masked) + " " + masked.calls + " | " + Fixed.ints(masked, -2) + " " + masked.calls + " | " + Fixed.booleans(masked) + " " + masked.calls;
		});
	probe("subclass", function():*
		{
			const tagged:Tagged = new Tagged();
			return Fixed.through(tagged) + " | " + Fixed.throughTagged(tagged) + " | " + Fixed.floats(tagged, 0.1);
		});
	probe("untyped receiver", function():*
		{
			return Fixed.throughAny(bytes) + " | " + Fixed.throughAny(new Masked()) + " | " + Fixed.throughInterfaces(bytes, bytes, bytes);
		});
	probe("untyped receiver wrong", function():*
		{
			return Fixed.throughAny({});
		});
	probe("null", function():*
		{
			return Fixed.onNull(null, []);
		});
	probe("memory", function():*
		{
			return Fixed.memory(new ByteArray());
		});
	probe("memory of a subclass", function():*
		{
			const masked:Masked = new Masked();
			return Fixed.memory(masked) + " " + masked.calls;
		});
	probe("shareable", function():*
		{
			return Fixed.shareable(new ByteArray());
		});
}
