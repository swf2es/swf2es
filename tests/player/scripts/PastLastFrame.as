package
{
	import flash.display.MovieClip;

	// A clip with a script on every frame, and past its last, that does as
	// it is made what Main left for it.
	public dynamic class Kid extends MovieClip
	{
		public function Kid()
		{
			super();
			Main.kids.push(this);
			for (var i:int = 0; i < 5; i++)
			{
				script(i);
			}

			if (Main.act != null)
			{
				Main.act(this);
				trace("  made " + Main.state(this));
			}
		}

		private function script(i:int):void
		{
			const clip:MovieClip = this;
			addFrameScript(i, function():void
				{
					trace("  script " + (i + 1) + " of " + Main.state(clip));
				});
		}
	}
}
package
{
	public dynamic class Ended extends Kid
	{
	}
}
package
{
	public dynamic class Trailing extends Kid
	{
	}
}
package
{
	public dynamic class Labelled extends Kid
	{
	}
}
package
{
	public dynamic class One extends Kid
	{
	}
}
package
{
	public dynamic class None extends Kid
	{
	}
}
package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// What a goto past a clip's last frame does, with tags after its last
	// ShowFrame or without: they are shown, and the clip is still on that
	// frame, whose script runs only where one was due already. One of no
	// ShowFrame is on no frame, and runs none.
	public dynamic class Main extends MovieClip
	{
		public static var kids:Array = [];
		public static var act:Function = null;
		private var _step:int = 0;

		public function Main()
		{
			super();
			stop();
			act = function(clip:MovieClip):void
				{
					clip.gotoAndStop(9);
				};
			trace("sent past as they are made");
			gotoAndStop(2);
			act = null;
			addEventListener(Event.ENTER_FRAME, step);
		}

		public static function state(clip:MovieClip):String
		{
			return clip.toString().replace("[object ", "").replace("]", "") + " on " + clip.currentFrame + ", " + clip.currentLabel + ", " + clip.numChildren + " in it";
		}

		private function each(what:String, act:Function):void
		{
			trace(what);
			for (var i:int = 0; i < kids.length; i++)
			{
				act(kids[i]);
				trace("  " + state(kids[i]));
			}
		}

		private function next(clip:MovieClip):void
		{
			clip.nextFrame();
		}

		private function previous(clip:MovieClip):void
		{
			clip.prevFrame();
		}

		private function last(clip:MovieClip):void
		{
			clip.gotoAndStop(3);
		}

		private function first(clip:MovieClip):void
		{
			clip.gotoAndStop(1);
		}

		private function step(event:Event):void
		{
			switch (++_step)
			{
				case 2:
					each("the next, from past", next);
					each("the last, from past", last);
					break;
				case 4:
					each("the one before, from past", previous);
					each("the last", last);
					each("the next, from the last", next);
					each("the one before", previous);
					break;
				case 6:
					each("the first", first);
					break;
				case 8:
					each("past, from the first", function(clip:MovieClip):void
						{
							clip.gotoAndStop(4);
						});
					break;
				case 10:
					each("new scripts", function(clip:MovieClip):void
						{
							clip.addFrameScript(0, null, 2, function():void
								{
									trace("  new script of " + state(clip));
								}, 3, function():void
								{
									trace("  new script past the last of " + state(clip));
								});
						});
					break;
				case 12:
					each("playing", function(clip:MovieClip):void
						{
							clip.play();
						});
					break;
				case 14:
					each("a frame on", function(clip:MovieClip):void
						{
							clip.gotoAndStop(9);
						});
					break;
				case 16:
					each("the label past the last", function(clip:MovieClip):void
						{
							clip.gotoAndStop(2);
							try
							{
								clip.gotoAndStop("past");
							}
							catch (e:ArgumentError)
							{
								trace("  no label past");
							}
						});
					break;
				case 17:
					removeEventListener(Event.ENTER_FRAME, step);
					break;
			}
		}
	}
}
