package
{
	import flash.display.DisplayObject;
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.UncaughtErrorEvent;

	// The frames a button's state has run for its clips: how many, none for
	// those of a button in it, and what a listener changes between two of
	// them. And what a listener may not do as a state goes, change it.
	public class Main extends MovieClip
	{
		private var _constructed:int = 0;
		private var _ended:int = 0;
		private var _counting:Boolean = false;

		public function Main()
		{
			loaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR, uncaught);
			addEventListener(Event.FRAME_CONSTRUCTED, count);
			addEventListener(Event.EXIT_FRAME, count);
			addFrameScript(0, frame1, 1, frame2);
		}

		private function uncaught(e:UncaughtErrorEvent):void
		{
			e.preventDefault();
			trace("  uncaught " + e.error.name + " " + (e.error.errorID || e.error.message));
		}

		private function count(e:Event):void
		{
			if (_counting && e.type == Event.FRAME_CONSTRUCTED)
			{
				_constructed++;
			}
			else if (_counting)
			{
				_ended++;
			}
		}

		private function clip(name:String, ...children):MovieClip
		{
			const made:MovieClip = new MovieClip();
			made.name = name;
			for (var i:int = 0; i < children.length; i++)
			{
				made.addChild(children[i]);
			}

			return made;
		}

		private function scripted(name:String):MovieClip
		{
			const made:MovieClip = new Clip();
			made.name = name;
			made.addFrameScript(0, says(name), 1, says(name + ", frame 2"));
			return made;
		}

		private function says(what:String):Function
		{
			return function():void
			{
				if (_counting)
				{
					trace("    script of " + what);
				}
			};
		}

		private function button(up:DisplayObject):SimpleButton
		{
			const made:SimpleButton = new SimpleButton(up);
			addChild(made);
			return made;
		}

		private function show(what:String, on:SimpleButton, state:DisplayObject):void
		{
			trace("  " + what);
			_constructed = 0;
			_ended = 0;
			_counting = true;
			on.upState = state;
			_counting = false;
			trace("    " + _constructed + " constructed, " + _ended + " ended");
		}

		private function frame1():void
		{
			trace("nested");
			const outer:SimpleButton = button(null);
			const inner:SimpleButton = new SimpleButton(clip("up", clip("kid")), clip("over"));
			show("a button", outer, inner);
			show("a clip that holds it", outer, clip("a", inner));
			const layer:Sprite = new Sprite();
			layer.addChild(clip("b"));
			layer.addChild(inner);
			layer.addChild(clip("c"));
			show("a Sprite of it and two clips", outer, layer);

			trace("between");
			between(Event.EXIT_FRAME, "a script", script);
			between(Event.FRAME_CONSTRUCTED, "a script", script);
			between(Event.EXIT_FRAME, "a script again", again);
			between(Event.EXIT_FRAME, "a goto", sent);
			between(Event.FRAME_CONSTRUCTED, "a goto", sent);
			between(Event.EXIT_FRAME, "a clip", child);
			between(Event.FRAME_CONSTRUCTED, "a clip", child);
			between(Event.EXIT_FRAME, "a clip off the list", loose);
			between(Event.EXIT_FRAME, "a script on this one", own);
			between(Event.EXIT_FRAME, "another state", state);
		}

		// Has `change` done to a state of four clips after its second frame's `type`.
		private function between(type:String, what:String, change:Function):void
		{
			const on:SimpleButton = button(null);
			const shown:MovieClip = clip("shown", scripted("first"), new Clip(), clip("third"));
			var times:int = 0;
			const heard:Function = function(e:Event):void
			{
				trace("    " + e.type);
				if (++times == 2)
				{
					change(on, shown);
				}
			};
			addEventListener(type, heard);
			show(what + " at " + type, on, shown);
			removeEventListener(type, heard);
		}

		private function script(on:SimpleButton, shown:MovieClip):void
		{
			MovieClip(shown.getChildAt(1)).addFrameScript(0, says("second"));
		}

		private function again(on:SimpleButton, shown:MovieClip):void
		{
			MovieClip(shown.getChildAt(0)).addFrameScript(0, says("first again"));
		}

		private function sent(on:SimpleButton, shown:MovieClip):void
		{
			MovieClip(shown.getChildAt(0)).gotoAndStop(2);
		}

		private function child(on:SimpleButton, shown:MovieClip):void
		{
			shown.addChild(scripted("fourth"));
		}

		private function loose(on:SimpleButton, shown:MovieClip):void
		{
			scripted("loose");
		}

		private function own(on:SimpleButton, shown:MovieClip):void
		{
			addFrameScript(0, says("the root"));
		}

		private function state(on:SimpleButton, shown:MovieClip):void
		{
			on.overState = scripted("over");
		}

		private function frame2():void
		{
			stop();
			trace("going");
			going("sets none", Event.REMOVED_FROM_STAGE, function(on:SimpleButton):void
				{
					on.upState = null;
				});
			going("sets another", Event.REMOVED, function(on:SimpleButton):void
				{
					on.upState = clip("other");
				});
			going("takes the button off", Event.REMOVED_FROM_STAGE, function(on:SimpleButton):void
				{
					if (on.parent)
					{
						on.parent.removeChild(on);
					}
				});

			const off:SimpleButton = button(clip("old"));
			listen(off, Event.REMOVED_FROM_STAGE, function(on:SimpleButton):void
				{
					on.upState = null;
				});
			trace("  the button goes, its state's listener sets none");
			removeChild(off);
			trace("    up " + (off.upState ? off.upState.name : null) + ", in " + off.parent);
		}

		private function listen(on:SimpleButton, type:String, change:Function):void
		{
			var times:int = 0;
			on.upState.addEventListener(type, function(e:Event):void
				{
					trace("    heard " + e.type);
					if (++times < 6)
					{
						change(on);
					}
				});
		}

		private function going(what:String, type:String, change:Function):void
		{
			const on:SimpleButton = button(clip("old"));
			listen(on, type, change);
			trace("  a state set, the old one's " + type + " listener " + what);
			on.upState = clip("new");
			trace("    up " + (on.upState ? on.upState.name + (on.upState.stage ? " shown" : "") : null) + ", in " + (on.parent ? "the root" : null));
		}
	}
}

package
{
	import flash.display.MovieClip;

	// Of three frames.
	public class Clip extends MovieClip
	{
	}
}
