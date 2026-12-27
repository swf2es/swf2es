package
{
	import flash.display.Sprite;

	public class ErrorNames extends Sprite
	{
		namespace local = "with/ns";
		private namespace hidden;

		public function ErrorNames()
		{
			const x:* = new Sealed();
			const text:* = "x";
			const q:QName = new QName("withns", "name2");
			const any:QName = new QName(null, "name3");
			attempt(function():void { x.local::p; });
			attempt(function():void { x.hidden::p; });
			attempt(function():void { x[q]; });
			attempt(function():void { x[any]; });
			attempt(function():void { x.p; });
			attempt(function():void { x.@p; });
			attempt(function():void { x.@local::p; });
			attempt(function():void { x.*; });
			attempt(function():void { x.local::*; });
			attempt(function():void { x.local::p = 1; });
			attempt(function():void { x.@p = 1; });
			attempt(function():void { x.local::m = 1; });
			attempt(function():void { x.local::k = 1; });
			attempt(function():void { x.local::g = 1; });
			attempt(function():void { x.local::t; });
			attempt(function():void { delete text.local::p; });
			attempt(function():void { local::nothing; });
			attempt(function():void { nothing; });
			attempt(function():void { x.sup(); });
		}

		private function attempt(run:Function):void
		{
			try
			{
				run();
			}
			catch (e:Error)
			{
				trace(e.message);
			}
		}
	}
}

class Sealed
{
	namespace local = "with/ns";

	local function m():void
	{
	}

	local const k:int = 1;

	local function get g():int
	{
		return 1;
	}

	local function set t(v:int):void
	{
	}

	public function sup():void
	{
		super.local::p();
	}
}
