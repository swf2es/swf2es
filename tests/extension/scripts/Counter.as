package
{
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.net.SharedObject;
	import flash.net.SharedObjectFlushStatus;
	import flash.net.URLRequest;
	import flash.utils.setTimeout;

	/** As movies.ts' counter does. */
	public class Counter extends Sprite
	{
		private var had:int;
		private var said:Boolean;
		private var came:Boolean;

		public function Counter()
		{
			const isLate:Boolean = loaderInfo.parameters.late == "true";
			(isLate ? count : help)();
			setTimeout(isLate ? help : count, 700);
			setTimeout(tell, 1400);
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
					});
				loader.load(new URLRequest(child));
			}
		}

		private function tell():void
		{
			const again:SharedObject = SharedObject.getLocal("plays", "/");
			new Loader().load(new URLRequest("child.swf?" + [had, said, again.data.n, came]));
		}
	}
}
