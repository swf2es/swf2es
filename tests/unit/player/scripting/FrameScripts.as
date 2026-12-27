package
{
	import flash.display.MovieClip;

	// Frame scripts a frame script takes away and registers, on the clips
	// "s0" to "s3", placed by the timeline.
	public dynamic class FrameScripts extends MovieClip
	{
		public function FrameScripts()
		{
			this["s0"].addFrameScript(0, tell("first"));
			this["s1"].addFrameScript(0, tell("first"));
			addFrameScript(0, start);
		}

		private function start():void
		{
			trace("start");
			this["s0"].addFrameScript(0, tell("replaced"));
			this["s1"].addFrameScript(0, null);
			this["s1"].addFrameScript(0, tell("taken and registered"));
			this["s2"].addFrameScript(0, tell("registered"));
			this["s3"].addFrameScript(0, tell("registered"));
			this["s3"].addFrameScript(0, null);
			this["s3"].addFrameScript(0, tell("registered again"));
		}

		private function tell(what:String):Function
		{
			return function():void
			{
				trace(what);
			};
		}
	}
}
