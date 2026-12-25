package
{
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.display.Stage;
	import flash.events.Event;

	// A button "b" whose states tell of the stage, the up state with a clip in
	// it, and beside it a sprite "s": the stage traces the mouse events it
	// hears, each of the two its roll events, and the root the frames that
	// states have run, "frame", as others.
	public class ButtonPointer extends MovieClip
	{
		public var b:SimpleButton;

		public function ButtonPointer()
		{
			b = new SimpleButton(state("up", new MovieClip()), state("over"), state("down"), state("hit"));
			b.name = "b";
			b.x = b.y = 40;
			addChild(b);

			const s:Sprite = new Sprite();
			s.name = "s";
			s.graphics.beginFill(0xff);
			s.graphics.drawRect(0, 0, 60, 60);
			s.x = 120;
			s.y = 40;
			addChild(s);

			const types:Array = ["mouseMove", "mouseDown", "mouseUp", "click", "mouseOver", "mouseOut", "mouseLeave"];
			for (var i:int = 0; i < types.length; i++)
			{
				stage.addEventListener(types[i], heard);
			}

			const rolls:Array = [b, s];
			for (i = 0; i < 2; i++)
			{
				rolls[i].addEventListener("rollOver", heard);
				rolls[i].addEventListener("rollOut", heard);
			}

			addEventListener(Event.EXIT_FRAME, ended);
		}

		private function state(name:String, child:MovieClip = null):MovieClip
		{
			const made:MovieClip = new MovieClip();
			made.name = name;
			made.graphics.beginFill(0xff0000);
			made.graphics.drawRect(0, 0, 60, 60);
			made.addEventListener(Event.ADDED_TO_STAGE, moved);
			made.addEventListener(Event.REMOVED_FROM_STAGE, moved);
			if (child)
			{
				made.addChild(child);
			}

			return made;
		}

		private function moved(e:Event):void
		{
			trace(e.target.name + (e.type == Event.ADDED_TO_STAGE ? " shown" : " gone"));
		}

		private function heard(e:Event):void
		{
			trace(e.type + " " + (e.target is Stage ? "stage" : e.target.name));
		}

		private function ended(e:Event):void
		{
			trace("frame");
		}
	}
}
