// Stage3D's frames, uncapped: whole frames of each scene drawn one after
// another in one script, from clear to present, and timed by the Date. A
// small part of the last one is read back before the clock stops, which
// waits for the GPU, so that the script, the driver and the GPU all count.
// A present that waits for the display would time the display: empty frames
// tell first, and where they wait present is left out, as a line then says.
//
// The scenes: "draws" has 4,000 small meshes, each drawn by a drawTriangles of
// its own with its matrices and its colour, sorted by program, texture and
// mesh as an engine sorts them. "sprites" has 20,000 textured quads moved,
// turned and coloured by the script, written to a ByteArray, uploaded and
// drawn in four batches, and "sprites-vector" the same quads through a Vector
// of Numbers, as older frameworks wrote them. "shader" is a surface lit by
// 256 lights, eight a pass, into a texture, its glow blurred in two more
// passes, and both put together on the back buffer.
//
// Each traces its milliseconds a frame ("time: draws 4.21"), and what a frame
// drawn after them looks like: the mean red, green and blue of twelve parts of
// it, in thousandths, which another GPU's rounding moves by a few ("picture:
// draws 214 187 ..."). "driver:" says what drew.
//
// In AIR it runs as the application's content; started with the argument
// "exit" it quits when it is done, else its times stay on the screen.
package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.display.Stage3D;
	import flash.display.StageAlign;
	import flash.display.StageScaleMode;
	import flash.display3D.Context3D;
	import flash.events.ErrorEvent;
	import flash.events.Event;
	import flash.system.ApplicationDomain;
	import flash.text.TextField;
	import flash.text.TextFormat;

	public class Main extends Sprite
	{
		// players.ts sets it for stage3d-read, which reads each frame back rather than the last.
		private static const READ_EACH:Boolean = false;
		// Empty frames to time present by, the fastest of a few batches, as a display holds each
		// batch back and a busy machine only some; and what a frame takes at most, in ms, where
		// present does not wait: a display of 360 frames a second gives it 2.8.
		private static const EMPTY_BATCHES:int = 3;
		private static const EMPTY_FRAMES:int = 20;
		private static const EMPTY_MOST:Number = 2.5;

		private var _context:Context3D;
		private var _scenes:Vector.<Scene>;
		private var _step:int;
		private var _presents:Boolean;
		private var _corner:BitmapData = new BitmapData(16, 16, false, 0);
		private var _text:TextField = new TextField();
		private var _exits:Boolean = false;

		public function Main()
		{
			stage.scaleMode = StageScaleMode.NO_SCALE;
			stage.align = StageAlign.TOP_LEFT;
			_text.defaultTextFormat = new TextFormat("_sans", 18, 0xffffff);
			_text.x = 20;
			_text.y = 20;
			_text.width = Scene.WIDTH - 40;
			_text.height = Scene.HEIGHT - 40;
			_text.multiline = true;
			addChild(_text);
			startInAir();

			var layer:Stage3D = stage.stage3Ds[0];
			layer.addEventListener(Event.CONTEXT3D_CREATE, created);
			layer.addEventListener(ErrorEvent.ERROR, function(event:ErrorEvent):void
				{
					say("error: " + event.text);
					finish();
				});
			layer.requestContext3D();
		}

		// By name, as only AIR has them: the window's inside made the stage's size, present not held
		// to the display's rate where the driver leaves that to the application, and the arguments.
		private function startInAir():void
		{
			const NATIVE:String = "flash.desktop.NativeApplication";
			if (!ApplicationDomain.currentDomain.hasDefinition(NATIVE))
			{
				return;
			}

			var window:Object = Object(stage).nativeWindow;
			window.width += Scene.WIDTH - stage.stageWidth;
			window.height += Scene.HEIGHT - stage.stageHeight;
			window.activate();
			if ("vsyncEnabled" in stage)
			{
				Object(stage).vsyncEnabled = false;
			}

			Object(ApplicationDomain.currentDomain.getDefinition(NATIVE)).nativeApplication.addEventListener("invoke", function(event:Object):void
				{
					_exits = event.arguments.indexOf("exit") >= 0;
				});
		}

		// Again if the context is lost, as AIR loses its first when it turns vsync off.
		private function created(event:Event):void
		{
			_context = Stage3D(event.target).context3D;
			_context.configureBackBuffer(Scene.WIDTH, Scene.HEIGHT, 0, true);
			_step = -1;
			_text.text = "";
			say("driver: " + _context.driverInfo + ", " + _context.profile);
			_scenes = new <Scene>[new Draws(_context), new Sprites(_context, false), new Sprites(_context, true), new Lights(_context)];
			addEventListener(Event.ENTER_FRAME, step);
		}

		// A step each frame, so that the player's window answers between them: a scene is warmed up,
		// then timed, then its picture is traced.
		private function step(event:Event):void
		{
			if (_step < 0)
			{
				tryPresent();
				_step++;
				return;
			}

			var scene:Scene = _scenes[int(_step / 3)];
			switch (_step % 3)
			{
				case 0:
					scene.enter();
					run(scene, 0, scene.frames / 4);
					break;
				case 1:
					var started:Number = new Date().time;
					run(scene, scene.frames / 4, scene.frames);
					var ms:Number = new Date().time - started;
					say("time: " + scene.name + " " + (ms / scene.frames).toFixed(3));
					break;
				case 2:
					trace("picture: " + scene.name + " " + picture(scene));
					scene.leave();
					break;
			}

			_step++;
			if (_step === _scenes.length * 3)
			{
				removeEventListener(Event.ENTER_FRAME, step);
				_context.clear(0.1, 0.1, 0.1);
				_context.present();
				finish();
			}
		}

		private function tryPresent():void
		{
			var ms:Number = Infinity;
			for (var batch:int = 0; batch < EMPTY_BATCHES; batch++)
			{
				var started:Number = new Date().time;
				for (var i:int = 0; i < EMPTY_FRAMES; i++)
				{
					_context.clear();
					if (i === EMPTY_FRAMES - 1)
					{
						readBack();
					}
					_context.present();
				}
				ms = Math.min(ms, (new Date().time - started) / EMPTY_FRAMES);
			}

			_presents = ms <= EMPTY_MOST;
			say("present: " + ms.toFixed(2) + " ms an empty frame" + (_presents ? "" : ", held to the display, so left out"));
		}

		// Waits for the GPU. The pixel is read too, as a player may keep a bitmap drawn on the GPU
		// there until then.
		private function readBack():void
		{
			_context.drawToBitmapData(_corner);
			_corner.getPixel(0, 0);
		}

		private function run(scene:Scene, first:int, count:int):void
		{
			for (var i:int = 0; i < count; i++)
			{
				scene.draw(first + i);
				if (READ_EACH || i === count - 1)
				{
					readBack();
				}
				if (_presents)
				{
					_context.present();
				}
			}
		}

		// A frame's means by parts, three rows of four, each red, green and blue in thousandths.
		private function picture(scene:Scene):String
		{
			const ACROSS:int = 4;
			const DOWN:int = 3;
			var bitmap:BitmapData = new BitmapData(Scene.WIDTH, Scene.HEIGHT, false, 0);
			scene.draw(scene.frames);
			_context.drawToBitmapData(bitmap);
			_context.present();

			var pixels:Vector.<uint> = bitmap.getVector(bitmap.rect);
			var sums:Vector.<Number> = new Vector.<Number>(ACROSS * DOWN * 3);
			for (var i:int = 0; i < pixels.length; i++)
			{
				var x:int = i % Scene.WIDTH;
				var y:int = i / Scene.WIDTH;
				var at:int = (int(y * DOWN / Scene.HEIGHT) * ACROSS + int(x * ACROSS / Scene.WIDTH)) * 3;
				var colour:uint = pixels[i];
				sums[at] += colour >> 16 & 0xff;
				sums[at + 1] += colour >> 8 & 0xff;
				sums[at + 2] += colour & 0xff;
			}

			bitmap.dispose();
			var most:Number = 255 * pixels.length / (ACROSS * DOWN);
			var means:Array = [];
			for (var j:int = 0; j < sums.length; j++)
			{
				means.push(Math.round(1000 * sums[j] / most));
			}

			return means.join(" ");
		}

		private function say(line:String):void
		{
			trace(line);
			_text.appendText(line + "\n");
		}

		private function finish():void
		{
			trace("players: done");
			if (_exits)
			{
				Object(ApplicationDomain.currentDomain.getDefinition("flash.desktop.NativeApplication")).nativeApplication.exit();
			}
		}
	}
}

