// Random frame scripts and listeners on a few clips, a new set every seven
// frames: they send clips to frames, give them scripts and take those away,
// move clips, play, stop and make them. What each set runs, in its order, is
// Flash's. The sets are ones the player runs as Flash does (random-scripts).
package
{
	import flash.display.MovieClip;

	// Five frames: it places two clips on the first, takes the first off on
	// the third, places another on the fourth and takes the second off on the last.
	public dynamic class Kid extends MovieClip
	{
		public var id:String;
		public var set:int;

		public function Kid()
		{
			id = Main.main.took(this, "K");
			super();
			Main.main.made(this);
		}
	}
}
package
{
	import flash.display.MovieClip;

	// Three frames.
	public dynamic class Sub extends MovieClip
	{
		public var id:String;
		public var set:int;

		public function Sub()
		{
			id = Main.main.took(this, "S");
			super();
			Main.main.made(this);
		}
	}
}
package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	public dynamic class Part extends MovieClip
	{
		public function Part()
		{
			super();
			addEventListener(Event.REMOVED, gone);
		}

		private function gone(event:Event):void
		{
			Main.main.at("gone");
		}
	}
}
package
{
	import flash.display.MovieClip;
	import flash.display.Sprite;
	import flash.events.Event;

	public dynamic class Main extends MovieClip
	{
		public static var main:Main = null;
		// The seeds of the sets.
		private static const SETS_9:Array = [3, 5, 6, 15, 17, 19, 21, 35, 36, 37, 40, 42, 43, 47, 48, 50, 59, 75, 76, 81, 83, 84, 89, 97,
				98];
		private static const SETS_30:Array = [2, 3, 6, 7, 8, 25, 36, 40, 42, 43, 46, 47, 48, 50, 59, 63, 64, 69, 73, 74, 75, 76, 81, 83,
				84, 89, 102, 107, 132, 134, 135, 139, 141, 145, 151, 153, 156, 157, 161, 166, 170, 172, 173,
				181, 183, 184, 191, 197, 201, 204, 208, 209, 211, 212, 214, 215, 220, 225, 226, 227, 231,
				232, 236, 237, 238, 242, 244, 245, 246, 254, 256, 259, 261, 270, 279, 282, 286, 291, 305,
				307, 309, 315, 317, 319, 321, 325, 326, 329, 331, 334, 336, 341, 342, 347, 349, 353, 354,
				355, 360, 365, 369, 370, 376, 378, 382, 383, 384, 386, 388, 390, 391, 392, 393, 394, 398,
				399, 400, 405, 406, 410, 419, 420, 424, 426, 428, 431, 433, 434, 438, 439, 443, 446, 447,
				450, 455, 457, 462, 464, 465, 466, 467, 470, 471, 473, 474, 481, 485, 490, 491, 493, 496,
				497, 498, 499];
		private var _sets:Array;
		private var _set:int = -1;
		private var _seed:uint = 0;
		private var _tick:int = 0;
		private var _clips:Array = [];
		// What is to happen where, by its name: null as none does.
		private var _plan:Object = null;
		// The frames that each clip made has scripts on, by bits.
		private var _masks:Array = [];
		private var _said:Array = [];
		private const _layer:Sprite = new Sprite();

		public function Main()
		{
			super();
			main = this;
			stop();
			addChild(_layer);
			addEventListener(Event.ENTER_FRAME, entered);
			addEventListener("frameConstructed", constructed);
			addEventListener("exitFrame", exited);
		}

		private function below(n:int):int
		{
			_seed = uint(_seed * 1664525 + 1013904223);
			return int((_seed >>> 8) % uint(n));
		}

		private function say(what:String):void
		{
			_said.push(what);
		}

		public function took(clip:*, kind:String):String
		{
			clip.set = _set;
			_clips.push(clip);
			return kind + _clips.length;
		}

		public function made(clip:*):void
		{
			if (clip.set != _set || _plan == null)
			{
				return;
			}

			const mask:int = _masks[_clips.indexOf(clip) % _masks.length];
			for (var i:int = 0; i < clip.totalFrames; i++)
			{
				if (mask & (1 << i))
				{
					give(clip, i, "a");
				}
			}

			if (mask & 256)
			{
				clip.stop();
			}

			at("made" + _clips.length);
		}

		private function give(clip:*, i:int, kind:String):void
		{
			const set:int = _set;
			clip.addFrameScript(i, function():void
				{
					if (set == _set)
					{
						const on:int = clip.currentFrame;
						say(clip.id + kind + (i + 1) + (on == i + 1 ? "" : "!" + on));
						at("s" + _clips.indexOf(clip) + "." + (i + 1));
					}
				});
		}

		// What is to happen at `name`, once.
		public function at(name:String):void
		{
			const acts:Array = _plan == null ? null : _plan[name];
			if (acts == null)
			{
				return;
			}

			delete _plan[name];
			say(name + "{");
			for each (var act:Array in acts)
			{
				try
				{
					happens(act[0], _clips[act[1] % _clips.length], act[2]);
				}
				catch (error:Error)
				{
					say("E" + error.errorID);
				}
			}

			say("}");
		}

		private function happens(what:int, clip:*, n:int):void
		{
			const i:int = clip.currentFrame - 1;
			const from:String = clip.id + ":" + clip.currentFrame;
			// Its last case is past the last frame.
			const to:int = n == 6 ? 99 : 1 + n % clip.totalFrames;
			switch (what)
			{
				case 0:
				case 1:
					say("stop" + from + ">" + to);
					clip.gotoAndStop(to);
					say("@" + clip.currentFrame);
					break;
				case 2:
					say("play" + from + ">" + to);
					clip.gotoAndPlay(to);
					say("@" + clip.currentFrame);
					break;
				case 3:
					say("give" + from);
					give(clip, i, "g");
					break;
				case 4:
					say("take" + from);
					clip.addFrameScript(i, null);
					break;
				case 5:
					say("swap" + from);
					clip.addFrameScript(i, null);
					give(clip, i, "w");
					break;
				case 6:
					say("off" + clip.id);
					if (clip.parent != null)
					{
						clip.parent.removeChild(clip);
					}
					break;
				case 7:
					say("on" + clip.id);
					_layer.addChildAt(clip, n < 3 ? 0 : _layer.numChildren);
					break;
				case 8:
					say("into" + clip.id);
					if (_clips[n % _clips.length] != clip)
					{
						_clips[n % _clips.length].addChild(clip);
					}
					break;
				case 9:
					say("new");
					const made:MovieClip = n < 3 ? new Kid() : new Sub();
					if (n % 3 != 0)
					{
						_layer.addChildAt(made, n % 2 == 0 ? 0 : _layer.numChildren);
					}
					break;
				case 10:
					say("next" + clip.id);
					clip.nextFrame();
					break;
				case 11:
					say(clip.id + (n < 3 ? "play" : "stop"));
					if (n < 3)
					{
						clip.play();
					}
					else
					{
						clip.stop();
					}
					break;
				case 12:
					say("give" + clip.id + "n");
					give(clip, (i + 1) % clip.totalFrames, "n");
					break;
			}
		}

		private function begins():void
		{
			_tick = 0;
			_seed = uint(_sets[_set] * 7919 + 13);
			_said = [];
			_clips = [];
			_masks = [];
			var i:int;
			for (i = 0; i < 5; i++)
			{
				below(2);
			}

			for (i = 0; i < 7; i++)
			{
				_masks.push(below(3) == 0 ? 0 : below(3) == 0 ? 31 : below(512));
			}

			const names:Array = ["enter2", "enter3", "enter4", "constructed3", "exit3", "gone", "made3"];
			for (i = 0; i < 6; i++)
			{
				names.push("s" + below(5) + "." + (1 + below(5)));
			}

			_plan = {};
			for (i = 0; i < 5; i++)
			{
				const name:String = names[below(names.length)];
				const acts:Array = [];
				for (var count:int = 1 + below(3); count > 0; count--)
				{
					acts.push([below(13), below(6), below(7)]);
				}

				_plan[name] = acts;
			}

			for (i = 0; i < 2; i++)
			{
				const kid:Kid = new Kid();
				_layer.addChild(kid);
				if (below(3) == 0)
				{
					kid.gotoAndPlay(1 + below(5));
				}
			}
		}

		private function ends():void
		{
			_plan = null;
			trace(_sets[_set] + ": " + _said.join(" "));
			const all:Array = _clips;
			_clips = [];
			_set++;
			for each (var clip:MovieClip in all)
			{
				clip.stop();
				if (clip.parent != null)
				{
					clip.parent.removeChild(clip);
				}

				for (var i:int = 0; i < clip.totalFrames; i++)
				{
					clip.addFrameScript(i, null);
				}
			}

			while (_layer.numChildren > 0)
			{
				_layer.removeChildAt(0);
			}
		}

		private function entered(event:Event):void
		{
			_tick++;
			if (_set < 0)
			{
				_sets = loaderInfo.swfVersion < 10 ? SETS_9 : SETS_30;
				_set = 0;
				begins();
			}
			else if (_set < _sets.length)
			{
				if (_tick == 7)
				{
					ends();
					if (_set < _sets.length)
					{
						begins();
					}
				}
				else
				{
					say("|");
					at("enter" + _tick);
				}
			}
		}

		private function constructed(event:Event):void
		{
			at("constructed" + _tick);
		}

		private function exited(event:Event):void
		{
			at("exit" + _tick);
		}
	}
}
