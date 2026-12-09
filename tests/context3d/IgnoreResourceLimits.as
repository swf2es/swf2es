package
{
	import flash.display.Sprite;
	import flash.display.Stage3D;
	import flash.display3D.textures.Texture;
	import flash.events.Event;

	public class IgnoreResourceLimits extends Sprite
	{
		public var complete:Boolean = false;
		private var slot:Stage3D;
		private var previous:Object;
		private var held:Array = [];

		public function IgnoreResourceLimits()
		{
			slot = stage.stage3Ds[0];
			slot.addEventListener(Event.CONTEXT3D_CREATE, created);
			slot.requestContext3D("auto", "baseline");
		}

		private function created(event:Event):void
		{
			var c:Object = slot.context3D;
			var present:Boolean = "ignoreResourceLimits" in c;
			trace("ignoreresourcelimits present", present);
			if (present && !previous)
			{
				trace("ignoreresourcelimits default", c.ignoreResourceLimits);
				for (var i:int = 0; i < 4096; i++)
				{
					held.push(c.createTexture(1, 1, "bgra", false));
				}

				extra(c, "at-limit");
				c.ignoreResourceLimits = true;
				extra(c, "enabled");
				c.ignoreResourceLimits = false;
				extra(c, "disabled");
				Texture(held.pop()).dispose();
				Texture(held.pop()).dispose();
				extra(c, "released");
				c.ignoreResourceLimits = true;
				previous = c;
				c.dispose();
				return;
			}

			if (previous)
			{
				trace("ignoreresourcelimits recreated", c.ignoreResourceLimits, previous.ignoreResourceLimits);
				sizes(c);
				c.ignoreResourceLimits = true;
				sizes(c);
				previous.ignoreResourceLimits = false;
				trace("ignoreresourcelimits disposed", previous.ignoreResourceLimits);
			}

			c.dispose(false);
			complete = true;
			trace("ignoreresourcelimits complete");
		}

		private function sizes(c:Object):void
		{
			for each (var kind:String in ["texture", "rectangle", "cube", "vertices", "indices", "stride"])
			{
				try
				{
					switch (kind)
					{
						case "texture":
							c.createTexture(4096, 1, "bgra", false).dispose();
							break;
						case "rectangle":
							c.createRectangleTexture(2049, 1, "bgra", false).dispose();
							break;
						case "cube":
							c.createCubeTexture(2048, "bgra", false).dispose();
							break;
						case "vertices":
							c.createVertexBuffer(65536, 1).dispose();
							break;
						case "indices":
							c.createIndexBuffer(983040).dispose();
							break;
						case "stride":
							c.createVertexBuffer(1, 65).dispose();
							break;
					}
					trace("ignoreresourcelimits", kind, "ok");
				}
				catch (error:Error)
				{
					trace("ignoreresourcelimits", kind, error.name, error.errorID);
				}
			}
		}

		private function extra(c:Object, label:String):void
		{
			try
			{
				held.push(c.createTexture(1, 1, "bgra", false));
				trace("ignoreresourcelimits", label, held.length);
			}
			catch (error:Error)
			{
				trace("ignoreresourcelimits", label, error.errorID);
			}
		}
	}
}