import flash.display.BitmapData;
import flash.display3D.Context3D;
import flash.display3D.Context3DBlendFactor;
import flash.display3D.Context3DBufferUsage;
import flash.display3D.Context3DCompareMode;
import flash.display3D.Context3DProgramType;
import flash.display3D.Context3DTextureFormat;
import flash.display3D.Context3DTriangleFace;
import flash.display3D.Context3DVertexBufferFormat;
import flash.display3D.IndexBuffer3D;
import flash.display3D.Program3D;
import flash.display3D.VertexBuffer3D;
import flash.display3D.textures.Texture;
import flash.geom.Matrix3D;
import flash.geom.Vector3D;
import flash.utils.ByteArray;
import flash.utils.Endian;

// AGAL written as text, one instruction a line, to the bytecode a Program3D takes.
class Agal
{
	private static const OPCODES:Object = {mov: 0, add: 1, sub: 2, mul: 3, rcp: 5, min: 6, max: 7, frc: 8, sqt: 9, rsq: 10, pow: 11, nrm: 14, dp3: 18, dp4: 19, sat: 22, m33: 23, m44: 24, tex: 40};
	private static const REGISTERS:Object = {va: 0, vc: 1, fc: 1, vt: 2, ft: 2, op: 3, oc: 3, v: 4, fs: 5};
	private static const SAMPLING:Object = {clamp: 0, repeat: 1 << 20, mip: 2 << 24, nearest: 0, linear: 1 << 28};
	private static const NONE:String = "none";

	public static function program(context:Context3D, vertex:String, fragment:String):Program3D
	{
		var result:Program3D = context.createProgram();
		result.upload(assemble(0, vertex), assemble(1, fragment));
		return result;
	}

	private static function assemble(stage:int, text:String):ByteArray
	{
		var code:ByteArray = new ByteArray();
		code.endian = Endian.LITTLE_ENDIAN;
		code.writeByte(0xa0);
		code.writeUnsignedInt(1);
		code.writeByte(0xa1);
		code.writeByte(stage);
		var lines:Array = text.split("\n");
		for (var i:int = 0; i < lines.length; i++)
		{
			var words:Array = lines[i].split(/[\s,]+/);
			if (words.length < 3)
			{
				continue;
			}

			code.writeUnsignedInt(OPCODES[words[0]]);
			destination(code, words[1]);
			source(code, words[2]);
			if (words[0] === "tex")
			{
				sampler(code, words);
			}
			else
			{
				source(code, words.length > 3 ? words[3] : NONE);
			}
		}

		return code;
	}

	private static function destination(code:ByteArray, operand:String):void
	{
		var parts:Array = /^([a-z]+)(\d*)\.?(\w*)$/.exec(operand);
		var mask:int = parts[3] === "" ? 15 : 0;
		for (var i:int = 0; i < parts[3].length; i++)
		{
			mask |= 1 << "xyzw".indexOf(parts[3].charAt(i));
		}

		code.writeShort(int(parts[2]));
		code.writeByte(mask);
		code.writeByte(REGISTERS[parts[1]]);
	}

	// A swizzle shorter than four repeats its last component.
	private static function source(code:ByteArray, operand:String):void
	{
		if (operand === NONE)
		{
			code.writeUnsignedInt(0);
			code.writeUnsignedInt(0);
			return;
		}

		var parts:Array = /^([a-z]+)(\d*)\.?(\w*)$/.exec(operand);
		var names:String = parts[3] === "" ? "xyzw" : parts[3];
		var swizzle:int = 0;
		for (var i:int = 0; i < 4; i++)
		{
			swizzle |= "xyzw".indexOf(names.charAt(Math.min(i, names.length - 1))) << (i * 2);
		}

		code.writeShort(int(parts[2]));
		code.writeByte(0);
		code.writeByte(swizzle);
		code.writeUnsignedInt(REGISTERS[parts[1]]);
	}

