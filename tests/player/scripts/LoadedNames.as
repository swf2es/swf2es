// A name given to what the player placed itself, which Flash refuses with
// #2078 as it does a timeline's objects: the main root, a loaded SWF's root
// from its constructor until after it was moved and unloaded, and a loaded
// image. The Loader and what scripts made take one.
package
{
	import flash.display.*;
	import flash.events.Event;
	import flash.system.ApplicationDomain;
	import flash.system.LoaderContext;

	public class LoadedNames extends MovieClip
	{
		private var _loader:Loader = new Loader();
		private var _image:Loader = new Loader();
		private var _loaded:Boolean;

		public function LoadedNames()
		{
			super();
			_loaded = "inner" in loaderInfo.parameters;
			give("constructor", this);
			addEventListener(Event.ADDED_TO_STAGE, added);
			if (_loaded)
			{
				return;
			}

			give("made", new Sprite());
			give("Loader", _loader);
			addChild(_loader);
			give("Loader added", _loader);
			_loader.contentLoaderInfo.addEventListener(Event.INIT, loaded);
			const context:LoaderContext = new LoaderContext(false, new ApplicationDomain(null));
			context.allowCodeImport = true;
			context.parameters = {inner: "yes"};
			_loader.loadBytes(loaderInfo.bytes, context);
		}

		private function give(what:String, o:DisplayObject):void
		{
			var outcome:String = "taken";
			try
			{
				o.name = "given";
			}
			catch (e:Error)
			{
				outcome = e.name + " " + e.errorID;
			}

			trace((_loaded ? "loaded, " : "") + what + ":", outcome, o.name == "given");
		}

		private function added(e:Event):void
		{
			give("added", this);
			if (!_loaded)
			{
				give("stage", stage);
			}
		}

		private function loaded(e:Event):void
		{
			const root:DisplayObject = _loader.content;
			give("loaded root", root);
			const parent:Sprite = new Sprite();
			parent.addChild(root);
			give("its new parent's", root);
			parent.removeChild(root);
			give("removed", root);
			_loader.unload();
			give("unloaded", root);

			const data:BitmapData = new BitmapData(4, 4);
			_image.contentLoaderInfo.addEventListener(Event.INIT, shown);
			_image.loadBytes(data.encode(data.rect, new PNGEncoderOptions()));
		}

		private function shown(e:Event):void
		{
			give("image", _image.content);
			give("a Bitmap made", new Bitmap());
		}
	}
}
