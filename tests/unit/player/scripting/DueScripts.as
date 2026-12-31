package
{
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.display.Sprite;

	// A crowd, of clips without scripts and with one on their last frame, and
	// a script that gives one of them a script as they play.
	public dynamic class Main extends MovieClip
	{
		public static var ran:int = 0;

		public function Main()
		{
			super();
			addFrameScript(0, run, 1, run);
		}

		public static function run():void
		{
			ran++;
		}

		/** The parts of the figure `name`, a clip each. */
		public function parts(name:String):Array
		{
			const figure:MovieClip = this[name];
			const list:Array = [];
			for (var i:int = 0; i < figure.numChildren; i++)
			{
				list.push(figure.getChildAt(i));
			}

			return list;
		}

		/** `part` given a script for its frame, or, `next`, for the one after it. */
		public function give(part:MovieClip, next:Boolean):void
		{
			part.addFrameScript(part.currentFrame - (next ? 0 : 1), run);
		}

		/** A clip that is put nowhere. */
		public function orphan():MovieClip
		{
			return new Acted();
		}

		/** `count` clips in one that is put nowhere. */
		public function orphans(count:int):Array
		{
			const holder:Sprite = new Sprite();
			const list:Array = [];
			for (var i:int = 0; i < count; i++)
			{
				list.push(holder.addChild(new Acted()));
			}

			return list;
		}

		/** A clip in a state of one of two buttons, each of which is in the other's. */
		public function crossed():MovieClip
		{
			const clip:MovieClip = new MovieClip();
			const buttons:Array = [new SimpleButton(), new SimpleButton()];
			for (var i:int = 0; i < 2; i++)
			{
				const state:Sprite = new Sprite();
				state.addChild(buttons[1 - i]);
				buttons[i].overState = state;
				if (i == 0)
				{
					state.addChild(clip);
				}
			}

			return clip;
		}

		public function takeAway(part:MovieClip):void
		{
			for (var i:int = 0; i < part.totalFrames; i++)
			{
				part.addFrameScript(i, null);
			}
		}
	}
}
package
{
	import flash.display.MovieClip;

	public dynamic class Acted extends MovieClip
	{
		public function Acted()
		{
			super();
			addFrameScript(7, Main.run);
		}
	}
}