	private static function sampler(code:ByteArray, words:Array):void
	{
		var bits:uint = REGISTERS.fs;
		for (var i:int = 4; i < words.length; i++)
		{
			bits |= SAMPLING[words[i]];
		}

		code.writeUnsignedInt(int(words[3].substr(2)));
		code.writeUnsignedInt(bits);
	}
}

// The same numbers in every player, from 0 up to 1.
class Dice
{
	private var _seed:Number;

	public function Dice(seed:int)
	{
		_seed = seed;
	}

	public function next():Number
	{
		_seed = _seed * 16807 % 2147483647;
		return _seed / 2147483647;
	}
}

class Scene
{
	public static const WIDTH:int = 1024;
	public static const HEIGHT:int = 768;

	public var name:String;
	public var frames:int;

	protected var _context:Context3D;

	public function Scene(context:Context3D, name:String, frames:int)
	{
		_context = context;
		this.name = name;
		this.frames = frames;
	}

	// The state the scene keeps through its frames, set once.
	public function enter():void
	{
	}

	// A whole frame, from clear up to present.
	public function draw(frame:int):void
	{
	}

	public function leave():void
	{
		for (var i:int = 0; i < 8; i++)
		{
			_context.setTextureAt(i, null);
			_context.setVertexBufferAt(i, null);
		}
	}

	// A square texture, its smaller sizes each the one before averaged.
	protected function texture(size:int, pixels:Vector.<uint>, transparent:Boolean = false):Texture
	{
		var result:Texture = _context.createTexture(size, size, Context3DTextureFormat.BGRA, false);
		for (var level:int = 0; size > 0; level++)
		{
			var bitmap:BitmapData = new BitmapData(size, size, transparent, 0);
			bitmap.setVector(bitmap.rect, pixels);
			result.uploadFromBitmapData(bitmap, level);
			bitmap.dispose();
			size >>= 1;
			if (size > 0)
			{
				pixels = halved(pixels, size);
			}
		}

		return result;
	}

	private static function halved(pixels:Vector.<uint>, size:int):Vector.<uint>
	{
		var result:Vector.<uint> = new Vector.<uint>(size * size);
		for (var y:int = 0; y < size; y++)
		{
			for (var x:int = 0; x < size; x++)
			{
				var at:int = y * size * 4 + x * 2;
				var a:uint = pixels[at];
				var b:uint = pixels[at + 1];
				var c:uint = pixels[at + size * 2];
				var d:uint = pixels[at + size * 2 + 1];
				var pixel:uint = 0;
				for (var shift:int = 0; shift < 32; shift += 8)
				{
					pixel |= (a >> shift & 0xff) + (b >> shift & 0xff) + (c >> shift & 0xff) + (d >> shift & 0xff) >> 2 << shift;
				}
				result[y * size + x] = pixel;
			}
		}

		return result;
	}
}

// ---- draws

class Mesh
{
	public var vertices:VertexBuffer3D;
	public var indices:IndexBuffer3D;

	// A surface of positions, normals and texture coordinates, by columns and rows.
	public function Mesh(context:Context3D, columns:int, rows:int, shape:Function)
	{
		var data:Vector.<Number> = new Vector.<Number>();
		var order:Vector.<uint> = new Vector.<uint>();
		for (var row:int = 0; row <= rows; row++)
		{
			for (var column:int = 0; column <= columns; column++)
			{
				shape(data, column / columns, row / rows);
				data.push(2 * column / columns, row / rows);
				if (row < rows && column < columns)
				{
					var at:int = row * (columns + 1) + column;
					var below:int = at + columns + 1;
					order.push(at, at + 1, below, below, at + 1, below + 1);
				}
			}
		}

		vertices = context.createVertexBuffer(data.length / 8, 8);
		vertices.uploadFromVector(data, 0, data.length / 8);
		indices = context.createIndexBuffer(order.length);
		indices.uploadFromVector(order, 0, order.length);
	}

	public static function ball(data:Vector.<Number>, u:Number, v:Number):void
	{
		var x:Number = Math.sin(v * Math.PI) * Math.cos(u * 2 * Math.PI);
		var y:Number = Math.cos(v * Math.PI);
		var z:Number = Math.sin(v * Math.PI) * Math.sin(u * 2 * Math.PI);
		data.push(x, y, z, x, y, z);
	}

	public static function ring(data:Vector.<Number>, u:Number, v:Number):void
	{
		var around:Number = u * 2 * Math.PI;
		var across:Number = -v * 2 * Math.PI;
		var x:Number = Math.cos(across) * Math.cos(around);
		var y:Number = Math.sin(across);
		var z:Number = Math.cos(across) * Math.sin(around);
		data.push(0.7 * Math.cos(around) + 0.3 * x, 0.3 * y, 0.7 * Math.sin(around) + 0.3 * z, x, y, z);
	}

	// Two rows: from the tip down to the rim, and in under it.
	public static function cone(data:Vector.<Number>, u:Number, v:Number):void
	{
		var x:Number = Math.cos(u * 2 * Math.PI);
		var z:Number = Math.sin(u * 2 * Math.PI);
		var out:Number = v === 0.5 ? 0.9 : 0;
		data.push(out * x, v === 0 ? 1 : -1, out * z, out * x, 0.7 - 1.4 * v, out * z);
	}

	// Three rows: out to the rim, down, and in again.
	public static function column(data:Vector.<Number>, u:Number, v:Number):void
	{
		var x:Number = Math.cos(u * 2 * Math.PI);
		var z:Number = Math.sin(u * 2 * Math.PI);
		var out:Number = v === 0 || v === 1 ? 0 : 0.65;
		var up:Number = v < 0.5 ? 1 : -1;
		data.push(out * x, up, out * z, out * x, 0.5 * up, out * z);
	}
}

class Prop
{
	public var mesh:Mesh;
	public var texture:Texture;
	public var program:Program3D;
	public var detail:Texture;
	public var x:Number;
	public var y:Number;
	public var z:Number;
	public var size:Number;
	public var turn:Number;
	public var speed:Number;
	public var tilt:Number;
	public var tint:Vector.<Number>;
}

