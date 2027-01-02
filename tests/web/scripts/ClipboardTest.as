package
{
	import flash.desktop.Clipboard;
	import flash.desktop.ClipboardFormats;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.MouseEvent;
	import flash.events.TextEvent;
	import flash.external.ExternalInterface;
	import flash.system.System;
	import flash.text.TextField;
	import flash.text.TextFieldType;
	import flash.ui.ContextMenu;

	// The web test's clipboard SWF: an input field and a sprite, either of
	// which the page focuses through ExternalInterface, logging what each
	// hears of copy, cut and paste, of text typed and of its scroll; a press on the stage
	// writes the clipboard with System.setClipboard. The box's context menu has
	// the clipboard's entries.
	public class ClipboardTest extends Sprite
	{
		private var field:TextField = new TextField();
		private var log:Array = [];
		private var scrolls:Array = [];

		public function ClipboardTest()
		{
			field.type = TextFieldType.INPUT;
			field.width = 140;
			field.height = 20;
			field.border = true;
			addChild(field);
			field.addEventListener(TextEvent.TEXT_INPUT, function(e:TextEvent):void
				{
					log.push("textInput " + e.text);
				});
			field.addEventListener(Event.CHANGE, function(e:Event):void
				{
					log.push("change " + field.text);
				});
			field.addEventListener(Event.SCROLL, function(e:Event):void
				{
					scrolls.push(field.scrollH + "/" + field.maxScrollH);
				});

			var box:Sprite = new Sprite();
			box.graphics.beginFill(0x00ff00);
			box.graphics.drawRect(0, 0, 40, 40);
			box.y = 40;
			addChild(box);
			var menu:ContextMenu = new ContextMenu();
			menu.clipboardMenu = true;
			menu.clipboardItems.copy = menu.clipboardItems.paste = true;
			box.contextMenu = menu;
			var c:Clipboard = Clipboard.generalClipboard;
			box.addEventListener(Event.COPY, function(e:Event):void
				{
					c.clear();
					c.setData(ClipboardFormats.TEXT_FORMAT, "copied by the box");
					log.push("copy");
				});
			box.addEventListener(Event.PASTE, function(e:Event):void
				{
					log.push("paste " + c.getData(ClipboardFormats.TEXT_FORMAT));
				});
			box.addEventListener(Event.SELECT_ALL, function(e:Event):void
				{
					log.push("selectAll");
				});

			stage.addEventListener(MouseEvent.MOUSE_DOWN, function(e:MouseEvent):void
				{
					System.setClipboard("set on a press");
					log.push("press");
				});

			ExternalInterface.addCallback("focusField", function():void
				{
					stage.focus = field;
				});
			ExternalInterface.addCallback("blurField", function():void
				{
					stage.focus = null;
				});
			ExternalInterface.addCallback("focusBox", function():void
				{
					stage.focus = box;
				});
			ExternalInterface.addCallback("text", function():String
				{
					return field.text;
				});
			ExternalInterface.addCallback("fill", function(text:String, scroll:int):void
				{
					field.text = text;
					field.scrollH = scroll;
				});
			ExternalInterface.addCallback("scrollState", function():String
				{
					return field.scrollH + " " + field.maxScrollH + " " + field.caretIndex;
				});
			ExternalInterface.addCallback("takeScrolls", function():Array
				{
					var taken:Array = scrolls;
					scrolls = [];
					return taken;
				});
			ExternalInterface.addCallback("takeLog", function():Array
				{
					var taken:Array = log;
					log = [];
					return taken;
				});
		}
	}
}
