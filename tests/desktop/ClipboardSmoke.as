package
{
	import flash.desktop.Clipboard;
	import flash.desktop.ClipboardFormats;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.text.TextField;
	import flash.text.TextFieldType;

	// An input field that fills the stage, and what becomes of its text. A field's
	// paste gives the SWF the text it put there, and not the clipboard, which it
	// may write.
	public class ClipboardSmoke extends Sprite
	{
		public function ClipboardSmoke()
		{
			var field:TextField = new TextField();
			field.type = TextFieldType.INPUT;
			field.width = 100;
			field.height = 50;
			addChild(field);
			field.addEventListener(Event.CHANGE, function(e:Event):void
				{
					try
					{
						trace("smoke: clipboard " + Clipboard.generalClipboard.getData(ClipboardFormats.TEXT_FORMAT));
					}
					catch (error:SecurityError)
					{
						trace("smoke: clipboard refused");
					}
					Clipboard.generalClipboard.setData(ClipboardFormats.TEXT_FORMAT, "heard " + field.text);
					trace("smoke: field " + field.text);
				});
			trace("smoke: field ready");
		}
	}
}
