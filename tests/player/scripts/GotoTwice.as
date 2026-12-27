package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// Several gotos in one frame script, before version 10: of those a
	// clip's own script asks for the last alone happens, once it returned,
	// and has its frame's script run once; another clip's happen at once,
	// and each has it run.
	public dynamic class Main extends MovieClip
	{
		private var _step:int = 0;
		private var _acts:Array;

		public function Main()
		{
			super();
			const a:MovieClip = this.a;
			const b:MovieClip = this.b;
			_acts = [
				"own, twice", function():void
				{
					a.gotoAndStop(2);
					a.gotoAndStop(2);
				},
				"own, to and fro", function():void
				{
					a.gotoAndStop(3);
					a.gotoAndStop(2);
					a.gotoAndStop(3);
				},
				"own, and back to its frame", function():void
				{
					a.gotoAndStop(2);
					a.gotoAndStop(1);
				},
				"own, and past the last", function():void
				{
					a.gotoAndStop(2);
					a.gotoAndStop(9);
				},
				"own, then the other's", function():void
				{
					a.gotoAndStop(2);
					b.gotoAndStop(2);
				},
				"the other's, to and fro", function():void
				{
					b.gotoAndStop(2);
					b.gotoAndStop(3);
					b.gotoAndStop(2);
				}];
			register(a);
			register(b);
			addEventListener(Event.ENTER_FRAME, step);
		}

		private function register(clip:MovieClip):void
		{
			clip.stop();
			for (var i:int = 0; i < 3; i++)
			{
				script(clip, i);
			}
		}

		private function script(clip:MovieClip, i:int):void
		{
			clip.addFrameScript(i, function():void
				{
					trace("  script " + (i + 1) + " of " + clip.name + " on " + clip.currentFrame);
				});
		}

		private function step(event:Event):void
		{
			const turn:int = _step++;
			const at:int = int(turn / 3) * 2;
			if (at >= _acts.length)
			{
				return;
			}

			switch (turn % 3)
			{
				case 0:
					this.a.gotoAndStop(3);
					this.b.gotoAndStop(1);
					break;
				case 1:
					trace(_acts[at]);
					this.a.addFrameScript(0, function():void
						{
							trace("  asks");
							_acts[at + 1]();
							trace("  asked");
						});
					this.a.gotoAndStop(1);
					break;
				case 2:
					trace("  a on " + this.a.currentFrame + ", b on " + this.b.currentFrame);
					break;
			}
		}
	}
}
