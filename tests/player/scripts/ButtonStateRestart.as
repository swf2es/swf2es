package
{
	import flash.display.DisplayObject;
	import flash.display.DisplayObjectContainer;
	import flash.display.MovieClip;
	import flash.display.Shape;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.events.Event;

	// A button sends each clip of a state it shows to the first frame, playing,
	// as gotoAndPlay(1) does: a parent before its children, each with a goto's
	// own frame after version 9. Each clip is shown as its frame, its clips' in
	// brackets, a button's up state in angles.
	public class Main extends MovieClip
	{
		public var placed:SimpleButton;

		private static var _shown:DisplayObject;
		private static var _telling:Boolean = false;

		private var _button:SimpleButton;
		private var _late:Function;
		private var _ended:int = 0;
		private var _playing:Array = [];

		public function Main()
		{
			addEventListener(Event.FRAME_CONSTRUCTED, phase);
			addEventListener(Event.EXIT_FRAME, phase);
			addEventListener(Event.ENTER_FRAME, enter);
			addFrameScript(1, frame2);
		}

		public static function tell(what:String):void
		{
			if (_telling)
			{
				trace("    " + what + ": " + tree(_shown));
			}
		}

		private static function tree(o:DisplayObject):String
		{
			if (o == null)
			{
				return "null";
			}

			if (o is SimpleButton)
			{
				return "<" + tree(SimpleButton(o).upState) + ">";
			}

			const kids:Array = [];
			const holder:DisplayObjectContainer = o as DisplayObjectContainer;
			for (var i:int = 0; i < holder.numChildren; i++)
			{
				if (!(holder.getChildAt(i) is Shape))
				{
					kids.push(tree(holder.getChildAt(i)));
				}
			}

			return o.name + (o is MovieClip ? " " + MovieClip(o).currentFrame : "") + (kids.length ? "[" + kids.join(", ") + "]" : "");
		}

		private function phase(e:Event):void
		{
			tell(e.type);
			if (_late != null && e.type == Event.EXIT_FRAME && ++_ended == 2)
			{
				const change:Function = _late;
				_late = null;
				change();
			}
		}

		private function clip(name:String, frame:int, ...children):Clip
		{
			const made:Clip = new Clip();
			made.name = name;
			made.gotoAndStop(frame);
			for (var i:int = 0; i < children.length; i++)
			{
				made.addChild(children[i]);
			}

			return made;
		}

		private function layer(...children):Sprite
		{
			const made:Sprite = new Sprite();
			made.name = "layer";
			for (var i:int = 0; i < children.length; i++)
			{
				made.addChild(children[i]);
			}

			return made;
		}

		private function show(what:String, on:SimpleButton, state:DisplayObject, property:String = "upState"):void
		{
			trace("  " + what);
			_shown = state;
			_telling = true;
			try
			{
				on[property] = state;
			}
			catch (e:Error)
			{
				trace("    " + e.name + " " + e.errorID);
			}

			_telling = false;
			_late = null;
			trace("    then " + tree(state));
		}

		private function frame2():void
		{
			stop();
			_button = new SimpleButton();
			addChild(_button);

			trace("shown");
			show("nested", _button, clip("a", 3, clip("b", 4, clip("c", 5)), layer(clip("d", 2))));
			show("another button in it", _button, layer(new SimpleButton(clip("inner", 3)), clip("d", 4)));
			MovieClip(SimpleButton(layerOf().getChildAt(0)).upState).gotoAndStop(3);
			show("that again", _button, _button.upState);
			show("on its first frame", _button, clip("a", 1));
			show("a state not shown", _button, clip("over", 3), "overState");
			const both:Clip = clip("both", 1);
			_button.upState = both;
			both.gotoAndStop(4);
			show("the one shown as another state too", _button, both, "overState");
			show("and as it is", _button, both);
			const off:SimpleButton = new SimpleButton();
			show("off the display list", off, clip("a", 3));
			MovieClip(off.upState).gotoAndStop(3);
			addChild(off);
			trace("  the button added: " + tree(off.upState));
			const up:Clip = clip("up", 3);
			const over:Clip = clip("over", 3);
			trace("  a button made: " + tree(new SimpleButton(up, over).upState) + ", " + tree(over));

			trace("scripts");
			const stops:Clip = clip("stops", 4);
			stops.addFrameScript(0, function():void
				{
					tell("stops");
					stops.stop();
				});
			show("one that stops it", _button, stops);
			const goes:Clip = clip("goes", 4);
			goes.addFrameScript(0, function():void
				{
					tell("goes");
					goes.gotoAndStop(3);
				});
			show("one that sends it on", _button, goes);
			show("again", _button, goes);
			const sets:Clip = clip("sets", 1);
			sets.addFrameScript(1, function():void
				{
					sets.gotoAndStop(4);
					_button.upState = null;
					_button.upState = sets;
					tell("its state set");
				});
			_button.upState = sets;
			trace("  its own that sets the state");
			_shown = sets;
			_telling = true;
			sets.gotoAndStop(2);
			_telling = false;
			trace("    then " + tree(sets));

			trace("changed after the second clip's frame");
			change("a later one taken off", function(on:Sprite):void
				{
					on.removeChildAt(2);
				});
			change("an earlier one taken off", function(on:Sprite):void
				{
					on.removeChildAt(0);
				});
			change("one put first", function(on:Sprite):void
				{
					on.addChildAt(new Named("new"), 0);
				});
			change("one put last", function(on:Sprite):void
				{
					on.addChild(new Named("new"));
				});
			change("one put in a later one", function(on:Sprite):void
				{
					Sprite(on.getChildAt(2)).addChild(new Named("new"));
				});
			change("no state shown", function(on:Sprite):void
				{
					_button.upState = null;
				});

			trace("made by a script, its up state sent on as it is added");
			new SentButton();
			trace("made by a script, one of its up state's three sending the others on");
			new RowButton();

			_ended = 0;
			trace("on");
		}

		private function layerOf():Sprite
		{
			return Sprite(_button.upState);
		}

		// Shows three clips, and has `late` done to their layer as the second's goto ends.
		private function change(what:String, late:Function):void
		{
			const on:Sprite = layer(clip("a", 3), clip("b", 3), clip("c", 3));
			_ended = 0;
			_late = function():void
			{
				late(on);
			};
			show(what, _button, on);
		}

		private function enter(e:Event):void
		{
			if (!_button || _ended == 12)
			{
				return;
			}

			// How they play on, beside a clip sent there by gotoAndPlay(1).
			if (_playing.length == 0)
			{
				const sent:Clip = clip("sent", 1);
				addChild(sent);
				_playing.push(sent, clip("state", 1, clip("kid", 1)), clip("made", 1), clip("over", 1));
				_playing.push(new SimpleButton(_playing[2], _playing[3]));
				trace("  placed: up " + MovieClip(placed.upState).currentFrame + ", over " + MovieClip(placed.overState).currentFrame);
			}

			_ended++;
			trace("  " + tree(_playing[0]) + ", " + tree(_playing[1]) + ", " + tree(_playing[2]) + ", " + tree(_playing[3]));
			if (_ended == 5 || _ended == 9)
			{
				trace("  sent and shown");
				_playing[0].gotoAndPlay(1);
				_button.upState = null;
				_button.upState = _playing[1];
			}
		}
	}
}

