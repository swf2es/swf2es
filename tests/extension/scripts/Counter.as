package
{
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.net.SharedObject;
	import flash.net.SharedObjectFlushStatus;
	import flash.net.URLRequest;
	import flash.utils.setTimeout;

	/** As movies.ts' counter does. */
	public class Counter extends Sprite
	{
		public function Counter()
		{
			const helper:String = loaderInfo.parameters.child;
			if (helper)
			{
				new Loader().load(new URLRequest(helper));
			}

			setTimeout(count, 1000);
		}

		private function count():void
		{
			const so:SharedObject = SharedObject.getLocal("plays");
			const had:int = int(so.data.n);
			so.data.n = had + 1;
			const said:Boolean = so.flush() == SharedObjectFlushStatus.FLUSHED;
			const again:SharedObject = SharedObject.getLocal("plays");
			new Loader().load(new URLRequest("child.swf?" + [had, said, again.data.n]));
		}
	}
}