class Draws extends Scene
{
	private static const COUNT:int = 4000;
	private static const VERTEX:String =
		"m44 op, va0, vc0\n" +
		// The normal and the depth into the scene, and the texture's coordinates.
		"m33 vt0.xyz, va1, vc4\n" +
		"dp4 vt0.w, va0, vc3\n" +
		"mov v0, vt0\n" +
		"mov v1, va2";
	// fc0 the prop's colour, fc1 the light and what is left without it, fc2 half way from the
	// light to the eye and the shine, fc3 the fog's colour and its thickness, fc4 constants.
	private static const LIT:String =
		"tex ft0, v1, fs0, linear, repeat, mip\n" +
		"nrm ft1.xyz, v0.xyz\n" +
		"dp3 ft2.x, ft1.xyz, fc1.xyz\n" +
		"sat ft2.x, ft2.x\n" +
		"add ft2.x, ft2.x, fc1.w\n" +
		"mul ft0.xyz, ft0.xyz, ft2.xxx\n" +
		"mul ft0, ft0, fc0\n";
	private static const SHINE:String =
		"dp3 ft2.y, ft1.xyz, fc2.xyz\n" +
		"sat ft2.y, ft2.y\n" +
		"pow ft2.y, ft2.y, fc2.w\n" +
		"add ft0.xyz, ft0.xyz, ft2.yyy\n";
	private static const DETAIL:String =
		"mul ft3, v1, fc4.xxyy\n" +
		"tex ft3, ft3, fs1, linear, repeat, mip\n" +
		"add ft3.xyz, ft3.xyz, fc4.zzz\n" +
		"mul ft0.xyz, ft0.xyz, ft3.xyz\n";
	private static const FOG:String =
		"mul ft2.z, v0.w, fc3.w\n" +
		"sat ft2.z, ft2.z\n" +
		"sub ft4.xyz, fc3.xyz, ft0.xyz\n" +
		"mul ft4.xyz, ft4.xyz, ft2.zzz\n" +
		"add ft0.xyz, ft0.xyz, ft4.xyz\n";
	private static const OUT:String = "mov oc, ft0";

