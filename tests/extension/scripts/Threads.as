package
{
	import flash.display.Sprite;
	import flash.display.Stage3D;
	import flash.events.Event;
	import flash.system.MessageChannel;
	import flash.system.Worker;
	import flash.system.WorkerDomain;

	/** Clears Stage3D's back buffer to green, and traces what a background worker answers. */
	public class Threads extends Sprite
	{
		private var channel:MessageChannel;
		private var worker:Worker;

		public function Threads()
		{
			if (!Worker.current.isPrimordial)
			{
				channel = Worker.current.getSharedProperty("answer");
				channel.send("a worker's answer");
				return;
			}

			const stage3D:Stage3D = stage.stage3Ds[0];
			stage3D.addEventListener(Event.CONTEXT3D_CREATE, function(event:Event):void
				{
					stage3D.context3D.configureBackBuffer(64, 64, 0, false);
					stage3D.context3D.clear(0, 1, 0, 1);
					stage3D.context3D.present();
				});
			stage3D.requestContext3D();

			worker = WorkerDomain.current.createWorker(loaderInfo.bytes);
			channel = worker.createMessageChannel(Worker.current);
			worker.setSharedProperty("answer", channel);
			channel.addEventListener(Event.CHANNEL_MESSAGE, function(event:Event):void
				{
					trace(channel.receive());
					worker.terminate();
				});
			worker.start();
		}
	}
}
