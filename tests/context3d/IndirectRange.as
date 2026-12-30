package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.display.Stage3D;
	import flash.display3D.Context3D;
	import flash.display3D.IndexBuffer3D;
	import flash.display3D.Program3D;
	import flash.display3D.VertexBuffer3D;
	import flash.events.Event;
	import flash.utils.ByteArray;

	// Which of the standard profiles' 250 vertex constants an indirect read
	// reaches, by its address and by its offset, in each AGAL version.
	public class IndirectRange extends Sprite
	{
		public var complete:Boolean = false;
		private static const ADDRESSES:Array = [-1, 0, 1, 49, 126, 127, 128, 129, 200, 248, 249, 250, 255, 256, 300];
		private static const OFFSETS:Array = [0, 1, 2, 100, 126, 127, 128, 129, 200, 249, 250, 254, 255];
		private var c:Context3D;
		private var quad:VertexBuffer3D;
		private var address:VertexBuffer3D;
		private var indices:IndexBuffer3D;
		private var pixels:BitmapData;

		public function IndirectRange()
		{
			var slot:Stage3D = stage.stage3Ds[0];
			slot.addEventListener(Event.CONTEXT3D_CREATE, function(event:Event):void
				{
					c = slot.context3D;
					c.enableErrorChecking = true;
					c.configureBackBuffer(64, 64, 0, false);
					quad = c.createVertexBuffer(4, 4);
					quad.uploadFromVector(Vector.<Number>([-1, 1, 0, 1, 1, 1, 0, 1, 1, -1, 0, 1, -1, -1, 0, 1]), 0, 4);
					address = c.createVertexBuffer(4, 1);
					indices = c.createIndexBuffer(6);
					indices.uploadFromVector(Vector.<uint>([0, 1, 2, 0, 2, 3]), 0, 6);
					c.setVertexBufferAt(0, quad, 0, "float4");
					c.setVertexBufferAt(1, address, 0, "float1");
					pixels = new BitmapData(64, 64, true, 0);
					run();
					c.dispose(false);
					complete = true;
					trace("indirectrange complete");
				});
			slot.requestContext3D("auto", "standardExtended");
		}

		private function agal(version:int, fragment:Boolean, rows:Array):ByteArray
		{
			var b:ByteArray = new ByteArray();
			b.endian = "littleEndian";
			b.writeByte(0xa0);
			b.writeUnsignedInt(version);
			b.writeByte(0xa1);
			b.writeByte(fragment ? 1 : 0);
			for each (var row:Array in rows)
			{
				for each (var word:uint in row)
				{
					b.writeUnsignedInt(word);
				}
			}

			return b;
		}

		// The register a read reaches: its number is in red, and blue tells it from none.
		private function register():String
		{
			c.clear(0, 1, 0, 1);
			c.drawTriangles(indices);
			c.drawToBitmapData(pixels);
			var p:uint = pixels.getPixel(32, 32);

			return p == 0 ? "-" : (p & 0xffff) == 0xff ? String(p >> 16) : p.toString(16);
		}

		private function probe(version:int, kind:String, rows:Array, offset:int, row:int = 0):void
		{
			var program:Program3D = c.createProgram();
			var line:Array = [];
			try
			{
				program.upload(agal(version, false, rows), agal(version, true, [[0, 0x030f0000, 0xe4000000, 4, 0, 0]]));
				c.setProgram(program);
				for each (var at:Number in ADDRESSES)
				{
					// Of the registers past 249 AIR keeps some for itself, 254 and 256 among them.
					if (at + offset + row >= 250 && at + offset < 260)
					{
						line.push("own");
						continue;
					}

					address.uploadFromVector(Vector.<Number>([at, at, at, at]), 0, 4);
					line.push(register());
				}
			}
			catch (e:Error)
			{
				line.push(e.name + " " + e.errorID);
			}

			trace("indirectrange", "v" + version, kind, "+" + offset, line.join(" "));
			program.dispose();
		}

		private function run():void
		{
			var bank:Vector.<Number> = new Vector.<Number>();
			for (var i:int = 0; i < 250; i++)
			{
				bank.push(i / 255, 0, 1, 1);
			}

			c.setProgramConstantsFromVector("vertex", 0, bank);
			trace("indirectrange", "addresses", ADDRESSES.join(" "));
			var out:Array = [0, 0x030f0000, 0xe4000000, 0, 0, 0];
			for (var version:int = 1; version <= 3; version++)
			{
				for each (var offset:int in OFFSETS)
				{
					var low:uint = 0xe4000000 | (offset << 16);
					probe(version, "attribute", [out, [0, 0x040f0000, low | 1, 0x80000001, 0, 0]], offset);
				}

				// From a temporary, beside a direct read of the last register.
				probe(version, "temporary", [out, [0, 0x020f0000, 0xe4000001, 0, 0, 0],
							[0, 0x020f0001, 0xe4000000 | (version == 1 ? 127 : 249), 1, 0, 0],
							[0, 0x040f0000, 0xe4010000, 0x80000201, 0, 0]], 1);

				// A matrix's rows, the first three and then the last: m44 vt1, (1, 0, 0, 0),
				// vc[va1.x + offset] leaves each row's number in a channel.
				for each (offset in [0, 124, 125, 126, 127, 128])
				{
					var rows:Array = [out, [0, 0x020f0000, 0x57000000, 1, 0, 0],
							[0x18, 0x020f0001, 0xe4000000, 2, 0xe4000001 | (offset << 16), 0x80000001],
							[0, 0x04080000, 0xff000000, 0, 0, 0]];
					probe(version, "rows", rows.concat([[0, 0x04070000, 0xe4000001, 2, 0, 0]]), offset, 3);
					probe(version, "last-row", rows.concat([[0, 0x04070000, 0xff000001, 2, 0, 0]]), offset, 3);
				}
			}
		}
	}
}