	private var _props:Vector.<Prop> = new Vector.<Prop>();
	private var _camera:Matrix3D = new Matrix3D();
	private var _world:Matrix3D = new Matrix3D();
	private var _placed:Matrix3D = new Matrix3D();
	private var _raw:Vector.<Number> = new <Number>[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
	private var _lights:Vector.<Number> = new Vector.<Number>();

	public function Draws(context:Context3D)
	{
		super(context, "draws", 200);
		var meshes:Array = [
				new Mesh(context, 12, 8, Mesh.ball),
				new Mesh(context, 14, 8, Mesh.ring),
				new Mesh(context, 12, 2, Mesh.cone),
				new Mesh(context, 12, 3, Mesh.column)];
		var programs:Array = [
				Agal.program(context, VERTEX, LIT + FOG + OUT),
				Agal.program(context, VERTEX, LIT + SHINE + FOG + OUT),
				Agal.program(context, VERTEX, LIT + DETAIL + FOG + OUT),
				Agal.program(context, VERTEX, LIT + DETAIL + SHINE + FOG + OUT)];
		var dice:Dice = new Dice(2011);
		var textures:Array = [];
		for (var i:int = 0; i < 8; i++)
		{
			textures.push(texture(128, tiles(i, dice)));
		}

		var detail:Texture = texture(128, grain(dice));

		// Sorted by program, texture and mesh, in 128 groups; where a prop stands follows no order.
		var places:Vector.<int> = new Vector.<int>();
		for (var j:int = 0; j < COUNT; j++)
		{
			places.push(j);
		}

		for (var k:int = 0; k < COUNT; k++)
		{
			var swapped:int = k + dice.next() * (COUNT - k);
			var place:int = places[swapped];
			places[swapped] = places[k];
			var group:int = k * 128 / COUNT;
			var prop:Prop = new Prop();
			prop.program = programs[group >> 5];
			// Null for the two programs that do not read it, as none may stay bound that is not read.
			prop.detail = group >> 6 ? detail : null;
			prop.texture = textures[group >> 2 & 7];
			prop.mesh = meshes[group & 3];
			prop.x = (place % 80 - 39.5) * 1.5;
			prop.z = (int(place / 80) - 24.5) * 1.9;
			prop.y = dice.next();
			prop.size = 0.6 + 0.5 * dice.next();
			prop.turn = dice.next() * 2 * Math.PI;
			prop.speed = 0.01 + 0.04 * dice.next();
			prop.tilt = dice.next() - 0.5;
			prop.tint = new <Number>[0.6 + 0.4 * dice.next(), 0.6 + 0.4 * dice.next(), 0.6 + 0.4 * dice.next(), 1];
			_props.push(prop);
		}
	}

	private static function tiles(kind:int, dice:Dice):Vector.<uint>
	{
		var pixels:Vector.<uint> = new Vector.<uint>(128 * 128);
		var light:int = 120 + 16 * kind;
		var side:int = 8 << (kind & 1);
		for (var i:int = 0; i < pixels.length; i++)
		{
			var even:Boolean = ((i & 127) / side + int((i >> 7) / side) & 1) === 0;
			var level:int = (even ? light : light >> 1) + 15 * dice.next();
			pixels[i] = 0xff000000 | level << 16 | (kind & 2 ? level : level * 3 >> 2) << 8 | (kind & 4 ? level : level >> 1);
		}

		return pixels;
	}

	private static function grain(dice:Dice):Vector.<uint>
	{
		var pixels:Vector.<uint> = new Vector.<uint>(128 * 128);
		for (var i:int = 0; i < pixels.length; i++)
		{
			pixels[i] = 0xff000000 | int(256 * dice.next()) * 0x10101;
		}

		return pixels;
	}

	override public function enter():void
	{
		_context.setBlendFactors(Context3DBlendFactor.ONE, Context3DBlendFactor.ZERO);
		_context.setDepthTest(true, Context3DCompareMode.LESS);
		_context.setCulling(Context3DTriangleFace.BACK);
	}

	// Through a lens 50 degrees high, from the camera's place, turned about the field's middle.
	private function look(frame:int):void
	{
		const NEAR:Number = 1;
		const FAR:Number = 200;
		var lens:Number = 1 / Math.tan(25 * Math.PI / 180);
		_camera.identity();
		_camera.appendRotation(frame * 0.2, Vector3D.Y_AXIS);
		_camera.appendRotation(-52, Vector3D.X_AXIS);
		_camera.appendTranslation(0, 4, 76);
		_camera.append(new Matrix3D(new <Number>[lens * HEIGHT / WIDTH, 0, 0, 0, 0, lens, 0, 0, 0, 0, FAR / (FAR - NEAR), 1, 0, 0, -NEAR * FAR / (FAR - NEAR), 0]));
	}

	override public function draw(frame:int):void
	{
		_context.clear(0.45, 0.55, 0.7);
		look(frame);

		_lights.length = 0;
		_lights.push(0.48, 0.77, -0.42, 0.25, 0.27, 0.84, -0.47, 24, 0.45, 0.55, 0.7, 0.007, 4, 0, 0.5, 1);
		_context.setProgramConstantsFromVector(Context3DProgramType.FRAGMENT, 1, _lights, 4);

		var program:Program3D = null;
		var image:Texture = null;
		var mesh:Mesh = null;
		for (var i:int = 0; i < COUNT; i++)
		{
			var prop:Prop = _props[i];
			if (prop.program !== program)
			{
				program = prop.program;
				_context.setProgram(program);
				_context.setTextureAt(1, prop.detail);
			}
			if (prop.texture !== image)
			{
				image = prop.texture;
				_context.setTextureAt(0, image);
			}
			if (prop.mesh !== mesh)
			{
				mesh = prop.mesh;
				_context.setVertexBufferAt(0, mesh.vertices, 0, Context3DVertexBufferFormat.FLOAT_3);
				_context.setVertexBufferAt(1, mesh.vertices, 3, Context3DVertexBufferFormat.FLOAT_3);
				_context.setVertexBufferAt(2, mesh.vertices, 6, Context3DVertexBufferFormat.FLOAT_2);
			}

			place(prop, frame);
			_placed.copyFrom(_world);
			_placed.append(_camera);
			_context.setProgramConstantsFromMatrix(Context3DProgramType.VERTEX, 0, _placed, true);
			_context.setProgramConstantsFromMatrix(Context3DProgramType.VERTEX, 4, _world, true);
			_context.setProgramConstantsFromVector(Context3DProgramType.FRAGMENT, 0, prop.tint, 1);
			_context.drawTriangles(mesh.indices);
		}
	}

	// Tilted, then turned about the upright axis, and put where it stands.
	private function place(prop:Prop, frame:int):void
	{
		var angle:Number = prop.turn + frame * prop.speed;
		var cos:Number = Math.cos(angle) * prop.size;
		var sin:Number = Math.sin(angle) * prop.size;
		var up:Number = Math.cos(prop.tilt);
		var over:Number = Math.sin(prop.tilt);
		_raw[0] = cos * up;
		_raw[1] = over * prop.size;
		_raw[2] = -sin * up;
		_raw[4] = -cos * over;
		_raw[5] = up * prop.size;
		_raw[6] = sin * over;
		_raw[8] = sin;
		_raw[10] = cos;
		_raw[12] = prop.x;
		_raw[13] = prop.y + 0.3 * Math.sin(angle * 2);
		_raw[14] = prop.z;
		_world.copyRawDataFrom(_raw);
	}
}

// ---- sprites

class Flake
{
	public var x:Number;
	public var y:Number;
	public var vx:Number;
	public var vy:Number;
	public var angle:Number;
	public var spin:Number;
	public var size:Number;
	public var red:Number;
	public var green:Number;
	public var blue:Number;
	public var phase:Number;
}

class Sprites extends Scene
{
	private static const COUNT:int = 20000;
	private static const BATCHES:int = 4;
	private static const BATCH:int = COUNT / BATCHES;
	private static const VERTEX:String =
		"m44 op, va0, vc0\n" +
		"mov v0, va1\n" +
		"mov v1, va2";
	private static const FRAGMENT:String =
		"tex ft0, v1, fs0, linear, clamp, mip\n" +
		"mul oc, ft0, v0";

	private var _numbers:Boolean;
	private var _program:Program3D;
	private var _textures:Array = [];
	private var _flakes:Vector.<Flake>;
	private var _bytes:ByteArray = new ByteArray();
	private var _data:Vector.<Number>;
	private var _vertices:Array = [];
	private var _indices:IndexBuffer3D;
	private var _screen:Matrix3D;

	public function Sprites(context:Context3D, numbers:Boolean)
	{
		super(context, numbers ? "sprites-vector" : "sprites", 500);
		_numbers = numbers;
		_program = Agal.program(context, VERTEX, FRAGMENT);
		_screen = new Matrix3D(new <Number>[2 / WIDTH, 0, 0, 0, 0, -2 / HEIGHT, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1]);
		_bytes.endian = Endian.LITTLE_ENDIAN;

		var order:Vector.<uint> = new Vector.<uint>();
		for (var i:int = 0; i < BATCH; i++)
		{
			order.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2);
		}

		_indices = context.createIndexBuffer(order.length);
		_indices.uploadFromVector(order, 0, order.length);
		for (var j:int = 0; j < BATCHES; j++)
		{
			_textures.push(texture(64, disc(j), true));
			// Place, colour and texture coordinates: the colour is one number in bytes, else four.
			_vertices.push(context.createVertexBuffer(BATCH * 4, numbers ? 8 : 5, Context3DBufferUsage.DYNAMIC_DRAW));
		}
	}

