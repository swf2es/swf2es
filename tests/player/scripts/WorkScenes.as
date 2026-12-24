// work-counts.ts's scenes, the one the SWF's first frame is labelled with.
package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.BlendMode;
	import flash.display.GradientType;
	import flash.display.MovieClip;
	import flash.display.Shape;
	import flash.events.Event;
	import flash.geom.Matrix;
	import flash.geom.Point;
	import flash.geom.Rectangle;
	import flash.text.TextField;

	public class WorkScenes extends MovieClip
	{
		private static const ICONS:int = 40;

		private const place:Point = new Point();
		private const matrix:Matrix = new Matrix();
		private const sheet:BitmapData = new BitmapData(128, 128, true, 0x20304050);
		private var icons:Vector.<BitmapData> = new Vector.<BitmapData>();
		private var canvas:BitmapData;
		private var brush:Shape;
		private var groups:Vector.<MovieClip> = new Vector.<MovieClip>();
		private var clips:Vector.<MovieClip> = new Vector.<MovieClip>();
		private var field:TextField;
		private var step:int = 0;

		public var hits:int = 0;
		public var sum:uint = 0;

		public function WorkScenes()
		{
			var act:Function;
			gather(this);
			switch (currentLabel)
			{
				case "icons-later":
					act = iconsLater;
					break;
				case "icons-at-once":
					act = iconsAtOnce;
					break;
				case "icons-again":
					act = iconsAgain;
					break;
				case "canvas-shown":
				case "canvas-read":
				case "canvas-scratched":
					canvas = new BitmapData(256, 192, currentLabel == "canvas-scratched", 0xff8090a0);
					addChild(new Bitmap(canvas));
					brush = blob(12, 1);
					act = currentLabel == "canvas-shown" ? paint : currentLabel == "canvas-read" ? paintAndRead : scratch;
					break;
				case "bitmap-edited":
					canvas = new BitmapData(640, 480, false, 0xff8090a0);
					addChild(new Bitmap(canvas));
					act = edit;
					break;
				case "text-retyped-device":
				case "text-retyped-embedded":
					field = TextField(getChildAt(0));
					act = retype;
					break;
				case "text-appended-device":
				case "text-appended-embedded":
					field = TextField(getChildAt(0));
					act = append;
					break;
				case "text-long-device":
				case "text-long-embedded":
					field = TextField(getChildAt(0));
					fill();
					act = append;
					break;
				case "text-new-glyphs":
					field = TextField(getChildAt(0));
					act = appendNew;
					break;
				case "moved":
					act = move;
					break;
				case "tested":
					act = test;
					break;
				case "still":
					return;
				default:
					throw new Error("no scene " + currentLabel);
			}

			addEventListener(Event.ENTER_FRAME, function(e:Event):void
			{
				act();
				step++;
			});
		}

		/** A shape of a gradient and an outline, unlike any other `kind`. */
		private function blob(size:Number, kind:int):Shape
		{
			const made:Shape = new Shape();
			const box:Matrix = new Matrix();
			box.createGradientBox(size, size, kind, -size / 2, -size / 2);
			made.graphics.lineStyle(1, kind * 0x050a07);
			made.graphics.beginGradientFill(GradientType.LINEAR, [0xff8040, 0x204080 + kind * 0x1101], [1, 1], [0, 255], box);
			made.graphics.drawEllipse(-size / 2, -size / 2, size, size * 0.8);
			made.graphics.endFill();
			return made;
		}

		/** A picture no draw has seen, in a bitmap of its own. */
		private function icon(kind:int):BitmapData
		{
			const size:int = 15 + kind * 7 % 20;
			const data:BitmapData = new BitmapData(size, size, true, 0);
			matrix.setTo(1, 0, 0, 1, size / 2, size / 2);
			data.draw(blob(size - 2, kind), matrix);
			return data;
		}

		/** Copied onto a sheet of others, for which the CPU needs its pixels. */
		private function take(data:BitmapData):void
		{
			place.x = step * 16 % 100;
			place.y = step * 11 % 100;
			sheet.copyPixels(data, data.rect, place, null, null, true);
		}

		/** All drawn as a scene begins, each copied when it is first needed, one a frame. */
		private function iconsLater():void
		{
			if (step % ICONS == 0)
			{
				icons.length = 0;
				for (var i:int = 0; i < ICONS; i++)
				{
					icons.push(icon(step + i));
				}
			}

			take(icons[step % ICONS]);
		}

		/** New ones on every frame, each copied as it is drawn. */
		private function iconsAtOnce():void
		{
			for (var i:int = 0; i < 4; i++)
			{
				take(icon(step * 4 + i));
			}
		}

		/** The same ones drawn into again on every frame, then a pixel of each asked for. */
		private function iconsAgain():void
		{
			brush ||= blob(12, 1);
			var i:int;
			for (i = 0; i < ICONS; i++)
			{
				if (i == icons.length)
				{
					icons.push(new BitmapData(24, 24, true, 0));
				}

				matrix.setTo(1, 0, 0, 1, 8 + (step + i) % 9, 12);
				icons[i].draw(brush, matrix);
			}

			for (i = 0; i < ICONS; i++)
			{
				sum += icons[i].getPixel(8, 12);
			}
		}

		private function stroke(blend:String = null):void
		{
			matrix.setTo(1, 0, 0, 1, 20 + step * 7 % 216, 20 + step * 5 % 152);
			canvas.draw(brush, matrix, null, blend);
		}

		private function paint():void
		{
			stroke();
		}

		private function paintAndRead():void
		{
			stroke();
			sum += canvas.getPixel(20 + step * 7 % 216, 20 + step * 5 % 152);
		}

		/** A cover rubbed away over what is below it. */
		private function scratch():void
		{
			stroke(BlendMode.ERASE);
		}

		/** A map of which a script changes a little: a pixel, a square, a copy near each other. */
		private function edit():void
		{
			place.x = 20 + step * 37 % 560;
			place.y = 20 + step * 23 % 400;
			canvas.copyPixels(sheet, new Rectangle(0, 0, 32, 24), place, null, null, true);
			canvas.fillRect(new Rectangle(place.x + 8, place.y + 20, 16, 16), 0xff305070);
			canvas.setPixel32(place.x + 34, place.y + 4, 0xffffff00);
		}

		/** A score: the same few characters, in eight texts that come round. */
		private function retype():void
		{
			field.text = "abc " + "abacbcca".substr(step % 8) + " bca";
		}

		/** Lines and paragraphs of a log, 600 characters, that more is written to the end of. */
		private function fill():void
		{
			var text:String = "";
			while (text.length < 600)
			{
				text += text.length % 7 ? "cab " : "abca bac";
				if (text.length % 11 == 0)
				{
					text += "\n";
				}
			}

			field.text = text.substr(0, 600);
		}

		/** A story typed out, over lines that wrap. */
		private function append():void
		{
			field.appendText("abc cab b".charAt(step % 9));
		}

		/** One of many languages: each character's first time in it is most frames'. */
		private function appendNew():void
		{
			field.appendText(String.fromCharCode(0x4e00 + step));
		}

		/** The clips of the timeline's crowd, each in a group of them. */
		private function gather(within:MovieClip):void
		{
			for (var i:int = 0; i < within.numChildren; i++)
			{
				var clip:MovieClip = within.getChildAt(i) as MovieClip;
				if (clip)
				{
					(within == this ? groups : clips).push(clip);
					gather(clip);
				}
			}
		}

		/** Eight of them, wherever they are: the others have nothing done for them. */
		private function move():void
		{
			for (var i:int = 0; i < 8; i++)
			{
				clips[(step * 8 + i * 51) % clips.length].x += 3;
			}
		}

		private function test():void
		{
			var i:int;
			for (i = 0; i < clips.length; i++)
			{
				if (clips[i].hitTestPoint(i * 7 % 300, i * 11 % 220, true))
				{
					hits++;
				}
			}

			for (i = 0; i < groups.length; i++)
			{
				if (groups[i].hitTestPoint(i * 37 % 300, i * 23 % 220, true))
				{
					hits++;
				}
			}
		}
	}
}
