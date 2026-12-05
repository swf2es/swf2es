package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.display.Stage3D;
	import flash.display3D.Context3D;
	import flash.display3D.IndexBuffer3D;
	import flash.display3D.Program3D;
	import flash.display3D.VertexBuffer3D;
	import flash.display3D.textures.CubeTexture;
	import flash.display3D.textures.RectangleTexture;
	import flash.display3D.textures.Texture;
	import flash.display3D.textures.TextureBase;
	import flash.events.Event;
	import flash.utils.ByteArray;

	// Texture reads in AGAL 2's conditionals, as a multi-texture shader picks one atlas of
	// many: each sampler state, declared by the program or set after it is selected, and
	// beside each the same read outside a conditional.
	public class BranchTextures extends Sprite
	{
		public var complete:Boolean = false;
		private var context:Context3D;
		private var vertices:VertexBuffer3D;
		private var indices:IndexBuffer3D;
		private var pixels:BitmapData;
		private var vertex:ByteArray;
		private var chains:Array = [];
		private var cubes:Array = [];
		private var rectangles:Array = [];

		private static const CHARS:String = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
		private static const FILTERS:Array = ["nearest", "linear", "anisotropic2x", "anisotropic4x"];
		private static const MIPS:Array = ["mipnone", "mipnearest", "miplinear"];

		public function BranchTextures()
		{
			var slot:Stage3D = stage.stage3Ds[0];
			slot.addEventListener(Event.CONTEXT3D_CREATE, function(event:Event):void
				{
					context = slot.context3D;
					context.enableErrorChecking = true;
					context.configureBackBuffer(64, 64, 0, false);
					vertices = context.createVertexBuffer(4, 7);
					vertices.uploadFromVector(Vector.<Number>([
									-1, 1, 0.5, 1, 0, 0, 1, 1, 1, 0.5, 1, 1, 0, 1,
									-1, -1, 0.5, 1, 0, 1, 1, 1, -1, 0.5, 1, 1, 1, 1
								]), 0, 4);
					indices = context.createIndexBuffer(6);
					indices.uploadFromVector(Vector.<uint>([0, 1, 2, 2, 1, 3]), 0, 6);
					context.setVertexBufferAt(0, vertices, 0, "float4");
					context.setVertexBufferAt(1, vertices, 4, "float3");
					context.setCulling("none");
					pixels = new BitmapData(64, 64, true, 0);
					// v0 the uv scaled by vc0 and moved by vc1, v1 the uv itself, v2 the uv scaled by vc2.
					vertex = header(false);
					emit(vertex, 0, 0x030f0000, 0xe4000000, 0);
					emit(vertex, 3, 0x020f0000, 0xe4000001, 0, 0xe4000000, 1);
					emit(vertex, 1, 0x040f0000, 0xe4000000, 2, 0xe4000001, 1);
					emit(vertex, 0, 0x040f0001, 0xe4000001, 0);
					emit(vertex, 3, 0x020f0000, 0xe4000001, 0, 0xe4000002, 1);
					emit(vertex, 1, 0x040f0002, 0xe4000000, 2, 0xe4000001, 1);
					// fc0 a half, which the conditionals compare the uv with; fc1 what no branch writes.
					context.setProgramConstantsFromVector("fragment", 0, Vector.<Number>([0.5, 0.5, 0.5, 0.5, 0, 0, 0, 1]));
					textures();
					declared();
					ignored();
					overridden();
					picked();
					coordinates();
					cubeReads();
					rectangleReads();
					compressedReads();
					bind([]);
					context.dispose(false);
					complete = true;
					trace("branchtextures complete");
				});
			slot.requestContext3D("auto", "standard");
		}

		private function atf(text:String):ByteArray
		{
			var out:ByteArray = new ByteArray();
			var bits:int = 0, value:int = 0;
			for (var i:int = 0; i < text.length; i++)
			{
				var c:int = CHARS.indexOf(text.charAt(i));
				if (c < 0)
				{
					continue;
				}
				value = (value << 6) | c;
				bits += 6;
				if (bits >= 8)
				{
					bits -= 8;
					out.writeByte((value >> bits) & 255);
				}
			}
			out.position = 0;
			return out;
		}

		private function header(fragment:Boolean):ByteArray
		{
			var bytes:ByteArray = new ByteArray();
			bytes.endian = "littleEndian";
			bytes.writeByte(0xa0);
			bytes.writeUnsignedInt(2);
			bytes.writeByte(0xa1);
			bytes.writeByte(fragment ? 1 : 0);
			return bytes;
		}

		private function emit(bytes:ByteArray, op:uint, dest:uint, a:uint, at:uint, b:uint = 0, bt:uint = 0):void
		{
			bytes.writeUnsignedInt(op);
			bytes.writeUnsignedInt(dest);
			bytes.writeUnsignedInt(a);
			bytes.writeUnsignedInt(at);
			bytes.writeUnsignedInt(b);
			bytes.writeUnsignedInt(bt);
		}

		private function tex(bytes:ByteArray, coordinate:int, slot:int, flags:uint, bias:int):void
		{
			emit(bytes, 0x28, 0x020f0001, 0xe4000000 | coordinate, 4, ((bias & 255) << 16) | slot, flags | 5);
		}

		// The right half reads one sampler and the left another: ifg v1.x, fc0.x; tex; els; tex; eif.
		private function two(flags:uint, bias:int, right:int = 0, left:int = 1, rightCoordinate:int = 0,
				leftCoordinate:int = 0, leftFlags:int = -1):ByteArray
		{
			var bytes:ByteArray = header(true);
			emit(bytes, 0, 0x020f0001, 0xe4000001, 1);
			emit(bytes, 0x1e, 0, 0x00000001, 4, 0x00000000, 1);
			tex(bytes, rightCoordinate, right, flags, bias);
			emit(bytes, 0x20, 0, 0, 0);
			tex(bytes, leftCoordinate, left, leftFlags < 0 ? flags : leftFlags, bias);
			emit(bytes, 0x21, 0, 0, 0);
			emit(bytes, 0, 0x030f0000, 0xe4000001, 2);
			return bytes;
		}

		// Each quadrant reads its own sampler, in conditionals nested as a batch of four textures nests them.
		private function four(flags:uint, bias:int):ByteArray
		{
			var bytes:ByteArray = header(true);
			emit(bytes, 0, 0x020f0001, 0xe4000001, 1);
			emit(bytes, 0x1e, 0, 0x00000001, 4, 0x00000000, 1);
			emit(bytes, 0x1e, 0, 0x55000001, 4, 0x00000000, 1);
			tex(bytes, 0, 0, flags, bias);
			emit(bytes, 0x20, 0, 0, 0);
			tex(bytes, 0, 1, flags, bias);
			emit(bytes, 0x21, 0, 0, 0);
			emit(bytes, 0x20, 0, 0, 0);
			emit(bytes, 0x1e, 0, 0x55000001, 4, 0x00000000, 1);
			tex(bytes, 0, 2, flags, bias);
			emit(bytes, 0x20, 0, 0, 0);
			tex(bytes, 0, 3, flags, bias);
			emit(bytes, 0x21, 0, 0, 0);
			emit(bytes, 0x21, 0, 0, 0);
			emit(bytes, 0, 0x030f0000, 0xe4000001, 2);
			return bytes;
		}

		// The same read with no conditional about it.
		private function flat(flags:uint, bias:int, slot:int = 0, coordinate:int = 0):ByteArray
		{
			var bytes:ByteArray = header(true);
			tex(bytes, coordinate, slot, flags, bias);
			emit(bytes, 0, 0x030f0000, 0xe4000001, 2);
			return bytes;
		}

		private function colour(level:int, which:int):uint
		{
			var r:int = 32 + 24 * level, g:int = 192 - 24 * level, b:int = 16 + 16 * level;
			switch (which)
			{
				case 1:
					return 0xff000000 | (g << 16) | (b << 8) | r;
				case 2:
					return 0xff000000 | (b << 16) | (r << 8) | g;
				case 3:
					return 0xff000000 | ((255 - r) << 16) | (g << 8) | (255 - b);
			}
			return 0xff000000 | (r << 16) | (g << 8) | b;
		}

		// Square textures, so that no state's read is anisotropic, each level a colour of its own.
		private function textures():void
		{
			var which:int, level:int, bitmap:BitmapData;
			for (which = 0; which < 4; which++)
			{
				var texture:Texture = context.createTexture(64, 64, "bgra", false);
				var cube:CubeTexture = which < 2 ? context.createCubeTexture(64, "bgra", false) : null;
				for (level = 0; level < 7; level++)
				{
					bitmap = new BitmapData(64 >> level, 64 >> level, true, colour(level, which));
					texture.uploadFromBitmapData(bitmap, level);
					for (var face:int = 0; cube && face < 6; face++)
					{
						cube.uploadFromBitmapData(bitmap, face, level);
					}
					bitmap.dispose();
				}
				chains.push(texture);
				if (cube)
				{
					cubes.push(cube);
				}
			}
			for (which = 0; which < 2; which++)
			{
				var rectangle:RectangleTexture = context.createRectangleTexture(4, 4, "bgra", false);
				bitmap = new BitmapData(4, 4, true, 0);
				for (var i:int = 0; i < 16; i++)
				{
					bitmap.setPixel32(i & 3, i >> 2, colour(((i >> 1) & 1) + (i >> 3) * 2, which + 2));
				}
				rectangle.uploadFromBitmapData(bitmap);
				bitmap.dispose();
				rectangles.push(rectangle);
			}
		}

		private function bind(list:Array):void
		{
			for (var slot:int = 0; slot < 4; slot++)
			{
				context.setTextureAt(slot, slot < list.length ? list[slot] : null);
			}
		}

		private function sample(label:String):void
		{
			context.clear(0, 0, 0, 1);
			context.drawTriangles(indices);
			context.drawToBitmapData(pixels);
			trace("branchtextures", label, pixels.getPixel32(16, 16).toString(16), pixels.getPixel32(48, 16).toString(16),
					pixels.getPixel32(16, 48).toString(16), pixels.getPixel32(48, 48).toString(16));
		}

		private function constants(scale:Number, cube:Boolean, second:Number):void
		{
			context.setProgramConstantsFromVector("vertex", 0, Vector.<Number>([scale, scale, 1, 1,
							cube ? -1 : 0, cube ? -1 : 0, 0, 0, second, second, 1, 1]));
		}

		private function draw(label:String, fragment:ByteArray, scale:Number = 4, cube:Boolean = false,
				after:Function = null):void
		{
			var program:Program3D = context.createProgram();
			var phase:String = "upload";
			try
			{
				program.upload(vertex, fragment);
				phase = "select";
				context.setProgram(program);
				constants(scale, cube, 1);
				if (after != null)
				{
					after();
				}
				phase = "draw";
				sample(label);
			}
			catch (error:Error)
			{
				trace("branchtextures", label, phase, error.name, error.errorID);
			}
			program.dispose();
		}

		private function states(slots:int, filter:String, mip:String):Function
		{
			return function():void
			{
				for (var slot:int = 0; slot < slots; slot++)
				{
					context.setSamplerStateAt(slot, "clamp", filter, mip);
				}
			};
		}

		// The state each program declares: a quad minified four times reads level 2, less its bias.
		private function declared():void
		{
			for each (var filter:int in [0, 1, 3])
			{
				for (var mip:int = 0; mip < 3; mip++)
				{
					for each (var bias:int in [-128, -9, -8, -1, 0, 1, 8, 12, 127])
					{
						var flags:uint = (filter << 28) | (mip << 24);
						var label:String = "f" + filter + "m" + mip + "b" + bias;
						bind([chains[0], chains[1]]);
						draw("two-" + label, two(flags, bias));
						bind([chains[0]]);
						draw("flat-" + label, flat(flags, bias));
					}
				}
			}
		}

		// ignoresampler: the state is setSamplerStateAt's alone.
		private function ignored():void
		{
			for each (var filter:String in FILTERS)
			{
				for each (var mip:String in MIPS)
				{
					for each (var bias:int in [0, 12])
					{
						var label:String = filter + "-" + mip + "-b" + bias;
						bind([chains[0], chains[1]]);
						draw("ignore-two-" + label, two(0x00040000, bias), 4, false, states(2, filter, mip));
						bind([chains[0]]);
						draw("ignore-flat-" + label, flat(0x00040000, bias), 4, false, states(1, filter, mip));
					}
				}
			}
		}

		// A state set after the program is selected, over the one it declares.
		private function overridden():void
		{
			bind([chains[0], chains[1]]);
			draw("override-mips", two(0, 12), 4, false, states(2, "linear", "miplinear"));
			draw("override-nearest-mips", two(0x10000000, 0), 4, false, states(2, "nearest", "mipnearest"));
			draw("override-anisotropic", two(0, 12), 4, false, states(2, "anisotropic4x", "mipnone"));
			draw("override-none", two(0x12000000, 12), 4, false, states(2, "nearest", "mipnone"));
			draw("override-one", two(0, 0), 4, false, function():void
				{
					context.setSamplerStateAt(1, "clamp", "linear", "miplinear");
				});
			var program:Program3D = context.createProgram();
			program.upload(vertex, two(0, 8));
			context.setProgram(program);
			constants(4, false, 1);
			sample("sequence-declared");
			context.setSamplerStateAt(0, "clamp", "linear", "miplinear");
			sample("sequence-right-mips");
			context.setSamplerStateAt(1, "clamp", "nearest", "mipnearest");
			sample("sequence-both-mips");
			context.setSamplerStateAt(0, "clamp", "nearest", "mipnone");
			sample("sequence-left-mips");
			context.setProgram(program);
			sample("sequence-selected-again");
			context.setSamplerStateAt(1, "clamp", "linear", "miplinear");
			constants(8, false, 1);
			sample("sequence-smaller");
			program.upload(vertex, two(0, 0));
			sample("sequence-uploaded-again");
			program.dispose();
		}

		// One of four textures by quadrant.
		private function picked():void
		{
			bind(chains);
			draw("four-none", four(0, 0));
			draw("four-linear", four(0x10000000, 0));
			draw("four-nearest-mips", four(0x01000000, 0));
			draw("four-mips", four(0x12000000, 0));
			draw("four-mips-bias", four(0x12000000, 12));
			draw("four-ignore", four(0x00040000, 0), 4, false, states(4, "linear", "miplinear"));
			draw("four-override-one", four(0, 0), 4, false, function():void
				{
					context.setSamplerStateAt(2, "clamp", "linear", "miplinear");
				});
			draw("four-override-all", four(0, 8), 4, false, states(4, "nearest", "mipnearest"));
		}

		// One sampler read from two varyings: v0 minified four times in the right half, v2 not at all in the left.
		private function coordinates():void
		{
			bind([chains[0]]);
			for (var mip:int = 0; mip < 3; mip++)
			{
				draw("coordinates-m" + mip, two(0x10000000 | (mip << 24), 0, 0, 0, 0, 2));
				draw("coordinates-override-m" + mip, two(0x10000000, 0, 0, 0, 0, 2), 4, false, states(1, "linear", MIPS[mip]));
			}
		}

		private function cubeReads():void
		{
			for (var filter:int = 0; filter < 2; filter++)
			{
				for (var mip:int = 0; mip < 3; mip++)
				{
					for each (var bias:int in [0, 8, 12])
					{
						var flags:uint = (filter << 28) | (mip << 24) | 0x1000;
						var label:String = "f" + filter + "m" + mip + "b" + bias;
						bind([cubes[0], cubes[1]]);
						draw("cube-two-" + label, two(flags, bias), 2, true);
						bind([cubes[0]]);
						draw("cube-flat-" + label, flat(flags, bias), 2, true);
					}
				}
			}
			bind([cubes[0], cubes[1]]);
			draw("cube-override", two(0x1000, 8), 2, true, states(2, "linear", "miplinear"));
			draw("cube-ignore", two(0x41000, 8), 2, true, states(2, "nearest", "mipnearest"));
		}

		// A rectangle texture has one level, and its sampler none to filter between.
		private function rectangleReads():void
		{
			for (var filter:int = 0; filter < 2; filter++)
			{
				bind(rectangles);
				draw("rectangle-two-f" + filter, two(filter << 28, 0), 1);
				draw("rectangle-ignore-f" + filter, two(0x00040000, 0), 1, false, states(2, FILTERS[filter], "mipnone"));
				bind([rectangles[0]]);
				draw("rectangle-flat-f" + filter, flat(filter << 28, 0), 1);
			}
		}

		// DXT5 in the right half and DXT1 in the left, each named by its sampler.
		private function compressedReads():void
		{
			var alpha:Texture = context.createTexture(32, 32, "compressedAlpha", false);
			alpha.uploadCompressedTextureFromByteArray(atf("ATF_compressed-alpha"), 0);
			var opaque:Texture = context.createTexture(64, 64, "compressed", false);
			opaque.uploadCompressedTextureFromByteArray(atf("ATF_compressed"), 0);
			for (var mip:int = 0; mip < 3; mip += 2)
			{
				bind([alpha, opaque]);
				draw("compressed-two-m" + mip, two(0x200 | (mip << 24), 0, 0, 1, 0, 0, 0x100 | (mip << 24)), 1);
				draw("compressed-override-m" + mip, two(0x200, 0, 0, 1, 0, 0, 0x100), 1, false, states(2, "linear", MIPS[mip]));
				bind([alpha]);
				draw("compressed-flat-alpha-m" + mip, flat(0x200 | (mip << 24), 0), 1);
				bind([opaque]);
				draw("compressed-flat-m" + mip, flat(0x100 | (mip << 24), 0), 1);
			}
			bind([]);
			alpha.dispose();
			opaque.dispose();
		}
	}
}
