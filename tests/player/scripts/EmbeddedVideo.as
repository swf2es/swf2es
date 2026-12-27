package
{
	import flash.display.BitmapData;
	import flash.display.DisplayObjectContainer;
	import flash.display.IBitmapDrawable;
	import flash.display.MovieClip;
	import flash.events.Event;
	import flash.geom.Point;
	import flash.media.Video;
	import flash.utils.getDefinitionByName;
	import flash.utils.getQualifiedClassName;

	/** Videos a timeline places, of streams whose frame n has the first n + 1 macroblocks lit. */
	public class EmbeddedVideo extends MovieClip
	{
		public var clip:MovieClip;
		public var bound:MovieClip;
		public var still:MovieClip;

		private var made:Video;
		private var frame:int = 0;

		public function EmbeddedVideo()
		{
			const Bound:Class = getDefinitionByName("BoundVideo") as Class;
			made = new Bound(40, 30);
			made.y = 60;
			addChild(made);
			trace("made", describe(made), lit(made));
			trace("children", clip.getChildAt(0).name, getQualifiedClassName(bound.getChildAt(0)));
			addEventListener(Event.ENTER_FRAME, enter);
		}

		private static function lit(drawn:IBitmapDrawable):String
		{
			const bitmap:BitmapData = new BitmapData(80, 48, false, 0x336699);
			bitmap.draw(drawn);
			var text:String = "";
			for (var y:int = 8; y < 48; y += 16)
			{
				for (var x:int = 8; x < 80; x += 16)
				{
					const blue:uint = bitmap.getPixel(x, y) & 255;
					text += blue > 200 ? "#" : blue > 100 ? "+" : ".";
				}
			}

			return text;
		}

		private static function describe(video:Video):String
		{
			return getQualifiedClassName(video) + " " + video.width + "x" + video.height
				+ " of " + video.videoWidth + "x" + video.videoHeight
				+ " smoothing " + video.smoothing + " deblocking " + video.deblocking;
		}

		private static function video(clip:DisplayObjectContainer):Video
		{
			return clip.getChildAt(0) as Video;
		}

		private function tell(at:String):void
		{
			trace(frame, at, clip.currentFrame, lit(clip), "bound", bound.currentFrame, lit(bound), "still", lit(still));
		}

		private function enter(event:Event):void
		{
			frame++;
			if (frame > 14)
			{
				return;
			}

			tell("enter");
			var before:Video = clip.numChildren > 0 ? video(clip) : null;
			switch (frame)
			{
				case 1:
					trace(describe(before), "bound", describe(video(bound)));
					break;
				case 2:
					clip.gotoAndStop(9);
					tell("forward");
					trace("same", before == video(clip));
					break;
				case 3:
					clip.gotoAndStop(3);
					tell("back");
					trace("same", before == video(clip));
					break;
				case 4:
					before.clear();
					tell("clear");
					before.attachNetStream(null);
					before.attachCamera(null);
					tell("attach null");
					break;
				case 5:
					before.smoothing = true;
					before.deblocking = 77;
					trace("shared", describe(before), "made", describe(made), "bound", describe(video(bound)));
					clip.gotoAndStop(5);
					trace("next", describe(video(clip)));
					break;
				case 6:
					trace("hits", clip.hitTestPoint(5, 5, true), before.hitTestPoint(5, 5, true),
							made.hitTestPoint(5, 65, true), made.hitTestPoint(5, 65, false));
					trace("under", getObjectsUnderPoint(new Point(5, 5)).length, getObjectsUnderPoint(new Point(5, 65)).length);
					break;
				case 7:
					clip.removeChild(before);
					trace("removed", lit(before), describe(before));
					clip.gotoAndStop(6);
					trace("after", clip.numChildren, lit(before));
					break;
				case 8:
					// Moved by a script, a video is no longer given its frames.
					video(bound).x = 0;
					break;
				case 10:
					video(bound).x = 1;
					break;
				case 13:
					bound.gotoAndPlay(2);
					trace("again", lit(bound));
					break;
			}
		}
	}
}
