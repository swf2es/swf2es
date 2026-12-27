package
{
	import flash.display.MovieClip;

	// A clip of five frames that traces each frame's script, and does once
	// what Main left for it.
	public dynamic class Traced extends MovieClip
	{
		public static var acts:Object = {};
		private static var depth:int = 0;

		public function Traced()
		{
			super();
			addFrameScript(0, script, 1, script, 2, script, 3, script, 4, script);
		}

		private function script():void
		{
			const key:String = name + currentFrame;
			const indent:String = "    ".substr(0, depth++ * 2);
			trace(indent + key + " runs");
			const act:Function = acts[key];
			delete acts[key];
			if (act != null)
			{
				act();
			}

			depth--;
			trace(indent + key + " returns, " + name + " on " + currentFrame);
		}
	}
}
package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// A goto asked for as the clip's own script runs, by a script of
	// another clip its goto ran, waits for that script to return.
	public dynamic class Main extends MovieClip
	{
		private var _step:int = 0;

		public function Main()
		{
			super();
			this.a.stop();
			this.b.stop();
			addEventListener(Event.ENTER_FRAME, step);
		}

		private function step(event:Event):void
		{
			const a:MovieClip = this.a;
			const b:MovieClip = this.b;
			switch (++_step)
			{
				case 1:
					trace("each sends the other");
					Traced.acts = {
							a2: function():void
							{
								a.gotoAndStop(3);
								b.gotoAndStop(3);
								told();
							},
							b3: function():void
							{
								b.gotoAndStop(2);
								a.gotoAndStop(5);
								told();
							}
						};
					break;
				case 3:
					trace("sent to play, and stopped");
					Traced.acts = {
							a2: function():void
							{
								b.gotoAndStop(3);
								told();
							},
							b3: function():void
							{
								a.gotoAndPlay(4);
								a.stop();
								told();
							}
						};
					break;
				case 5:
					trace("by a child");
					Traced.acts = {
							a2: function():void
							{
								a.inside.gotoAndStop(3);
								told();
							},
							inside3: function():void
							{
								a.gotoAndStop(5);
								told();
							}
						};
					break;
				case 7:
					trace("nextFrame and prevFrame");
					Traced.acts = {
							a2: function():void
							{
								b.gotoAndStop(3);
								b.gotoAndStop(4);
								told();
							},
							b3: function():void
							{
								a.nextFrame();
								a.nextFrame();
								told();
							},
							b4: function():void
							{
								a.prevFrame();
							}
						};
					break;
				case 2:
				case 4:
				case 6:
				case 8:
					a.gotoAndStop(1);
					b.gotoAndStop(1);
					return;
				default:
					return;
			}

			a.gotoAndStop(2);
			told();
		}

		private function told():void
		{
			trace("  told: a on " + this.a.currentFrame + ", b on " + this.b.currentFrame + ", inside " + (this.a.inside != null));
		}
	}
}
