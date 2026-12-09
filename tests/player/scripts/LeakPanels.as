// leak.ts's weak and strong panel modes: as a game's menus do, every other
// frame a panel, a Sprite of shapes holding a quarter of a megabyte, is put on
// the stage, the oldest of three taken off and forgotten. Each panel
// listens for ENTER_FRAME and MOUSE_WHEEL with methods of its own and never
// stops listening: weakly with `mode` weak, which holds nothing, so that
// the panels let go of are collected, as Flash collects them; strongly
// with `mode` strong, which holds each panel through the frame's
// broadcast, ticking on, as Flash holds it. A line traced a panel.
package
{
	import flash.display.Sprite;
	import flash.events.Event;

	public class LeakPanels extends Sprite
	{
		private var _panels:Array = [];
		private var _frame:int = 0;
		private var _made:int = 0;
		private var _weak:Boolean;

		public function LeakPanels()
		{
			_weak = String(loaderInfo.parameters.mode) == "weak";
			addEventListener(Event.ENTER_FRAME, onFrame);
		}

		private function onFrame(e:Event):void
		{
			_frame++;
			if (_frame % 2 != 0)
			{
				return;
			}

			const panel:LeakPanel = new LeakPanel(_made, _weak);
			addChild(panel);
			_panels.push(panel);
			if (_panels.length > 3)
			{
				removeChild(_panels.shift());
			}

			_made++;
			trace("panel " + _made);
		}
	}
}

import flash.display.Shape;
import flash.display.Sprite;
import flash.events.Event;
import flash.events.MouseEvent;

class LeakPanel extends Sprite
{
	public var ticks:int = 0;
	private var _junk:Array = [];

	public function LeakPanel(n:int, weak:Boolean)
	{
		// Numbers on the JS heap, which leak.ts measures, unlike a ByteArray's bytes.
		for (var k:int = 0; k < 32 * 1024; k++)
		{
			_junk.push(n + k * 0.5);
		}

		for (var i:int = 0; i < 40; i++)
		{
			var s:Shape = new Shape();
			s.graphics.beginFill(0x334455 + i * 0x010203);
			s.graphics.drawRect(i * 2, i, 10, 10);
			addChild(s);
		}

		addEventListener(Event.ENTER_FRAME, tick, false, 0, weak);
		addEventListener(MouseEvent.MOUSE_WHEEL, wheel, false, 0, weak);
	}

	private function tick(e:Event):void
	{
		ticks++;
	}

	private function wheel(e:MouseEvent):void
	{
		ticks--;
	}
}
