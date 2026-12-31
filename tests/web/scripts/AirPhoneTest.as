package
{
	import flash.display.Sprite;
	import flash.display.StageScaleMode;
	import flash.events.Event;
	import flash.system.Capabilities;

	// The screen an AIR application lays itself out by, as it starts and as its box changes.
	public class AirPhoneTest extends Sprite
	{
		public function AirPhoneTest()
		{
			stage.scaleMode = StageScaleMode.NO_SCALE;
			report("start");
			stage.addEventListener(Event.RESIZE, function(e:Event):void
				{
					report("resize");
				});
		}

		private function report(when:String):void
		{
			trace("phone: " + when + " " + stage.fullScreenWidth + "x" + stage.fullScreenHeight + " " + Capabilities.screenResolutionX + "x" + Capabilities.screenResolutionY);
		}
	}
}
