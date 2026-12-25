// A SWF of version 9: a clip a script sends to a frame, and each clip in it
// as it lands, sits out the next advance, wherever a script puts it before
// that; a clip put in it after plays on by its own state: a new one sits
// out its first advance as any new one does, and one that played goes on.
// Each step sends one, then moves clips, from ENTER_FRAME and then from
// EXIT_FRAME, and traces the three frames that follow, of each clip and of
// the one it was made with.
package
{
	import flash.display.MovieClip;

	public class Clip extends MovieClip
	{
		public function Clip()
		{
			super();
			for (var i:int = 0; i < totalFrames; i++)
			{
				addFrameScript(i, run);
			}
		}

		private function run():void
		{
			Main.instance.run(this);
		}
	}
}

package
{
	import flash.display.DisplayObjectContainer;
	import flash.display.MovieClip;
	import flash.display.Sprite;
	import flash.events.Event;

	public class Main extends MovieClip
	{
		public static var instance:Main;
		private static const FRAMES:int = 9;
		private static const STEPS:Array = [
				"sent, a new one takes it",
				"sent, it takes a new one",
				"sent, it takes one that played",
				"sent, its child is taken out",
				"sent, its child takes a new one",
				"sent, it takes a sprite of a new one",
				"sent, it takes a new one, sent again",
				"sent to its own frame, it takes a new one",
				"sent by its own script, which adds a new one",
				"a new one that holds it is sent, it is taken out",
				"as the goto takes a child off, it takes a new one"
			];
		private var _clips:Array;
		private var _insides:Array;
		private var _names:Array;
		private var _sent:MovieClip;
		private var _played:MovieClip;
		private var _step:int = -1;
		private var _frame:int = FRAMES;
		private var _exits:Boolean = false;

		public function Main()
		{
			super();
			instance = this;
			addEventListener(Event.ENTER_FRAME, entered);
			addEventListener(Event.EXIT_FRAME, exited);
		}

		private function put(name:String, on:DisplayObjectContainer):Clip
		{
			const clip:Clip = new Clip();
			_clips.push(clip);
			_insides.push(inside(clip));
			_names.push(name);
			on.addChild(clip);
			return clip;
		}

		private function inside(clip:MovieClip):MovieClip
		{
			return MovieClip(clip.getChildAt(0));
		}

		private function begin():void
		{
			if (++_step == STEPS.length)
			{
				_step = 0;
				if (_exits)
				{
					removeEventListener(Event.ENTER_FRAME, entered);
					removeEventListener(Event.EXIT_FRAME, exited);
					return;
				}

				_exits = true;
			}

			while (numChildren > 0)
			{
				removeChildAt(0);
			}

			_frame = 0;
			_clips = [];
			_insides = [];
			_names = [];
			_sent = put("sent", this);
			_played = put("played", this);
			trace(STEPS[_step] + (_exits ? ", at EXIT_FRAME" : ""));
		}

		private function entered(e:Event):void
		{
			if (++_frame > FRAMES)
			{
				begin();
				return;
			}

			if (_frame > 5)
			{
				const at:Array = [];
				for (var i:int = 0; i < _clips.length; i++)
				{
					at.push(_names[i] + " " + _clips[i].currentFrame + " (" + _insides[i].currentFrame + ")");
				}

				trace("  " + at.join(", "));
			}

			if (_frame == 6 && !_exits)
			{
				act();
			}
		}

		private function exited(e:Event):void
		{
			if (_frame == 6 && _exits)
			{
				act();
			}
		}

		public function run(clip:MovieClip):void
		{
			if (clip == _sent && _frame == 6 && _step == 8 && _clips.length == 2)
			{
				_sent.gotoAndPlay(2);
				put("added", _sent);
			}
		}

		private function act():void
		{
			if (_step == 7)
			{
				_sent.gotoAndPlay(_sent.currentFrame);
			}
			else if (_step == 10)
			{
				_sent.addEventListener(Event.REMOVED, removed);
			}

			if (_step != 7 && _step != 8 && _step != 9)
			{
				_sent.gotoAndPlay(2);
			}

			switch (_step)
			{
				case 0:
					const holder:Clip = put("holder", this);
					holder.addChild(_sent);
					break;
				case 1:
				case 6:
				case 7:
					put("added", _sent);
					break;
				case 2:
					_sent.addChild(_played);
					break;
				case 3:
					addChild(inside(_sent));
					break;
				case 4:
					put("added", inside(_sent));
					break;
				case 5:
					const sprite:Sprite = new Sprite();
					put("added", sprite);
					_sent.addChild(sprite);
					break;
				case 9:
					const made:Clip = put("made", this);
					made.addChild(_sent);
					made.gotoAndPlay(3);
					addChild(_sent);
					break;
			}

			if (_step == 6)
			{
				_sent.gotoAndPlay(3);
			}
		}

		private function removed(e:Event):void
		{
			_sent.removeEventListener(Event.REMOVED, removed);
			put("added", _sent);
		}
	}
}
