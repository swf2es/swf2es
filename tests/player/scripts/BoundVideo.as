package
{
	import flash.media.Video;

	public class BoundVideo extends Video
	{
		public function BoundVideo(width:int = 320, height:int = 240)
		{
			super(width, height);
			trace("BoundVideo", arguments.length, this.width, this.height);
		}
	}
}
