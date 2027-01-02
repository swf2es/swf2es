package
{
	import flash.desktop.Clipboard;
	import flash.display.InteractiveObject;
	import flash.display.Sprite;
	import flash.events.ContextMenuEvent;
	import flash.events.Event;
	import flash.net.URLRequest;
	import flash.text.TextField;
	import flash.ui.ContextMenu;
	import flash.ui.ContextMenuItem;

	// Text fields down the left and sprites down the right, each 30 pixels
	// below the one before, tracing what a context menu's choices send.
	public class TextMenuMain extends Sprite
	{
		private static const HEARD:Array = ["mouseFocusChange", "focusIn", "focusOut", "textInput", "change", "link", "copy", "cut", "paste", "clear", "selectAll"];

		public function TextMenuMain()
		{
			field("input", 0, {type: "input"});
			field("own", 1, {type: "input"}).contextMenu = menu("own", "http://example.test/own");
			field("password", 2, {type: "input", displayAsPassword: true});
			field("dynamic", 3, {});
			field("plain", 4, {selectable: false});
			field("links", 5, {selectable: false, htmlText: "<a href='page.html' target='help'>link</a>"}).contextMenu = menu("links");
			field("event", 6, {type: "input", htmlText: "<a href='event:foo bar'>link</a> and text"});
			field("short", 7, {type: "input", text: "", maxChars: 4, restrict: "a-z"});

			var parent:Sprite = sprite("clip", 0);
			parent.contextMenu = menu("clip", null, true);
			var child:Sprite = new Sprite();
			child.name = "child";
			child.graphics.beginFill(0x884488);
			child.graphics.drawRect(0, 0, 20, 20);
			parent.addChild(child);
			sprite("bare", 1).contextMenu = menu("bare", null, true, true);
			sprite("linked", 2).contextMenu = menu("linked", "http://example.test/menu", true);
			sprite("unlinked", 3).contextMenu = menu("unlinked", "event:some thing");

			for each (var type:String in HEARD)
			{
				stage.addEventListener(type, heard);
			}
			// At the object itself too, where an event does not bubble to the stage.
			addEventListener("copy", heard, true);
		}

		public function hear(type:String):void
		{
			stage.addEventListener(type, heard);
		}

		public function set(name:String, key:String, value:*):void
		{
			getChildByName(name)[key] = value;
		}

		public function focus(name:String):void
		{
			stage.focus = name ? getChildByName(name) as InteractiveObject : null;
		}

		private function field(name:String, row:int, set:Object):TextField
		{
			const t:TextField = new TextField();
			t.name = name;
			t.x = 10;
			t.y = 10 + row * 30;
			t.width = 120;
			t.height = 22;
			t.text = "hello " + name;
			for (var key:String in set)
			{
				t[key] = set[key];
			}
			addChild(t);
			return t;
		}

		private function sprite(name:String, row:int):Sprite
		{
			const s:Sprite = new Sprite();
			s.name = name;
			s.x = 160;
			s.y = 10 + row * 30;
			s.graphics.beginFill(0x88cc88);
			s.graphics.drawRect(0, 0, 60, 22);
			addChild(s);
			return s;
		}

		private function menu(name:String, link:String = null, clipboard:Boolean = false, all:Boolean = false):ContextMenu
		{
			const m:ContextMenu = new ContextMenu();
			const item:ContextMenuItem = new ContextMenuItem("Item " + name);
			item.addEventListener(ContextMenuEvent.MENU_ITEM_SELECT, selected);
			m.addEventListener(ContextMenuEvent.MENU_SELECT, selected);
			m.customItems = [item];
			m.clipboardMenu = clipboard;
			if (link)
			{
				m.link = new URLRequest(link);
			}
			if (all)
			{
				m.clipboardItems.cut = m.clipboardItems.copy = m.clipboardItems.paste = m.clipboardItems.clear = true;
			}
			return m;
		}

		private function selected(e:ContextMenuEvent):void
		{
			trace(e.type, e.mouseTarget.name, e.contextMenuOwner.name);
		}

		private function heard(e:Event):void
		{
			if (e.eventPhase == 1)
			{
				return;
			}
			var clip:String = "";
			if (e.type == "textInput" || e.type == "paste" || e.type == "copy" || e.type == "change")
			{
				try
				{
					clip = " read " + Clipboard.generalClipboard.getData("air:text");
				}
				catch (error:SecurityError)
				{
					clip = " unread";
				}
			}
			if (e.type == "copy" || e.type == "cut")
			{
				Clipboard.generalClipboard.setData("air:text", "from " + e.type);
			}
			trace(e.type, e.target.name, e.bubbles, e.cancelable + clip);
		}
	}
}
