// What Security.disableAVM1Loading does to a Loader's loads from bytes: an
// AVM1 SWF, as its first tag tells it, is refused in the call, between the
// two PROGRESSes, and nothing else is, neither another's load nor a movie
// that plays. Their bytes are DefineBinaryData that tests/player/cases.ts
// binds to the ByteArray classes named here.
package
{
	import flash.display.Loader;
	import flash.display.LoaderInfo;
	import flash.display.MovieClip;
	import flash.events.Event;
	import flash.events.ProgressEvent;
	import flash.system.ApplicationDomain;
	import flash.system.LoaderContext;
	import flash.system.Security;
	import flash.utils.ByteArray;
	import flash.utils.getQualifiedClassName;

	public class Main extends MovieClip
	{
		private var frame:int = 1;
		private var playing:Loader = new Loader();
		private var refused:Loader = new Loader();
		private var kept:Array = [];

		public function Main()
		{
			trace("by default", Security.disableAVM1Loading);
			watch(playing, "playing");
			watch(refused, "refused");
			addEventListener(Event.ENTER_FRAME, onEnterFrame);
			load(playing, "playing", new PlayingMovie());
		}

		private function onEnterFrame(e:Event):void
		{
			frame++;
			trace("frame", frame);
			switch (frame)
			{
				case 4:
					Security.disableAVM1Loading = true;
					trace("set", Security.disableAVM1Loading);
					load(refused, "refused", new Movie());
					describe(refused);
					fresh("compressed", new CompressedMovie());
					fresh("without FileAttributes", new OldMovie());
					fresh("with FileAttributes second", new LateAttributes());
					break;
				case 5:
					fresh("ActionScript 3", new Child());
					break;
				case 6:
					fresh("image", new Picture());
					break;
				case 7:
					// Read after PROGRESS of none, whose listener may still set it.
					Security.disableAVM1Loading = false;
					fresh("set by its listener", new Movie(), true);
					describe(kept[kept.length - 1]);
					fresh("cleared by its listener", new Movie(), false);
					break;
				case 8:
					// The one refused loads once it is false, and what is set after the call is late.
					load(refused, "refused", new Movie());
					Security.disableAVM1Loading = true;
					break;
			}
		}

		private function fresh(name:String, bytes:ByteArray, set:* = undefined):void
		{
			var loader:Loader = new Loader();
			kept.push(loader);
			if (set !== undefined)
			{
				loader.contentLoaderInfo.addEventListener(ProgressEvent.PROGRESS, function(e:ProgressEvent):void
					{
						if (e.bytesLoaded == 0)
						{
							Security.disableAVM1Loading = set;
						}
					});
			}

			watch(loader, name);
			load(loader, name, bytes);
		}

		private function load(loader:Loader, name:String, bytes:ByteArray):void
		{
			var context:LoaderContext = new LoaderContext(false, new ApplicationDomain());
			context.allowCodeImport = true;
			try
			{
				loader.loadBytes(bytes, context);
				trace(name, "asked");
			}
			catch (e:Error)
			{
				trace(name, getQualifiedClassName(e), e.errorID, e.message);
			}
		}

		private function watch(loader:Loader, name:String):void
		{
			for each (var type:String in ["open", "progress", "httpStatus", "init", "complete", "ioError", "securityError"])
			{
				loader.contentLoaderInfo.addEventListener(type, function(e:Event):void
					{
						var progress:String = e is ProgressEvent ? " " + ProgressEvent(e).bytesLoaded + "/" + ProgressEvent(e).bytesTotal : "";
						trace(name, e.type + progress, loader.content);
					});
			}
		}

		/** What the LoaderInfo of a load refused knows. */
		private function describe(loader:Loader):void
		{
			var info:LoaderInfo = loader.contentLoaderInfo;
			trace("bytes", info.bytes.length, info.bytesLoaded + "/" + info.bytesTotal);
			trace("url", info.url, "type", info.contentType, "domain", info.applicationDomain);
			trace("content", info.content, loader.content, loader.numChildren);
			for each (var name:String in ["actionScriptVersion", "swfVersion", "width", "childAllowsParent"])
			{
				try
				{
					trace(name, info[name]);
				}
				catch (e:Error)
				{
					trace(name, e.errorID);
				}
			}
		}
	}
}
