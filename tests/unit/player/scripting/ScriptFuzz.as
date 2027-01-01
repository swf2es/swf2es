package
{
	import flash.display.MovieClip;

	// A clip that random scripts are given to, some before its children are made.
	public dynamic class Kid extends MovieClip
	{
		public var id:int;
		/** Taken off by its timeline, or a state no more: no script does anything to it from then on. */
		public var lost:Boolean = false;
		/** The button it is a state of. */
		public var knob:Knob = null;
		/** Made or taken off by a script: with no parent, it is in nothing. */
		public var loose:Boolean = false;

		public function Kid()
		{
			const early:Boolean = Main.main.chance(4);
			id = Main.main.took(this);
			if (early)
			{
				Main.main.script(this, Main.main.below(totalFrames));
			}

			super();
			Main.main.made(this);
		}
	}
}
package
{
	public dynamic class Leaf extends Kid
	{
	}
}
package
{
	public dynamic class Limb extends Kid
	{
	}
}
package
{
	public dynamic class Figure extends Kid
	{
	}
}
package
{
	public dynamic class Holder extends Kid
	{
	}
}
package
{
	import flash.display.DisplayObject;
	import flash.display.SimpleButton;

	public class Knob extends SimpleButton
	{
		public function Knob()
		{
			super();
			for each (var state:DisplayObject in [upState, overState, downState])
			{
				if (state != null)
				{
					Kid(state).knob = this;
				}
			}
		}
	}
}
package
{
	import flash.display.DisplayObject;
	import flash.display.MovieClip;
	import flash.events.Event;

	// Random scripts on random clips: frame scripts and listeners that send
	// clips to frames, give them scripts and take those away, move them, and
	// make clips and buttons with states of clips, each traced. The stage's
	// width is the seed. What each does follows from the numbers drawn so
	// far, so that one script out of order changes all after it.
	public dynamic class Main extends MovieClip
	{
		public static var main:Main = null;
		private var _seed:uint;
		private var _kids:Array = [];
		private var _knobs:Array = [];
		private var _ids:int = 0;
		private var _scripts:int = 0;
		private var _budget:int = 0;
		private var _frame:int = 0;
		private var _quiet:Boolean = false;

		public function Main()
		{
			main = this;
			_seed = uint(stage.stageWidth * 7919);
			super();
			stop();
			_budget = 60;
			for (var i:int = 0; i < 4; i++)
			{
				addChild(kid());
			}

			addEventListener(Event.ENTER_FRAME, enter);
			addEventListener(Event.FRAME_CONSTRUCTED, constructed);
			addEventListener(Event.EXIT_FRAME, exit);
		}

		public function below(n:int):int
		{
			_seed = uint(_seed * 1664525 + 1013904223);
			return int((_seed >>> 8) % uint(n));
		}

		public function chance(n:int):Boolean
		{
			return below(n) == 0;
		}

		public function took(kid:Kid):int
		{
			_kids.push(kid);
			kid.addEventListener(Event.REMOVED, gone);
			return ++_ids;
		}

		public function made(kid:Kid):void
		{
			if (_ids > 400)
			{
				return;
			}

			if (chance(3))
			{
				script(kid, below(kid.totalFrames));
			}

			if (chance(6))
			{
				script(kid, kid.totalFrames - 1);
			}

			if (chance(8))
			{
				kid.addEventListener(chance(2) ? Event.ADDED : Event.REMOVED, heard);
			}

			if (chance(10))
			{
				acts("made " + kid.id, 1);
			}
		}

		// By its timeline, unless the script that removed it says otherwise after.
		private function gone(event:Event):void
		{
			if (event.target == event.currentTarget)
			{
				Kid(event.target).lost = true;
			}
		}

		private function heard(event:Event):void
		{
			if (chance(3))
			{
				acts("heard " + event.type, 1);
			}
		}

		private function kid():Kid
		{
			const of:int = below(4);
			const made:Kid = of == 0 ? new Leaf() : of == 1 ? new Limb() : new Figure();
			made.loose = true;
			return made;
		}

		public function script(kid:Kid, frame:int):void
		{
			const n:int = ++_scripts;
			const does:int = below(5);
			kid.addFrameScript(frame, function():void
				{
					trace("s" + n + " of " + kid.id + " on " + kid.currentFrame + " for " + (frame + 1));
					switch (does)
					{
						case 0:
							acts("in s" + n, 1 + below(3));
							break;
						case 1:
							own(kid);
							break;
						case 2:
							kid.stop();
							break;
					}
				});
		}

		private function own(kid:Kid):void
		{
			if (_budget-- <= 0)
			{
				return;
			}

			go(kid);
			if (chance(4))
			{
				go(kid);
			}
		}

		private function go(kid:Kid):void
		{
			const frame:int = chance(6) ? 99 : 1 + below(kid.totalFrames);
			const play:Boolean = chance(2);
			trace("  " + kid.id + " from " + kid.currentFrame + (play ? " plays " : " stops ") + frame);
			if (play)
			{
				kid.gotoAndPlay(frame);
			}
			else
			{
				kid.gotoAndStop(frame);
			}

			trace("  " + kid.id + " to " + kid.currentFrame);
		}

		// Up from `o`, by a button from a state of its: whether that meets `top`, or, for none, a kid
		// lost. Yes too where it goes round, or may meet it by a button that is being made.
		private function under(o:DisplayObject, top:DisplayObject):Boolean
		{
			for (var i:int = 0; i < 40; i++)
			{
				if (o == null)
				{
					return false;
				}

				if (top == null ? o is Kid && Kid(o).lost : o == top)
				{
					return true;
				}

				if (o.parent != null || !(o is Kid))
				{
					o = o.parent;
				}
				else if (top != null && Kid(o).knob == null && !Kid(o).loose)
				{
					return true;
				}
				else
				{
					o = Kid(o).knob;
				}
			}

			return true;
		}

		// Whether it is on the list, or off it by a script.
		private function about(o:DisplayObject):Boolean
		{
			return !under(o, null);
		}

		// Whether it is a button's state, one that is being made too: it stays one, so that no button
		// comes to be in a state of its own.
		private function isState(kid:Kid):Boolean
		{
			return kid.knob != null || (kid.parent == null && !kid.loose);
		}

		private function put(kid:Kid, into:MovieClip, at:int):void
		{
			if (isState(kid) || under(into, kid))
			{
				return;
			}

			into.addChildAt(kid, Math.min(at, into.numChildren));
			kid.lost = false;
		}

		// Something new, whose making ran scripts: these may have put in it what it is to go in.
		private function place(made:DisplayObject, at:int):void
		{
			const kid:MovieClip = any();
			const into:MovieClip = chance(2) || under(kid, made) ? this : kid;
			into.addChildAt(made, Math.min(at, into.numChildren));
		}

		private function any():Kid
		{
			// The later made more often, as they are about still.
			for (var i:int = 0; i < 10; i++)
			{
				const n:int = _kids.length;
				const kid:Kid = _kids[n - 1 - below(chance(2) ? Math.min(n, 12) : n)];
				if (about(kid))
				{
					return kid;
				}
			}

			const spare:Kid = new Leaf();
			spare.loose = true;
			addChild(spare);
			return spare;
		}

		public function acts(why:String, count:int):void
		{
			for (var i:int = 0; i < count && _budget > 0; i++)
			{
				_budget--;
				const kid:Kid = any();
				const what:int = below(20);
				trace(" " + why + ": " + what + " " + kid.id);
				try
				{
					act(kid, what);
				}
				catch (e:Error)
				{
					trace(" error " + e.errorID);
				}
			}
		}

		private function act(kid:Kid, what:int):void
		{
			switch (what)
			{
				case 0:
				case 1:
				case 2:
				case 3:
					go(kid);
					break;
				case 4:
					script(kid, kid.currentFrame - 1);
					break;
				case 5:
					script(kid, below(kid.totalFrames));
					break;
				case 6:
					kid.addFrameScript(kid.currentFrame - 1, null);
					break;
				case 7:
					kid.addFrameScript(kid.currentFrame - 1, null);
					script(kid, kid.currentFrame - 1);
					break;
				case 8:
					kid.play();
					break;
				case 9:
					kid.nextFrame();
					break;
				case 10:
					kid.prevFrame();
					break;
				case 11:
					if (kid.parent != null)
					{
						kid.parent.removeChild(kid);
						kid.lost = false;
						kid.loose = true;
					}
					break;
				case 12:
				case 13:
					put(kid, any(), int.MAX_VALUE);
					break;
				case 14:
					put(kid, this, below(numChildren));
					break;
				case 15:
				case 16:
					if (_ids < 400)
					{
						const made:Kid = this.kid();
						if (chance(3))
						{
							own(made);
						}

						if (!chance(4))
						{
							place(made, 0);
						}
					}
					break;
				case 17:
					if (_ids < 400)
					{
						const knob:Knob = new Knob();
						_knobs.push(knob);
						place(knob, int.MAX_VALUE);
					}
					break;
				case 18:
					if (_knobs.length > 0)
					{
						const old:Knob = _knobs[below(_knobs.length)];
						const up:Boolean = chance(2);
						const was:Kid = (up ? old.upState : old.overState) as Kid;
						if (!isState(kid) && about(old) && !under(old, kid))
						{
							if (was != null)
							{
								was.knob = null;
								was.lost = true;
							}

							kid.knob = old;
							if (up)
							{
								old.upState = kid;
							}
							else
							{
								old.overState = kid;
							}

							kid.lost = false;
						}
					}
					break;
				case 19:
					script(kid, kid.currentFrame - 1);
					script(kid, kid.totalFrames - 1);
					go(kid);
					break;
			}
		}

		private function enter(event:Event):void
		{
			_frame++;
			trace("frame " + _frame);
			_budget = 40;
			// Quiet frames let what plays settle.
			_quiet = _frame % 4 != 0;
			if (!_quiet)
			{
				acts("enter", 1 + below(4));
			}

			if (_kids.length > 60)
			{
				const old:Kid = _kids.shift();
				if (old.parent != null)
				{
					try
					{
						old.parent.removeChild(old);
						old.lost = false;
						old.loose = true;
					}
					catch (e:Error)
					{
						trace("not removed");
					}
				}
			}
		}

		private function constructed(event:Event):void
		{
			if (!_quiet && chance(6))
			{
				acts("constructed", 1);
			}
		}

		private function exit(event:Event):void
		{
			if (!_quiet && chance(5))
			{
				acts("exit", 1);
			}

			if (chance(6))
			{
				var s:String = "";
				for each (var kid:Kid in _kids)
				{
					if (about(kid))
					{
						s += " " + kid.id + ":" + kid.currentFrame;
					}
				}
				trace("state" + s);
			}
		}
	}
}
