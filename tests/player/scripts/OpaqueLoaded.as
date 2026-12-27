package
{
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.system.LoaderContext;

	/** Loads LoadedOpaque's SWF, of a version that gives no opaque backgrounds as a root. */
	public class OpaqueLoaded extends Sprite
	{
		public function OpaqueLoaded()
		{
			var loader:Loader = new Loader();
			loader.contentLoaderInfo.addEventListener(Event.INIT, loaded);
			var context:LoaderContext = new LoaderContext();
			context.allowCodeImport = true;
			loader.loadBytes(new LoadedOpaque(), context);
			addChild(loader);
		}

		private function loaded(event:Event):void
		{
			var content:* = event.target.content;
			trace(event.target.swfVersion, content.getChildAt(0).opaqueBackground);
		}
	}
}