	// A soft-edged disc or ring, its colours not yet multiplied by alpha.
	private static function disc(kind:int):Vector.<uint>
	{
		var pixels:Vector.<uint> = new Vector.<uint>(64 * 64);
		for (var i:int = 0; i < pixels.length; i++)
		{
			var x:Number = (i & 63) - 31.5;
			var y:Number = (i >> 6) - 31.5;
			var far:Number = Math.sqrt(x * x + y * y);
			var alpha:Number = Math.min(1, Math.max(0, (30 - far) / 6));
			if (kind & 1)
			{
				alpha *= Math.min(1, Math.max(0.2, (far - 12) / 6));
			}
			var light:int = 255 - far * (kind & 2 ? 5 : 2);
			pixels[i] = uint(alpha * 255) << 24 | light * 0x10101;
		}

		return pixels;
	}

	override public function enter():void
	{
		var dice:Dice = new Dice(1977);
		_flakes = new Vector.<Flake>();
		for (var i:int = 0; i < COUNT; i++)
		{
			var flake:Flake = new Flake();
			flake.x = dice.next() * WIDTH;
			flake.y = dice.next() * HEIGHT;
			flake.vx = 6 * dice.next() - 3;
			flake.vy = 6 * dice.next() - 3;
			flake.angle = dice.next() * 2 * Math.PI;
			flake.spin = 0.2 * dice.next() - 0.1;
			flake.size = 6 + 8 * dice.next();
			flake.red = 0.3 + 0.7 * dice.next();
			flake.green = 0.3 + 0.7 * dice.next();
			flake.blue = 0.3 + 0.7 * dice.next();
			flake.phase = dice.next() * 2 * Math.PI;
			_flakes.push(flake);
		}

		_data = _numbers ? new Vector.<Number>(BATCH * 32, true) : null;
		_context.setDepthTest(false, Context3DCompareMode.ALWAYS);
		_context.setCulling(Context3DTriangleFace.NONE);
		_context.setBlendFactors(Context3DBlendFactor.ONE, Context3DBlendFactor.ONE_MINUS_SOURCE_ALPHA);
	}

	override public function draw(frame:int):void
	{
		_context.clear(0.05, 0.05, 0.1);
		_context.setProgram(_program);
		_context.setProgramConstantsFromMatrix(Context3DProgramType.VERTEX, 0, _screen, true);
		for (var i:int = 0; i < BATCHES; i++)
		{
			var vertices:VertexBuffer3D = _vertices[i];
			if (_numbers)
			{
				writeNumbers(i * BATCH, frame);
				vertices.uploadFromVector(_data, 0, BATCH * 4);
			}
			else
			{
				writeBytes(i * BATCH, frame);
				vertices.uploadFromByteArray(_bytes, 0, 0, BATCH * 4);
			}

			_context.setTextureAt(0, _textures[i]);
			_context.setVertexBufferAt(0, vertices, 0, Context3DVertexBufferFormat.FLOAT_2);
			_context.setVertexBufferAt(1, vertices, 2, _numbers ? Context3DVertexBufferFormat.FLOAT_4 : Context3DVertexBufferFormat.BYTES_4);
			_context.setVertexBufferAt(2, vertices, _numbers ? 6 : 3, Context3DVertexBufferFormat.FLOAT_2);
			_context.drawTriangles(_indices);
		}
	}

	private static function move(flake:Flake):void
	{
		flake.x += flake.vx;
		flake.y += flake.vy;
		flake.angle += flake.spin;
		if (flake.x < 0 || flake.x > WIDTH)
		{
			flake.vx = -flake.vx;
		}
		if (flake.y < 0 || flake.y > HEIGHT)
		{
			flake.vy = -flake.vy;
		}
	}

	private function writeBytes(first:int, frame:int):void
	{
		var bytes:ByteArray = _bytes;
		bytes.position = 0;
		for (var i:int = first; i < first + BATCH; i++)
		{
			var flake:Flake = _flakes[i];
			move(flake);
			var cos:Number = Math.cos(flake.angle) * flake.size;
			var sin:Number = Math.sin(flake.angle) * flake.size;
			// Colours multiplied by the alpha, which comes and goes.
			var alpha:Number = 0.6 + 0.4 * Math.sin(flake.phase + frame * 0.05);
			var light:Number = 255 * alpha;
			var colour:uint = uint(light) << 24 | uint(flake.blue * light) << 16 | uint(flake.green * light) << 8 | uint(flake.red * light);
			bytes.writeFloat(flake.x - cos + sin);
			bytes.writeFloat(flake.y - sin - cos);
			bytes.writeUnsignedInt(colour);
			bytes.writeFloat(0);
			bytes.writeFloat(0);
			bytes.writeFloat(flake.x + cos + sin);
			bytes.writeFloat(flake.y + sin - cos);
			bytes.writeUnsignedInt(colour);
			bytes.writeFloat(1);
			bytes.writeFloat(0);
			bytes.writeFloat(flake.x - cos - sin);
			bytes.writeFloat(flake.y - sin + cos);
			bytes.writeUnsignedInt(colour);
			bytes.writeFloat(0);
			bytes.writeFloat(1);
			bytes.writeFloat(flake.x + cos - sin);
			bytes.writeFloat(flake.y + sin + cos);
			bytes.writeUnsignedInt(colour);
			bytes.writeFloat(1);
			bytes.writeFloat(1);
		}
	}

	private function writeNumbers(first:int, frame:int):void
	{
		var data:Vector.<Number> = _data;
		var at:int = 0;
		for (var i:int = first; i < first + BATCH; i++)
		{
			var flake:Flake = _flakes[i];
			move(flake);
			var cos:Number = Math.cos(flake.angle) * flake.size;
			var sin:Number = Math.sin(flake.angle) * flake.size;
			var alpha:Number = 0.6 + 0.4 * Math.sin(flake.phase + frame * 0.05);
			var red:Number = flake.red * alpha;
			var green:Number = flake.green * alpha;
			var blue:Number = flake.blue * alpha;
			data[at++] = flake.x - cos + sin;
			data[at++] = flake.y - sin - cos;
			data[at++] = red;
			data[at++] = green;
			data[at++] = blue;
			data[at++] = alpha;
			data[at++] = 0;
			data[at++] = 0;
			data[at++] = flake.x + cos + sin;
			data[at++] = flake.y + sin - cos;
			data[at++] = red;
			data[at++] = green;
			data[at++] = blue;
			data[at++] = alpha;
			data[at++] = 1;
			data[at++] = 0;
			data[at++] = flake.x - cos - sin;
			data[at++] = flake.y - sin + cos;
			data[at++] = red;
			data[at++] = green;
			data[at++] = blue;
			data[at++] = alpha;
			data[at++] = 0;
			data[at++] = 1;
			data[at++] = flake.x + cos - sin;
			data[at++] = flake.y + sin + cos;
			data[at++] = red;
			data[at++] = green;
			data[at++] = blue;
			data[at++] = alpha;
			data[at++] = 1;
			data[at++] = 1;
		}
	}
}

