package
{
	import flash.display.MovieClip;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.MouseEvent;

	/** Its SWF places `clip`, whose frames after the first are labelled as a button's states. */
	public class ButtonClip extends MovieClip
	{
		public var clip:MovieClip;

		private function heard(e:MouseEvent):void
		{
			trace(e.type + (e.target == clip ? "" : " child") + " " + clip.currentFrame);
		}

		private function script():void
		{
			trace("script " + clip.currentFrame + " of " + clip.numChildren);
		}

		public function ButtonClip()
		{
			clip.stop();
			clip.buttonMode = true;
			clip.addFrameScript(1, script, 2, script, 3, script);
			for each (var type:String in ["rollOver", "rollOut", "mouseOver", "mouseOut", "mouseDown", "mouseUp"])
			{
				clip.addEventListener(type, heard);
			}

			var child:Sprite = new Sprite();
			child.graphics.beginFill(0xff0000);
			child.graphics.drawRect(0, 60, 80, 20);
			clip.addChild(child);
			addEventListener("enterFrame", function(e:Event):void
				{
					trace("frame");
				});
		}
	}
}
