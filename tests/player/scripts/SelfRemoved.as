package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// A clip of three frames that takes itself off the display list as it is
	// made, or as it hears that it was put there. Each keeps what it did, as
	// the order Flash runs clips off the list in is no rule.
	public dynamic class Leaver extends MovieClip
	{
		public static const all:Array = [];

		public const did:Array = [];

		public function Leaver()
		{
			super();
			all.push(this);
			addFrameScript(0, ran, 1, ran, 2, ran);
			addEventListener(Event.ADDED, heard);
			addEventListener(Event.ADDED_TO_STAGE, heard);
			if (name.indexOf("made") == 0)
			{
				parent.removeChild(this);
				did.push("left " + parent);
			}
		}

		private function heard(e:Event):void
		{
			if (e.target != this)
			{
				return;
			}

			did.push(e.type + " in " + parent);
			if (name == e.type)
			{
				parent.removeChild(this);
			}
		}

		private function ran():void
		{
			did.push("script " + currentFrame);
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// A clip that takes itself off the display list in its constructor hears
	// ADDED all the same, of no parent, and plays on off the list with its
	// frame scripts, as one that leaves in a listener does. Traced as Flash's.
	public dynamic class Main extends MovieClip
	{
		private var frame:int = 0;

		public function Main()
		{
			super();
			addEventListener(Event.ENTER_FRAME, enter);
		}

		private function enter(e:Event):void
		{
			frame++;
			for (var i:int = 0; i < Leaver.all.length; i++)
			{
				const leaver:Leaver = Leaver.all[i];
				if (frame == 14)
				{
					trace(leaver.name + ": " + leaver.did.join(", "));
				}

				leaver.did.push("frame " + frame + " on " + leaver.currentFrame);
			}

			if (frame == 9)
			{
				// Back on the list, it is an orphan no more.
				addChild(Leaver.all[0]);
			}
			else if (frame == 14)
			{
				removeEventListener(Event.ENTER_FRAME, enter);
			}
		}
	}
}