// ---- shader

class Lights extends Scene
{
	private static const SIZE:int = 1024;
	private static const PASSES:int = 32;
	// The lights a pass, which the program's length allows.
	private static const LIGHTS:int = 8;
	private static const VERTEX:String =
		"mov op, va0\n" +
		"mov v0, va1";
	// fc0 the texture's repeats and how far the finer bumps have slid, fc1 constants, fc2 the way
	// to the eye and the shine, then each light's place and reach, and its colour.
	private static const SURFACE:String =
		"mul ft0, v0, fc0.xxyy\n" +
		"tex ft1, ft0, fs1, linear, repeat, mip\n" +
		"mul ft2, ft0, fc1.wwzz\n" +
		"add ft2, ft2, fc0.zwzw\n" +
		"tex ft2, ft2, fs1, linear, repeat, mip\n" +
		"add ft1, ft1, ft2\n" +
		"sub ft1, ft1, fc1.y\n" +
		"nrm ft1.xyz, ft1.xyz\n" +
		"tex ft0, ft0, fs0, linear, repeat, mip\n" +
		"mov ft7, fc1.xxxy\n";
	private static const LIGHT:String =
		// The way to the light and how much of it gets here.
		"sub ft2.xyz, fcA.xyz, v0.xyz\n" +
		"dp3 ft2.w, ft2.xyz, ft2.xyz\n" +
		"rsq ft3.w, ft2.w\n" +
		"mul ft3.xyz, ft2.xyz, ft3.www\n" +
		"mul ft2.w, ft2.w, fcA.w\n" +
		"sub ft2.w, fc1.y, ft2.w\n" +
		"sat ft2.w, ft2.w\n" +
		"mul ft2.w, ft2.w, ft2.w\n" +
		"dp3 ft3.w, ft1.xyz, ft3.xyz\n" +
		"sat ft3.w, ft3.w\n" +
		// Its shine, from half way between it and the eye.
		"add ft4.xyz, ft3.xyz, fc2.xyz\n" +
		"nrm ft4.xyz, ft4.xyz\n" +
		"dp3 ft4.w, ft1.xyz, ft4.xyz\n" +
		"sat ft4.w, ft4.w\n" +
		"pow ft4.w, ft4.w, fc2.w\n" +
		"mul ft5.xyz, ft0.xyz, ft3.www\n" +
		"add ft5.xyz, ft5.xyz, ft4.www\n" +
		"mul ft5.xyz, ft5.xyz, fcB.xyz\n" +
		"mul ft5.xyz, ft5.xyz, ft2.www\n" +
		"add ft7.xyz, ft7.xyz, ft5.xyz\n";
	private static const TAP:String =
		"add ft1, v0, fcA\n" +
		"tex ft1, ft1, fs0, linear, clamp\n" +
		"mul ft1, ft1, fcA.w\n" +
		"add ft0, ft0, ft1\n";
	// The lit surface, its glow over it, brighter tones pressed together, its corners darker.
	private static const TOGETHER:String =
		"tex ft0, v0, fs0, linear, clamp\n" +
		"tex ft1, v0, fs1, linear, clamp\n" +
		"mul ft1, ft1, ft1\n" +
		"add ft0, ft0, ft1\n" +
		"add ft1, ft0, fc0.x\n" +
		"rcp ft1.x, ft1.x\n" +
		"rcp ft1.y, ft1.y\n" +
		"rcp ft1.z, ft1.z\n" +
		"mul ft0.xyz, ft0.xyz, ft1.xyz\n" +
		"mul ft0.xyz, ft0.xyz, fc0.yyy\n" +
		"sqt ft0.xyz, ft0.xyz\n" +
		"sub ft2, v0, fc0.z\n" +
		"mul ft2, ft2, ft2\n" +
		"add ft2.x, ft2.x, ft2.y\n" +
		"sub ft2.x, fc0.w, ft2.x\n" +
		"mul ft0.xyz, ft0.xyz, ft2.xxx\n" +
		"mov oc, ft0";

	private var _light:Program3D;
	private var _blur:Program3D;
	private var _together:Program3D;
	private var _stone:Texture;
	private var _bumps:Texture;
	private var _lit:Texture;
	private var _across:Texture;
	private var _glow:Texture;
	private var _quad:VertexBuffer3D;
	private var _corners:IndexBuffer3D;
	private var _constants:Vector.<Number> = new Vector.<Number>(12 + LIGHTS * 8, true);
	private var _acrossTaps:Vector.<Number>;
	private var _downTaps:Vector.<Number>;
	private var _tones:Vector.<Number> = new <Number>[1, 1.4, 0.5, 1.1];

	public function Lights(context:Context3D)
	{
		super(context, "shader", 300);
		var light:String = SURFACE;
		for (var i:int = 0; i < LIGHTS; i++)
		{
			light += LIGHT.replace(/fcA/g, "fc" + (3 + i * 2)).replace(/fcB/g, "fc" + (4 + i * 2));
		}

		var blur:String = "mov ft0, fc9\n";
		for (var j:int = 0; j < 9; j++)
		{
			blur += TAP.replace(/fcA/g, "fc" + j);
		}

		_light = Agal.program(context, VERTEX, light + "mov oc, ft7");
		_blur = Agal.program(context, VERTEX, blur + "mov oc, ft0");
		_together = Agal.program(context, VERTEX, TOGETHER);
		surface();
		_lit = context.createTexture(SIZE, SIZE, Context3DTextureFormat.BGRA, true);
		_across = context.createTexture(SIZE, SIZE, Context3DTextureFormat.BGRA, true);
		_glow = context.createTexture(SIZE, SIZE, Context3DTextureFormat.BGRA, true);
		_quad = context.createVertexBuffer(4, 5);
		_quad.uploadFromVector(new <Number>[-1, 1, 0, 0, 0, 1, 1, 0, 1, 0, -1, -1, 0, 0, 1, 1, -1, 0, 1, 1], 0, 4);
		_corners = context.createIndexBuffer(6);
		_corners.uploadFromVector(new <uint>[0, 1, 2, 2, 1, 3], 0, 6);
		_acrossTaps = taps(1, 0);
		_downTaps = taps(0, 1);
	}

