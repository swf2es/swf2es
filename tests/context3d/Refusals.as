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
	import flash.events.Event;
	import flash.geom.Matrix3D;
	import flash.geom.Rectangle;
	import flash.utils.ByteArray;

	// What Context3D and its resources say of the arguments, programs and draws they refuse: the
	// whole message, which of several faults it is of, and what goes unsaid without error checking
	// or once the context is disposed.
	public class Refusals extends Sprite
	{
		public var complete:Boolean = false;
		private var c:Context3D;
		private var other:Context3D;
		private var vertices:VertexBuffer3D;
		private var indices:IndexBuffer3D;
		private var texture:Texture;
		private var cube:CubeTexture;
		private var rectangle:RectangleTexture;
		private var red:Program3D;
		private var version:int = 1;
		private const shot:BitmapData = new BitmapData(64, 64, false, 0);

		public function Refusals()
		{
			var made:int = 0;
			for (var i:int = 0; i < 2; i++)
			{
				stage.stage3Ds[i].addEventListener(Event.CONTEXT3D_CREATE, function(event:Event):void
					{
						if (++made == 2)
						{
							created();
						}
					});
				stage.stage3Ds[i].requestContext3D("auto", "standard");
			}
		}

		private function created():void
		{
			c = stage.stage3Ds[0].context3D;
			other = stage.stage3Ds[1].context3D;
			c.enableErrorChecking = true;
			c.configureBackBuffer(64, 64, 0, true);
			vertices = c.createVertexBuffer(3, 2);
			vertices.uploadFromVector(Vector.<Number>([-1, -1, 3, -1, -1, 3]), 0, 3);
			indices = c.createIndexBuffer(6);
			indices.uploadFromVector(Vector.<uint>([0, 1, 2, 0, 1, 2]), 0, 6);
			texture = c.createTexture(16, 16, "bgra", false);
			texture.uploadFromBitmapData(new BitmapData(16, 16, false, 0x00ff00));
			cube = c.createCubeTexture(16, "bgra", false);
			rectangle = c.createRectangleTexture(16, 16, "bgra", false);
			c.setProgramConstantsFromVector("fragment", 0, Vector.<Number>([1, 0, 0, 1]));
			red = program([position()], [solid()]);
			names();
			values();
			uploads();
			for (version = 1; version <= 2; version++)
			{
				shaders();
			}
			version = 2;
			conditionals();
			version = 1;
			draws();
			c.enableErrorChecking = false;
			draws();
			c.enableErrorChecking = true;
			c.dispose(false);
			trace("refusals", "disposed");
			names();
			values();
			nothing();
			c.enableErrorChecking = false;
			nothing();
			complete = true;
			trace("refusals complete");
		}

		private function test(label:String, call:Function):void
		{
			try
			{
				var result:* = call();
				trace("refusals", label, result === undefined ? "accepted" : result);
			}
			catch (error:Error)
			{
				trace("refusals", label, error);
			}
		}

		private function instruction(code:uint, target:uint, a:Array = null, b:Array = null):Array
		{
			return [code, target, a ? a[0] : 0, a ? a[1] : 0, b ? b[0] : 0, b ? b[1] : 0];
		}

		private function target(type:int, index:int = 0, mask:int = 15):uint
		{
			return type << 24 | mask << 16 | index;
		}

		private function source(type:uint, index:int = 0, swizzle:uint = 0xe4):Array
		{
			return [swizzle << 24 | index, type];
		}

		private function position():Array
		{
			return instruction(0, target(3), source(0));
		}

		private function solid():Array
		{
			return instruction(0, target(3), source(1));
		}

		private function sampled(flags:uint = 0, sampler:uint = 0, to:uint = 0x030f0000):Array
		{
			return [0x28, to, 0xe4000000, 4, sampler, flags | 5];
		}

		private function agal(kind:int, instructions:Array):ByteArray
		{
			var bytes:ByteArray = new ByteArray();
			bytes.endian = "littleEndian";
			bytes.writeByte(0xa0);
			bytes.writeUnsignedInt(version);
			bytes.writeByte(0xa1);
			bytes.writeByte(kind);
			for (var i:int = 0; i < instructions.length; i++)
			{
				for (var j:int = 0; j < 6; j++)
				{
					bytes.writeUnsignedInt(instructions[i][j]);
				}
			}
			return bytes;
		}

		private function program(vertex:Array, fragment:Array):Program3D
		{
			var made:Program3D = c.createProgram();
			made.upload(agal(0, vertex), agal(1, fragment));
			return made;
		}

		private function vertex(label:String, ...instructions):void
		{
			test("v" + version + " " + label, function():void
				{
					program(instructions, [solid()]).dispose();
				});
		}

		private function fragment(label:String, ...instructions):void
		{
			test("f" + version + " " + label, function():void
				{
					program([position(), instruction(0, target(4), source(0)), instruction(0, target(4, 1), source(0))], instructions).dispose();
				});
		}

		// Each string a call takes, null and one that is not among its values.
		private function names():void
		{
			const values:Array = [null, "bad"];
			for (var i:int = 0; i < values.length; i++)
			{
				var value:String = values[i];
				test("vertexStreamFormat " + value, function():void
					{
						c.setVertexBufferAt(99, vertices, 0, value);
					});
				test("no buffer " + value, function():void
					{
						c.setVertexBufferAt(0, null, 0, value);
					});
				test("textureFormat " + value, function():void
					{
						c.createTexture(0, 0, value, false);
					});
				test("cube textureFormat " + value, function():void
					{
						c.createCubeTexture(0, value, false);
					});
				test("rectangle textureFormat " + value, function():void
					{
						c.createRectangleTexture(0, 0, value, false);
					});
				test("vertex bufferUsage " + value, function():void
					{
						c.createVertexBuffer(1, 1, value);
					});
				test("index bufferUsage " + value, function():void
					{
						c.createIndexBuffer(1, value);
					});
				test("sourceFactor " + value, function():void
					{
						c.setBlendFactors(value, value);
					});
				test("destinationFactor " + value, function():void
					{
						c.setBlendFactors("one", value);
					});
				test("triangleFaceToCull " + value, function():void
					{
						c.setCulling(value);
					});
				test("passCompareMode " + value, function():void
					{
						c.setDepthTest(true, value);
					});
				test("triangleFace " + value, function():void
					{
						c.setStencilActions(value, value);
					});
				test("compareMode " + value, function():void
					{
						c.setStencilActions("none", value, value);
					});
				test("actionOnBothPass " + value, function():void
					{
						c.setStencilActions("none", "always", value, value);
					});
				test("actionOnDepthFail " + value, function():void
					{
						c.setStencilActions("none", "always", "keep", value, value);
					});
				test("actionOnDepthPassStencilFail " + value, function():void
					{
						c.setStencilActions("none", "always", "keep", "keep", value);
					});
				test("wrap " + value, function():void
					{
						c.setSamplerStateAt(99, value, value, value);
					});
				test("filter " + value, function():void
					{
						c.setSamplerStateAt(99, "clamp", value, value);
					});
				test("mipfilter " + value, function():void
					{
						c.setSamplerStateAt(99, "clamp", "nearest", value);
					});
				test("vector programType " + value, function():void
					{
						c.setProgramConstantsFromVector(value, 999, new <Number>[]);
					});
				test("matrix programType " + value, function():void
					{
						c.setProgramConstantsFromMatrix(value, 999, new Matrix3D());
					});
				test("bytes programType " + value, function():void
					{
						c.setProgramConstantsFromByteArray(value, 999, 1, new ByteArray(), 0);
					});
			}
		}

		// Null objects, and indexes, counts and sizes out of range, where others are wrong too.
		private function values():void
		{
			const four:Vector.<Number> = new <Number>[0, 0, 0, 0];
			test("vector null", function():void
				{
					c.setProgramConstantsFromVector("bad", -1, null);
				});
			test("vector -1", function():void
				{
					c.setProgramConstantsFromVector("vertex", -1, four);
				});
			test("vector short", function():void
				{
					c.setProgramConstantsFromVector("vertex", 0, new <Number>[0, 0, 0]);
				});
			test("vector 2 of 1", function():void
				{
					c.setProgramConstantsFromVector("vertex", 0, four, 2);
				});
			test("vector -2 registers", function():void
				{
					c.setProgramConstantsFromVector("vertex", 0, four, -2);
				});
			test("matrix null", function():void
				{
					c.setProgramConstantsFromMatrix("bad", -1, null);
				});
			test("bytes null", function():void
				{
					c.setProgramConstantsFromByteArray("bad", -1, 1, null, 0);
				});
			test("bytes short", function():void
				{
					c.setProgramConstantsFromByteArray("vertex", 999, 1, new ByteArray(), 0);
				});
			test("texture at 99", function():void
				{
					c.setTextureAt(99, null);
				});
			test("texture at 0", function():void
				{
					c.setTextureAt(0, texture);
					c.setTextureAt(0, null);
				});
			test("sampler 99", function():void
				{
					c.setSamplerStateAt(99, "clamp", "nearest", "mipnone");
				});
			test("vertex 99", function():void
				{
					c.setVertexBufferAt(99, vertices, 0, "float1");
				});
			test("program null", function():void
				{
					c.setProgram(null);
				});
			test("vertices vector null", function():void
				{
					vertices.uploadFromVector(null, -1, 1);
				});
			test("vertices vector past", function():void
				{
					vertices.uploadFromVector(new <Number>[0, 0, 0, 0], 2, 2);
				});
			test("vertices bytes null", function():void
				{
					vertices.uploadFromByteArray(null, 0, -1, 1);
				});
			test("indices vector null", function():void
				{
					indices.uploadFromVector(null, -1, 1);
				});
			test("texture bitmap null", function():void
				{
					texture.uploadFromBitmapData(null, 9);
				});
			test("texture level 9", function():void
				{
					texture.uploadFromBitmapData(shot, 9);
				});
			test("texture bytes null", function():void
				{
					texture.uploadFromByteArray(null, 0, 9);
				});
			test("cube bitmap null", function():void
				{
					cube.uploadFromBitmapData(null, 9, 9);
				});
			test("cube side 9", function():void
				{
					cube.uploadFromBitmapData(shot, 9, 9);
				});
			test("rectangle bitmap null", function():void
				{
					rectangle.uploadFromBitmapData(null);
				});
			const buffers:Array = [[-1, 0], [0, 65], [65536, 0], [0, 1], [1, 0]];
			for (var i:int = 0; i < buffers.length; i++)
			{
				test("vertices " + buffers[i], function():void
					{
						c.createVertexBuffer(buffers[i][0], buffers[i][1], "bad");
					});
			}
			const counts:Array = [-1, 0, 983040];
			for (i = 0; i < counts.length; i++)
			{
				test("indices " + counts[i], function():void
					{
						c.createIndexBuffer(counts[i], "bad");
					});
			}
			const sizes:Array = [[0, 3, 9], [-1, 16, -1], [3, 8192, -1], [8192, 2, -1], [2, 4, -1], [16, 16, -1], [16, 16, 9]];
			const formats:Array = ["bgra", "compressed", "rgbaHalfFloat"];
			for (var f:int = 0; f < formats.length; f++)
			{
				for (i = 0; i < sizes.length; i++)
				{
					test("texture " + formats[f] + " " + sizes[i], function():void
						{
							c.createTexture(sizes[i][0], sizes[i][1], formats[f], false, sizes[i][2]).dispose();
						});
					test("cube " + formats[f] + " " + sizes[i], function():void
						{
							c.createCubeTexture(sizes[i][0], formats[f], false, sizes[i][2]).dispose();
						});
					test("rectangle " + formats[f] + " " + sizes[i], function():void
						{
							c.createRectangleTexture(sizes[i][0], sizes[i][1], formats[f], false).dispose();
						});
				}
			}
		}

		// The bytes of a program, before any instruction of it is read.
		private function uploads():void
		{
			const good:Array = [agal(0, [position()]), agal(1, [solid()])];
			const empty:ByteArray = new ByteArray();
			const big:Array = [agal(0, [position()]), agal(1, [solid()])];
			big[0].endian = big[1].endian = "bigEndian";
			const pairs:Object = {"0 both null": [null, null], "1 no fragment": [empty, null], "2 empty vertex": [empty, big[1]],
					"3 empty fragment": [big[0], empty], "4 big vertex": [big[0], good[1]], "5 big fragment": [good[0], big[1]], "6 swapped": [good[1], good[0]]};
			const labels:Array = [];
			for (var label:String in pairs)
			{
				labels.push(label);
			}
			labels.sort();
			for (var i:int = 0; i < labels.length; i++)
			{
				test("upload " + labels[i], function():void
					{
						c.createProgram().upload(pairs[labels[i]][0], pairs[labels[i]][1]);
					});
			}
			// A header's bytes: the magic one, the version, the marker of the kind, and the kind.
			const changes:Array = [[0, 0], [1, 99], [5, 0], [6, 2]];
			for (i = 0; i < changes.length; i++)
			{
				for (var kind:int = 0; kind < 2; kind++)
				{
					test("upload byte " + changes[i] + " of " + kind, function():void
						{
							var changed:Array = [agal(0, [position()]), agal(1, [solid()])];
							changed[kind][changes[i][0]] = changes[i][1];
							c.createProgram().upload(changed[0], changed[1]);
						});
				}
			}
			const lengths:Array = [30, 32];
			for (i = 0; i < lengths.length; i++)
			{
				test("upload " + lengths[i] + " bytes", function():void
					{
						var cut:ByteArray = agal(0, [position()]);
						cut.length = lengths[i];
						c.createProgram().upload(cut, agal(1, [solid()]));
					});
			}
			var many:Array = [];
			for (i = 0; i < 201; i++)
			{
				many.push(position());
			}
			vertex.apply(null, ["201 instructions"].concat(many));
			test("disposed program", function():void
				{
					var disposed:Program3D = c.createProgram();
					disposed.dispose();
					disposed.upload(null, null);
				});
		}

		// Each operand, instruction and sampler AGAL refuses, and which fault it names of two.
		private function shaders():void
		{
			const v:Array = position();
			const f:Array = solid();
			for (var type:int = 0; type < 9; type++)
			{
				if (type != 7)
				{
					vertex("from " + type, instruction(0, target(2), source(type)), v);
					vertex("to " + type, instruction(0, target(type), source(0)), v);
					vertex("from far " + type, instruction(1, target(2), source(0), source(type, 999)), v);
				}
				fragment("from " + type, instruction(0, target(2), source(type)), f);
				fragment("to " + type, instruction(0, target(type), source(1)), f);
				fragment("from far " + type, instruction(1, target(2), source(4), source(type, 999)), f);
			}
			vertex("temporary component", instruction(0, target(2, 0, 1), source(0)), instruction(0, target(2, 1), source(2)), v);
			vertex("reserved", instruction(0, target(2), [0xe4000000, 0x10]), v);
			vertex("offset alone", instruction(0, target(2), [0xe4010000, 0]), v);
			vertex("mask 0", instruction(0, target(2, 0, 0), source(0)), v);
			vertex("indirect temporary", instruction(0, target(2), [0xe4000000, 0x80000002]), v);
			vertex("indirect by varying", instruction(0, target(2), [0xe4000000, 0x80000401]), v);
			fragment("indirect", instruction(0, target(2), [0xe4000000, 0x80000001]), f);
			fragment("color mask", instruction(0, target(3, 0, 7), source(1)));
			fragment("constants", instruction(1, target(2), source(1), source(1)), f);
			fragment("one constant", instruction(5, target(2), source(1)), f);
			fragment("unused operand", instruction(5, target(2), source(4), source(1)), f);
			fragment("nrm mask", instruction(0xe, target(2, 0, 3), source(4)), f);
			vertex("m44 swizzle", instruction(0x18, target(2), source(0), source(1, 0, 0)), v);
			vertex("m33 mask", instruction(0x17, target(2), source(0), source(1)), v);
			vertex("kil", v, [0x27, 0, 0, 0, 0, 0]);
			fragment("kil vector", [0x27, 0, 0xe4000000, 4, 0, 0], f);
			fragment("kil target", [0x27, target(2), 0, 4, 0, 0], f);
			fragment("opcode ted", [0x26, 0, 0, 0, 0, 0], f);
			fragment("opcode 99", [0x99, 0, 0, 0, 0, 0], f);
			fragment("no output", instruction(0, target(2), source(4)));
			vertex("no output", instruction(0, target(2), source(0)));
			fragment("varying 3", instruction(0, target(3), source(4, 3)));
			test("varying partial " + version, function():void
				{
					program([position(), instruction(0, target(4, 0, 3), source(0))], [instruction(0, target(3), source(4, 0, 0))]);
				});
			fragment("not a sampler", instruction(0x28, target(3), source(4), source(4)));
			fragment("sampler 99", sampled(0, 99));
			const flags:Array = [0x2000, 0x10000, 0x400000, 0x3000000, 0x60000000];
			for (var i:int = 0; i < flags.length; i++)
			{
				fragment("sampler flags " + flags[i].toString(16), sampled(flags[i]));
				fragment("sampler again " + flags[i].toString(16), sampled(0, 0, target(2)), sampled(flags[i] & 0x10101000));
			}
			fragment("sampler again biased", sampled(0, 0, target(2)), sampled(0, 0x80000));
			fragment("sampler again ignored", sampled(0, 0, target(2)), sampled(0x40000));
			test("both wrong " + version, function():void
				{
					program([instruction(0, target(1), source(0)), v], [instruction(0, target(1), source(4)), f]);
				});
		}

		private function conditionals():void
		{
			const f:Array = solid();
			const open:Array = [0x1c, 0, 0, 4, 0, 1];
			const otherwise:Array = [0x20, 0, 0, 0, 0, 0];
			const close:Array = [0x21, 0, 0, 0, 0, 0];
			const inside:Array = instruction(0, target(2), source(4));
			fragment("if vector", [0x1c, 0, 0xe4000000, 4, 0, 1], inside, close, f);
			fragment("if itself", [0x1c, 0, 0, 4, 0, 4], inside, close, f);
			fragment("if target", [0x1c, target(2), 0, 4, 0, 1], inside, close, f);
			fragment("if empty", open, close, f);
			fragment("if open", f, open, inside);
			fragment("if five deep", open, open, open, open, open, inside, close, close, close, close, close, f);
			fragment("else alone", otherwise, f);
			fragment("else twice", open, inside, otherwise, inside, otherwise, inside, close, f);
			fragment("end alone", close, f);
			fragment("end target", open, inside, [0x21, target(2), 0, 0, 0, 0], f);
			fragment("output in if", open, f, close);
			fragment("ddx in if", open, instruction(0x1a, target(2), source(4)), close, f);
			fragment("ddx of a constant", instruction(0x1a, target(2), source(1)), f);
			fragment("texture in if", instruction(0, target(2), source(4)), open, [0x28, target(2), 0xe4000000, 2, 0, 5], close, f);
			fragment("depth mask", f, instruction(0, target(6), source(4)));
			fragment("output twice", f, f);
			fragment("output gap", f, instruction(0, target(3, 2), source(1)));
		}

		// Draws, each after a clear, and the pixel they leave.
		private function draw(label:String, first:int = 0, count:int = -1, by:IndexBuffer3D = null):void
		{
			test((c.enableErrorChecking ? "checked " : "unchecked ") + label, function():String
				{
					c.clear(0, 0, 0, 1);
					var said:String = "";
					try
					{
						c.drawTriangles(by || indices, first, count);
					}
					catch (error:Error)
					{
						said = error + " ";
					}
					c.drawToBitmapData(shot);
					return said + shot.getPixel(32, 32).toString(16);
				});
		}

		private function draws():void
		{
			c.setVertexBufferAt(0, null);
			c.setProgram(null);
			draw("no program");
			c.setVertexBufferAt(0, vertices, 0, "float2");
			c.setProgram(red);
			draw("red");
			var late:Program3D = c.createProgram();
			c.setProgram(late);
			draw("program not uploaded");
			late.upload(agal(0, [position()]), agal(1, [solid()]));
			draw("program uploaded since");
			var foreign:Program3D = other.createProgram();
			foreign.upload(agal(0, [position()]), agal(1, [solid()]));
			c.setProgram(foreign);
			draw("another context's program");
			late.dispose();
			c.setProgram(late);
			draw("program disposed");
			c.setProgram(red);
			var past:IndexBuffer3D = c.createIndexBuffer(3);
			past.uploadFromVector(Vector.<uint>([0, 1, 9]), 0, 3);
			draw("range past", 3, 2);
			draw("second triangle", 3, 1);
			draw("all from the second", 3);
			draw("count -2", 0, -2);
			draw("start -1", -1, 1);
			draw("indices not uploaded", 0, -1, c.createIndexBuffer(3));
			test("null indices", function():void
				{
					c.drawTriangles(null);
				});
			draw("index past", 0, -1, past);
			c.setProgram(program([position(), instruction(0, target(4), source(0, 1))], [instruction(0, target(3), source(4))]));
			draw("stream missing");
			c.setProgram(red);
			c.setVertexBufferAt(1, vertices, 0, "float2");
			draw("stream unused");
			c.setVertexBufferAt(1, null);
			c.setVertexBufferAt(0, vertices, 1, "float2");
			draw("stream past");
			c.setVertexBufferAt(0, c.createVertexBuffer(3, 2), 0, "float2");
			draw("stream not uploaded");
			c.setVertexBufferAt(0, vertices, 0, "float2");
			c.setScissorRectangle(new Rectangle(99, 99, 9, 9));
			draw("scissor outside");
			c.setScissorRectangle(null);
			c.setTextureAt(3, texture);
			draw("texture unused");
			c.setTextureAt(3, null);
			c.setProgram(program([position(), instruction(0, target(4), source(0))], [sampled(0, 2)]));
			draw("texture missing");
			c.setTextureAt(2, c.createTexture(16, 16, "bgra", false));
			draw("texture not uploaded");
			c.setTextureAt(2, texture);
			draw("textured");
			c.setProgram(program([position(), instruction(0, target(4), source(0))], [sampled(0x2000000, 2)]));
			draw("texture without mips");
			c.setTextureAt(2, null);
			c.setProgram(red);
			c.clear();
			c.present();
			test("present again", function():void
				{
					c.present();
				});
			test("draw uncleared", function():void
				{
					c.drawTriangles(indices);
				});
		}

		// The calls that say nothing of a disposed context, and those that do.
		private function nothing():void
		{
			const label:String = c.enableErrorChecking ? "checked " : "unchecked ";
			test(label + "draw", function():void
				{
					c.drawTriangles(null);
				});
			test(label + "clear", function():void
				{
					c.clear();
				});
			test(label + "present", function():void
				{
					c.present();
				});
			test(label + "read", function():void
				{
					c.drawToBitmapData(null);
				});
			test(label + "configure", function():void
				{
					c.configureBackBuffer(1, 1, 0);
				});
			test(label + "target", function():void
				{
					c.setRenderToTexture(texture);
				});
			test(label + "back buffer", function():void
				{
					c.setRenderToBackBuffer();
				});
			test(label + "set program", function():void
				{
					c.setProgram(red);
				});
			test(label + "upload", function():void
				{
					red.upload(null, null);
				});
		}
	}
}
