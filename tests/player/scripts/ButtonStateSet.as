package
{
	import flash.display.DisplayObject;
	import flash.display.DisplayObjectContainer;
	import flash.display.MovieClip;
	import flash.display.Shape;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.utils.getQualifiedClassName;

	// What a script that sets a button's states has them hear: the one the
	// button shows goes and comes as a child does, and each clip in it has a
	// frame run at once; the others change unheard.
	public class Main extends MovieClip
	{
		private static const HEARD:Array = ["added", "addedToStage", "removed", "removedFromStage"];

		private var _button:SimpleButton;

		public function Main()
		{
			watch(this);
			addEventListener(Event.FRAME_CONSTRUCTED, phase);
			addEventListener(Event.EXIT_FRAME, phase);
			addFrameScript(0, frame1);
		}

		private static function named(o:Object):String
		{
			if (o == null)
			{
				return "null";
			}

			return getQualifiedClassName(o).replace("flash.display::", "") + " " + o.name;
		}

		private function heard(e:Event):void
		{
			const target:DisplayObject = DisplayObject(e.target);
			const of:String = e.target == e.currentTarget ? "" : " of " + named(target);
			const where:String = ", in " + named(target.parent) + (target.stage ? ", on stage" : ", off stage");
			trace("  " + named(e.currentTarget) + ": " + e.type + of + where + (_button ? ", up " + named(_button.upState) : ""));
		}

		private function phase(e:Event):void
		{
			trace("  Main: " + e.type);
		}

		private function watch(d:DisplayObject):void
		{
			for (var i:int = 0; i < HEARD.length; i++)
			{
				d.addEventListener(HEARD[i], heard);
			}
		}

		private function clip(name:String, ...children):MovieClip
		{
			const made:MovieClip = new MovieClip();
			fill(made, name, children);
			return made;
		}

		private function sprite(name:String, ...children):Sprite
		{
			const made:Sprite = new Sprite();
			fill(made, name, children);
			return made;
		}

		private function fill(made:DisplayObjectContainer, name:String, children:Array):void
		{
			made.name = name;
			for (var i:int = 0; i < children.length; i++)
			{
				made.addChild(children[i]);
			}

			watch(made);
		}

		private function frame1():void
		{
			stop();
			const a:MovieClip = clip("a");
			const b:MovieClip = clip("b");
			const over:MovieClip = clip("over");
			const plain:Sprite = sprite("plain");
			const deep:Sprite = sprite("deep", clip("deep1", clip("deep2")), clip("deep3"), sprite("deep4"));
			const there:MovieClip = clip("there");
			const holder:MovieClip = clip("holder", there);
			const shape:Shape = new Shape();
			shape.name = "shape";
			addChild(holder);
			trace("-- off stage");
			_button = new SimpleButton();
			_button.name = "button";
			watch(_button);
			trace("over");
			_button.overState = over;
			trace("up: a");
			_button.upState = a;
			trace("up: a again");
			_button.upState = a;
			trace("up: a Sprite");
			_button.upState = plain;
			trace("up: a");
			_button.upState = a;
			trace("-- on stage");
			addChild(_button);
			trace("down, hit");
			_button.downState = clip("down");
			_button.hitTestState = clip("hit");
			trace("up: b");
			_button.upState = b;
			trace("up: b again");
			_button.upState = b;
			trace("up: three clips, two Sprites");
			_button.upState = deep;
			trace("up: the over state");
			_button.upState = over;
			trace("over: null");
			_button.overState = null;
			trace("up: null");
			_button.upState = null;
			trace("up: a Shape");
			_button.upState = shape;
			trace("up: a child of another");
			_button.upState = there;
			trace("down: the up state, then a child of the stage's");
			_button.downState = there;
			_button.downState = holder;
			trace("the up state added elsewhere");
			addChild(there);
			trace(named(_button.upState) + ", in " + named(there.parent));
			trace("the button taken off and put back");
			removeChild(_button);
			addChild(_button);
			trace("-- from its constructor");
			_button = null;
			trace("four states");
			_button = new SimpleButton(clip("up1"), clip("over1"), clip("down1"), clip("hit1"));
			trace("one");
			_button = new Sub(clip("up2", clip("up3")));
			trace("-- done");
			removeEventListener(Event.FRAME_CONSTRUCTED, phase);
			removeEventListener(Event.EXIT_FRAME, phase);
		}
	}
}

package
{
	import flash.display.DisplayObject;
	import flash.display.SimpleButton;

	public class Sub extends SimpleButton
	{
		public function Sub(up:DisplayObject)
		{
			trace("  Sub before super");
			super(up);
			trace("  Sub after super");
		}
	}
}