	// Rounded stones: their colour, and which way each point of them faces.
	private function surface():void
	{
		const SIDE:int = 256;
		var dice:Dice = new Dice(1969);
		var heights:Vector.<Number> = new Vector.<Number>(SIDE * SIDE);
		for (var i:int = 0; i < heights.length; i++)
		{
			var x:Number = (i & 63) / 32 - 1;
			var y:Number = ((i >> 8) & 63) / 32 - 1;
			heights[i] = 9 * Math.sqrt(Math.max(0, 1 - Math.pow(x, 6) - Math.pow(y, 6))) + 0.5 * dice.next();
		}

		var colours:Vector.<uint> = new Vector.<uint>(SIDE * SIDE);
		var ways:Vector.<uint> = new Vector.<uint>(SIDE * SIDE);
		for (var j:int = 0; j < heights.length; j++)
		{
			var row:int = j >> 8;
			var level:int = 90 + 12 * heights[j] + 20 * ((row >> 6) + (j >> 6) & 1);
			colours[j] = 0xff000000 | level << 16 | level * 7 / 8 << 8 | level * 3 / 4;
			var dx:Number = heights[row << 8 | j - 1 & 255] - heights[row << 8 | j + 1 & 255];
			var dy:Number = heights[(row - 1 & 255) << 8 | j & 255] - heights[(row + 1 & 255) << 8 | j & 255];
			var long:Number = 127 / Math.sqrt(dx * dx + dy * dy + 4);
			ways[j] = 0xff000000 | int(128 + dx * long) << 16 | int(128 + dy * long) << 8 | int(128 + 2 * long);
		}

		_stone = texture(SIDE, colours);
		_bumps = texture(SIDE, ways);
	}

	// Nine places to read along a line, and how much each counts, then zeros to add them to.
	private static function taps(x:int, y:int):Vector.<Number>
	{
		const WEIGHTS:Array = [0.05, 0.09, 0.12, 0.15, 0.18, 0.15, 0.12, 0.09, 0.05];
		var result:Vector.<Number> = new Vector.<Number>();
		for (var i:int = 0; i < WEIGHTS.length; i++)
		{
			var far:Number = (i - 4) * 2.5 / SIZE;
			result.push(far * x, far * y, 0, WEIGHTS[i]);
		}

		result.push(0, 0, 0, 0);
		return result;
	}

	override public function enter():void
	{
		_context.setDepthTest(false, Context3DCompareMode.ALWAYS);
		_context.setCulling(Context3DTriangleFace.NONE);
		_context.setVertexBufferAt(0, _quad, 0, Context3DVertexBufferFormat.FLOAT_3);
		_context.setVertexBufferAt(1, _quad, 3, Context3DVertexBufferFormat.FLOAT_2);
	}

	override public function draw(frame:int):void
	{
		_context.setRenderToTexture(_lit);
		_context.clear(0, 0, 0);
		_context.setProgram(_light);
		_context.setTextureAt(0, _stone);
		_context.setTextureAt(1, _bumps);
		_context.setBlendFactors(Context3DBlendFactor.ONE, Context3DBlendFactor.ONE);
		for (var i:int = 0; i < PASSES; i++)
		{
			shine(i, frame);
			_context.setProgramConstantsFromVector(Context3DProgramType.FRAGMENT, 0, _constants, 3 + LIGHTS * 2);
			_context.drawTriangles(_corners);
		}

		_context.setTextureAt(1, null);
		_context.setBlendFactors(Context3DBlendFactor.ONE, Context3DBlendFactor.ZERO);
		_context.setProgram(_blur);
		blur(_lit, _across, _acrossTaps);
		blur(_across, _glow, _downTaps);

		_context.setRenderToBackBuffer();
		_context.clear(0, 0, 0);
		_context.setProgram(_together);
		_context.setTextureAt(0, _lit);
		_context.setTextureAt(1, _glow);
		_context.setProgramConstantsFromVector(Context3DProgramType.FRAGMENT, 0, _tones, 1);
		_context.drawTriangles(_corners);
	}

	private function blur(from:Texture, to:Texture, places:Vector.<Number>):void
	{
		_context.setTextureAt(0, null);
		_context.setRenderToTexture(to);
		_context.clear(0, 0, 0);
		_context.setTextureAt(0, from);
		_context.setProgramConstantsFromVector(Context3DProgramType.FRAGMENT, 0, places, 10);
		_context.drawTriangles(_corners);
	}

	// A pass's constants, its lights each on a path of its own.
	private function shine(pass:int, frame:int):void
	{
		var c:Vector.<Number> = _constants;
		c[0] = 4;
		c[1] = 0;
		c[2] = frame * 0.002;
		c[3] = frame * 0.001;
		c[4] = 0;
		c[5] = 1;
		c[6] = 0;
		c[7] = 3;
		c[8] = 0;
		c[9] = 0;
		c[10] = 1;
		c[11] = 40;
		for (var i:int = 0; i < LIGHTS; i++)
		{
			var light:int = pass * LIGHTS + i;
			var at:int = 12 + i * 8;
			c[at] = 0.5 + 0.45 * Math.cos(light * 2.4 + frame * 0.02);
			c[at + 1] = 0.5 + 0.45 * Math.sin(light * 1.7 + frame * 0.027);
			c[at + 2] = 0.08;
			c[at + 3] = 48;
			c[at + 4] = 0.13 + 0.1 * Math.cos(light);
			c[at + 5] = 0.13 + 0.1 * Math.cos(light + 2);
			c[at + 6] = 0.13 + 0.1 * Math.cos(light + 4);
			c[at + 7] = 0;
		}
	}
}
