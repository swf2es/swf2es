package
{
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.display.Sprite;

	// A button to show a state of many clips, and buttons made and dropped,
	// something thrown where `throwing` says.
	public class Main extends Sprite
	{
		public static var throwing:String = "";
		public static var steps:Array = [];

		public var caught:String = "";

		private const _button:SimpleButton = new SimpleButton();
		private var _state:Sprite;

		public function Main()
		{
			addChild(_button);
		}

		public static function step(at:String):void
		{
			if (at == throwing)
			{
				throw new Error(at);
			}
		}

		public function state(count:int):Array
		{
			forget();
			_state = new Sprite();
			for (var i:int = 0; i < count; i++)
			{
				_state.addChild(new Step());
			}

			return steps;
		}

		// Shows the state with each clip on its third frame.
		public function show():void
		{
			_button.upState = null;
			for (var i:int = 0; i < _state.numChildren; i++)
			{
				MovieClip(_state.getChildAt(i)).gotoAndStop(3);
			}

			_button.upState = _state;
		}

		// Makes a button and drops it, by the class `made` or, null, of a state set: the clips made for it.
		public function drop(throwing:String, made:String):Array
		{
			forget();
			caught = "";
			Main.throwing = throwing;
			try
			{
				switch (made)
				{
					case "Two":
						new Two();
						break;
					case "One":
						new One();
						break;
					default:
						const state:Sprite = new Sprite();
						state.addChild(new Step());
						state.addChild(new Step());
						new SimpleButton().upState = state;
				}
			}
			catch (e:Error)
			{
				caught = e.errorID ? "#" + e.errorID : e.message;
			}

			Main.throwing = "";
			return steps;
		}

		public function forget():void
		{
			steps = [];
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.events.Event;

	// Of three frames, sent to the last as it is made.
	public class Step extends MovieClip
	{
		public function Step()
		{
			Main.steps.push(this);
			addFrameScript(0, entered, 2, entered);
			addEventListener(Event.ADDED, added);
			gotoAndStop(3);
			if (Main.steps.length == 2)
			{
				Main.step("a constructor");
			}
		}

		private function added(e:Event):void
		{
			Main.step("a listener");
		}

		private function entered():void
		{
			if (currentFrame == 1)
			{
				Main.step("a script");
				if (Main.throwing == "the restart" && parent.numChildren > 1)
				{
					parent.removeChildAt(1);
				}
			}
		}
	}
}

package
{
	import flash.display.SimpleButton;

	// Its up state a Step alone.
	public class One extends SimpleButton
	{
		public function One()
		{
			Main.step("its constructor");
		}
	}
}

package
{
	// Its up state two Steps, its over state one.
	public class Two extends One
	{
	}
}