package
{
	import flash.display.MovieClip;

	// Of nine frames.
	public class Clip extends MovieClip
	{
		public function Clip()
		{
			addFrameScript(0, entered, 1, entered, 2, entered, 3, entered);
		}

		private function entered():void
		{
			Main.tell("script of " + name);
		}
	}
}

package
{
	// One yet to be sent, on its third frame.
	public class Named extends Clip
	{
		public function Named(name:String)
		{
			this.name = name;
			gotoAndStop(3);
		}
	}
}

package
{
	import flash.display.MovieClip;

	// Sends itself on as it is made, and says so for its first frame out.
	public class Goer extends MovieClip
	{
		private var _said:int = 0;

		public function Goer()
		{
			addFrameScript(0, first, 2, third);
			trace("  Goer made");
			gotoAndStop(3);
			trace("  Goer sent");
		}

		private function first():void
		{
			said("1");
		}

		private function third():void
		{
			said("3");
		}

		private function said(frame:String):void
		{
			if (++_said < 3)
			{
				trace("  Goer, frame " + frame);
			}
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// Sends itself on as its button takes it, and says so for its first frame out.
	public class Sent extends MovieClip
	{
		private var _said:int = 0;

		public function Sent()
		{
			addFrameScript(0, first, 2, third);
			addEventListener(Event.ADDED, added);
		}

		private function added(e:Event):void
		{
			removeEventListener(Event.ADDED, added);
			trace("  Sent added, on frame " + currentFrame);
			gotoAndStop(3);
			trace("  Sent sent, on frame " + currentFrame);
		}

		private function first():void
		{
			said("1");
		}

		private function third():void
		{
			said("3");
		}

		private function said(frame:String):void
		{
			if (++_said < 3)
			{
				trace("  Sent, frame " + frame);
			}
		}
	}
}

package
{
	import flash.display.SimpleButton;

	// Its up state a Sent alone.
	public class SentButton extends SimpleButton
	{
		public function SentButton()
		{
			trace("  SentButton made");
		}
	}
}

package
{
	import flash.display.MovieClip;

	// One of three, sent on as it is made: back on its first frame, the second
	// sends the others on, whose scripts run inside its own.
	public class Row extends MovieClip
	{
		private static var _made:int = 0;

		private const _index:int = _made++;
		private var _sent:Boolean = false;

		public function Row()
		{
			addFrameScript(0, first, 2, entered, 3, entered);
			gotoAndStop(3);
		}

		private function first():void
		{
			stop();
			entered();
			if (_index == 1 && !_sent)
			{
				_sent = true;
				Row(parent.getChildAt(0)).gotoAndStop(4);
				trace("  Row 0 sent");
				Row(parent.getChildAt(2)).gotoAndStop(4);
				trace("  Row 2 sent");
			}
		}

		private function entered():void
		{
			trace("  Row " + _index + ", frame " + currentFrame);
		}
	}
}

package
{
	import flash.display.SimpleButton;

	// Its up state three Rows.
	public class RowButton extends SimpleButton
	{
		public function RowButton()
		{
			trace("  RowButton made");
		}
	}
}
