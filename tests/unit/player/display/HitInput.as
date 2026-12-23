package
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.KeyboardEvent;
	import flash.events.MouseEvent;
	import flash.events.TimerEvent;
	import flash.utils.Timer;
	public class HitInput extends Sprite
	{
		private var square:Sprite = new Sprite();
		private var asking:Timer = new Timer(10, 1);
		private var silent:Timer = new Timer(10, 1);
		public function HitInput()
		{
			square.graphics.beginFill(0);
			square.graphics.drawRect(0, 0, 20, 20);
			square.graphics.endFill();
			square.x = 40;
			addChild(square);
			addEventListener(Event.ENTER_FRAME, test);
			stage.addEventListener(MouseEvent.MOUSE_MOVE, follow);
			stage.addEventListener(MouseEvent.MOUSE_UP, follow);
			stage.addEventListener(MouseEvent.CLICK, test);
			stage.addEventListener(KeyboardEvent.KEY_DOWN, follow);
			stage.addEventListener(KeyboardEvent.KEY_UP, follow);
			asking.addEventListener(TimerEvent.TIMER, follow);
			silent.addEventListener(TimerEvent.TIMER, function(e:Event):void
				{
					square.x += 5;
					test(e);
				});
		}
		/** Moves the square past its own width, and has it drawn there. */
		private function follow(event:Event):void
		{
			square.x += 30;
			Object(event).updateAfterEvent();
			// With Control held, a timer that does the same follows; with Control or Alt,
			// one that moves it by 5 and asks nothing.
			if (event is KeyboardEvent)
			{
				if (KeyboardEvent(event).ctrlKey)
				{
					asking.start();
				}

				if (KeyboardEvent(event).ctrlKey || KeyboardEvent(event).altKey)
				{
					silent.reset();
					silent.start();
				}
			}
		}
		private function test(event:Event):void
		{
			var from:int = -1;
			for (var i:int = 0; i < 400; i++)
			{
				var hit:Boolean = square.hitTestPoint(i, 10, true);
				if (hit && from < 0)
				{
					from = i;
				}

				if (!hit && from >= 0)
				{
					trace(event.type + " " + square.x + ": " + from + "-" + (i - 1));
					return;
				}
			}

			trace(event.type + " " + square.x + ": none");
		}
	}
}
