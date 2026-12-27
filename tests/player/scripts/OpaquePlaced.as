package
{
	import flash.display.*;
	import flash.events.Event;

	/** Opaque backgrounds the timeline gives, as played, looped and as a goto back leaves them. */
	public dynamic class OpaquePlaced extends MovieClip
	{
		private var count:int = 1;

		public function OpaquePlaced()
		{
			dump();
			addEventListener(Event.ENTER_FRAME, next);
		}

		private function dump():void
		{
			var values:Array = [];
			for (var i:int = 0; i < numChildren; i++)
			{
				var o:DisplayObject = getChildAt(i);
				values.push(o.name + ":" + (o.opaqueBackground === null ? "none" : o.opaqueBackground.toString(16)));
			}

			trace(currentFrame, values.join(" "));
		}

		private function next(event:Event):void
		{
			// Looped, children are still to be made at ENTER_FRAME.
			if (currentFrame > 1)
			{
				dump();
			}

			if (++count == 6)
			{
				removeEventListener(Event.ENTER_FRAME, next);
				gotoAndStop(2);
				dump();
			}
		}
	}
}
