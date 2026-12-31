package
{
	import flash.desktop.NativeApplication;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.InvokeEvent;
	import flash.filesystem.File;
	import flash.filesystem.FileMode;
	import flash.filesystem.FileStream;
	import flash.net.URLLoader;
	import flash.net.URLRequest;

	// What an application opened packed finds in its directory and its storage (air-package.ts).
	public class AirPackaged extends Sprite
	{
		public function AirPackaged()
		{
			trace("packaged: url " + loaderInfo.url);
			var root:File = File.applicationDirectory;
			trace("packaged: directory " + root.nativePath);

			// By app:/, and by the native path, which a directory on disk alone has.
			var data:File = root.resolvePath("data/hello.txt");
			trace("packaged: file " + data.exists + " " + new File(data.nativePath).exists + " " + read(data));

			// How many times it has run, in its storage.
			var runs:File = File.applicationStorageDirectory.resolvePath("runs.txt");
			var run:int = (runs.exists ? int(read(runs)) : 0) + 1;
			var stream:FileStream = new FileStream();
			stream.open(runs, FileMode.WRITE);
			stream.writeUTFBytes(String(run));
			stream.close();
			trace("packaged: run " + run);

			NativeApplication.nativeApplication.addEventListener(InvokeEvent.INVOKE, function(e:InvokeEvent):void
				{
					trace("packaged: invoke " + e.arguments.join("|"));
				});
			var loader:URLLoader = new URLLoader();
			loader.addEventListener(Event.COMPLETE, function(e:Event):void
				{
					trace("packaged: loaded " + loader.data);
				});
			loader.load(new URLRequest("data/hello.txt"));
		}

		private function read(file:File):String
		{
			var stream:FileStream = new FileStream();
			stream.open(file, FileMode.READ);
			var text:String = stream.readUTFBytes(stream.bytesAvailable);
			stream.close();
			return text;
		}
	}
}
