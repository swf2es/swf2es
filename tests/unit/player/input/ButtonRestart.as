package
{
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.events.Event;

	// A button "b" whose states are clips that stop on their third frame, two
	// in the over state: it traces each one's script on its first frame and
	// the events of the button, with the frames all are on by then.
	public class ButtonRestart extends MovieClip
	{
		public static var main:ButtonRestart;

		private static var _clips:Array = [];

		// Has the first of the over state's clips take the second off.
		public var takes:Boolean = false;
		public var b:SimpleButton;

		public function ButtonRestart()
		{
			main = this;
			stop();
			const over:Sprite = new Sprite();
			const up:Clip = clip("u");
			over.addChild(clip("o"));
			over.addChild(clip("p"));
			b = new SimpleButton(up, over, clip("d"), new Clip());
			b.x = b.y = 40;
			addChild(b);

			const types:Array = ["rollOver", "rollOut", "mouseDown", "mouseUp", "click"];
			for (var i:int = 0; i < types.length; i++)
			{
				b.addEventListener(types[i], heard);
			}
		}

		public static function tell(what:String):void
		{
			var frames:String = "";
			for (var i:int = 0; i < _clips.length; i++)
			{
				frames += " " + _clips[i].name + _clips[i].currentFrame;
			}

			trace(what + frames);
		}

		private static function clip(name:String):Clip
		{
			const made:Clip = new Clip();
			made.name = name;
			_clips.push(made);
			return made;
		}

		private function heard(e:Event):void
		{
			tell(e.type);
		}
	}
}

package
{
	import flash.display.MovieClip;

	public class Clip extends MovieClip
	{
		public function Clip()
		{
			addFrameScript(0, first, 2, stop);
		}

		private function first():void
		{
			if (name.length > 1)
			{
				return;
			}

			ButtonRestart.tell("script");
			if (ButtonRestart.main.takes && name == "o")
			{
				parent.removeChildAt(1);
			}
		}
	}
}
