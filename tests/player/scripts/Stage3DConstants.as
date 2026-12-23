// What Stage3D gives before any context: Context3DClearMask's values, the
// profiles a root of its SWF version sees (STANDARD_CONSTRAINED from 27,
// STANDARD_EXTENDED from 28), and the Stage's four slots, in a Vector a
// script may change. By name, as the libraries ASC compiles against are
// older than the last two.
package
{
	import flash.display.Sprite;
	import flash.display3D.Context3DClearMask;
	import flash.display3D.Context3DProfile;

	public class Stage3DConstants extends Sprite
	{

		public function Stage3DConstants()
		{
			trace("clear", Context3DClearMask.COLOR, Context3DClearMask.DEPTH, Context3DClearMask.STENCIL, Context3DClearMask.ALL);
			var profiles:Object = Context3DProfile;
			for each (var name:String in ["BASELINE", "BASELINE_CONSTRAINED", "BASELINE_EXTENDED", "STANDARD", "STANDARD_CONSTRAINED", "STANDARD_EXTENDED"])
			{
				trace(name, name in profiles, profiles[name]);
			}

			trace("slots", stage.stage3Ds.length, stage.stage3Ds.fixed, stage.stage3Ds == stage.stage3Ds);
			stage.stage3Ds.push(null);
			trace("after a push", stage.stage3Ds.length);
		}
	}
}
