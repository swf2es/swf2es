package
{
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.display.StageDisplayState;
	import flash.events.FullScreenEvent;
	import flash.events.KeyboardEvent;
	import flash.events.MouseEvent;
	import flash.net.URLRequest;
	import flash.system.System;

	// Tells the server of each key and of full screen; a press does what its FlashVars' `act` says.
	public class Input extends Sprite
	{
		public function Input()
		{
			stage.addEventListener(KeyboardEvent.KEY_DOWN, function(e:KeyboardEvent):void
				{
					tell("key=" + e.keyCode);
				});
			stage.addEventListener(FullScreenEvent.FULL_SCREEN, function(e:FullScreenEvent):void
				{
					tell("full=" + e.fullScreen);
				});
			stage.addEventListener(MouseEvent.CLICK, function(e:MouseEvent):void
				{
					switch (loaderInfo.parameters.act)
					{
						case "full":
							stage.displayState = StageDisplayState.FULL_SCREEN;
							break;
						case "copy":
							System.setClipboard("copied by the SWF");
							break;
					}
				});
		}

		private function tell(what:String):void
		{
			new Loader().load(new URLRequest("child.swf?" + what));
		}
	}
}
