// The orders of a frame's advances and of what they place, traced as
// Flash's. Clips a script makes, of two frames, the second taking one child
// off and placing another: they advance the last made first, however they
// were added, moved, swapped or held, on the display list or not, one that
// is a state of two buttons once; and what they placed is constructed by the
// display list, as it is by then.
package
{
	import flash.display.MovieClip;

	public dynamic class Two extends MovieClip
	{
		public function Two()
		{
			super();
		}
	}
}

package
{
	import flash.display.MovieClip;

	public class Late extends MovieClip
	{
		public function Late()
		{
			super();
			// What is off the list Flash constructs in an order of no rule we found.
			if (stage && parent.name != "q")
			{
				Main.made.push(parent.name);
			}
		}
	}
}

package
{
	import flash.display.MovieClip;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.events.Event;

	public class Main extends MovieClip
	{
		public static var made:Array = [];
		private var advanced:Array = [];
		private var clips:Object = {};
		private var box:Sprite = new Sprite();
		private var frames:int = 0;

		public function Main()
		{
			super();
			for each (var name:String in "a b c d e f g h i j k l m n o q".split(" "))
			{
				clips[name] = make(name);
			}

			addChild(box);
			box.name = "box";
			// Against the order they were made in.
			addChild(clips.d);
			addChild(clips.c);
			box.addChild(clips.b);
			addChildAt(clips.a, 0);
			// One in another, older and newer, and one moved between two.
			addChild(clips.f);
			clips.f.addChild(clips.e);
			clips.f.addChild(clips.g);
			clips.e.addChild(clips.h);
			box.addChild(clips.h);
			// Taken off again, never added but held by another, a state of two buttons, and one
			// its button does not show.
			addChild(clips.i);
			removeChild(clips.i);
			clips.j.addChild(clips.k);
			addChild(new SimpleButton(clips.l, null, null, clips.l));
			addChild(new SimpleButton(clips.l, null, null, clips.l));
			addChild(new SimpleButton(null, clips.q));
			// Swapped, moved to the top and added again.
			addChild(clips.m);
			addChild(clips.n);
			addChild(clips.o);
			swapChildren(clips.m, clips.o);
			setChildIndex(clips.d, numChildren - 1);
			addChild(clips.c);
			addEventListener(Event.ENTER_FRAME, entered);
		}

		private function make(name:String):MovieClip
		{
			var clip:MovieClip = new Two();
			clip.name = name;
			clip.addEventListener(Event.REMOVED, function(e:Event):void
				{
					if (e.target.parent == clip && e.target.name == "kid")
					{
						advanced.push(name);
					}
				});
			return clip;
		}

		private function entered(e:Event):void
		{
			if (++frames > 10)
			{
				return;
			}

			trace("frame " + frames + ": advanced " + advanced.join(" ") + "; made " + made.join(" "));
			advanced = [];
			made = [];
			switch (frames)
			{
				case 4:
					swapChildren(clips.a, clips.o);
					swapChildren(box, clips.f);
					// Made last of all, and older ones held by them.
					clips.p = make("p");
					clips.p.addChild(clips.n);
					addChildAt(clips.p, 0);
					break;
				case 6:
					clips.b.stop();
					removeChild(box);
					break;
				case 8:
					addChild(box);
					clips.b.play();
					break;
			}
		}
	}
}
