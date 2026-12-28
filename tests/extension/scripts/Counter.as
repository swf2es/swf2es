package
{
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.IOErrorEvent;
	import flash.events.SecurityErrorEvent;
	import flash.net.SharedObject;
	import flash.net.SharedObjectFlushStatus;
	import flash.net.URLRequest;
	import flash.utils.clearInterval;
	import flash.utils.setInterval;

	/** As movies.ts' counter does. */
	public class Counter extends Sprite
	{
		private var had:int;
		private var said:Boolean;
		private var came:Boolean;
		private var waiting:Boolean;
		private var steps:Array;
		private var timer:uint;

		public function Counter()
		{
			const isLate:Boolean = loaderInfo.parameters.late == "true";
			steps = isLate ? [count, help, tell] : [help, count, tell];
			timer = setInterval(next, 700);
			next();
		}

		private function next():void
		{
			if (waiting)
			{
				return;
			}

			const step:Function = steps.shift();
			if (steps.length == 0)
			{
				clearInterval(timer);
			}

			step();
		}

		private function count():void
		{
			const so:SharedObject = SharedObject.getLocal("plays", "/");
			had = int(so.data.n);
			so.data.n = had + 1;
			said = so.flush() == SharedObjectFlushStatus.FLUSHED;
		}

		private function help():void
		{
			const child:String = loaderInfo.parameters.child;
			if (child)
			{
				const loader:Loader = new Loader();
				loader.contentLoaderInfo.addEventListener(Event.INIT, function(event:Event):void
					{
						came = true;
						waiting = false;
					});
				loader.contentLoaderInfo.addEventListener(IOErrorEvent.IO_ERROR, failed);
				loader.contentLoaderInfo.addEventListener(SecurityErrorEvent.SECURITY_ERROR, failed);
				waiting = true;
				loader.load(new URLRequest(child));
			}
		}

		private function failed(event:Event):void
		{
			waiting = false;
		}

		private function tell():void
		{
			const again:SharedObject = SharedObject.getLocal("plays", "/");
			new Loader().load(new URLRequest("child.swf?" + [had, said, again.data.n, came]));
		}
	}
}
