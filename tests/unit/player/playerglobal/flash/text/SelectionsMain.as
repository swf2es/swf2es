package
{
	import flash.display.MovieClip;
	import flash.text.TextField;
	import flash.text.TextFormat;

	// The selection of a field, with the focus and without it, and what
	// replaceSelectedText replaces, after a script's selections and edits.
	public dynamic class SelectionsMain extends MovieClip
	{
		private var _field:TextField;

		public function SelectionsMain()
		{
			for each (var type:String in ["dynamic", "input"])
			{
				trace(type);
				replaced(type);
				edited(type, false);
				edited(type, true);
			}
		}

		private function replaced(type:String):void
		{
			make(type, false);
			_field.replaceSelectedText("X");
			_field.replaceSelectedText("Y");
			show("no selection, twice");

			make(type, false);
			_field.setSelection(2, 4);
			show("2,4");
			_field.replaceSelectedText("XY");
			show("replaced");
			_field.replaceSelectedText("Z");
			show("again");

			make(type, true);
			_field.setSelection(2, 4);
			stage.focus = null;
			_field.replaceSelectedText("X");
			trace("2,4 with the focus, replaced without: " + _field.text + " " + _field.caretIndex);

			make(type, true);
			_field.setSelection(2, 4);
			_field.replaceSelectedText("X");
			show("2,4 replaced with it");
			stage.focus = null;
		}

		private function edited(type:String, focused:Boolean):void
		{
			const edits:Object = {
					"text": function():void
					{
						_field.text = "uvwxyz";
					},
					"htmlText": function():void
					{
						_field.htmlText = "uvwxyz";
					},
					"replaceText": function():void
					{
						_field.replaceText(1, 2, "XY");
					},
					"appendText": function():void
					{
						_field.appendText("X");
					}
				};
			for each (var name:String in ["text", "htmlText", "replaceText", "appendText"])
			{
				make(type, focused);
				if (focused)
				{
					_field.setSelection(2, 4);
				}

				edits[name]();
				show((focused ? "focused " : "") + name);
				stage.focus = null;
			}
		}

		private function make(type:String, focused:Boolean):void
		{
			_field = new TextField();
			_field.type = type;
			_field.defaultTextFormat = new TextFormat(null, 99);
			_field.text = "abcdef";
			for (var i:int = 0; i < 6; i++)
			{
				_field.setTextFormat(new TextFormat(null, 10 + i), i, i + 1);
			}

			addChild(_field);
			if (focused)
			{
				stage.focus = _field;
			}
		}

		private function show(label:String):void
		{
			var sizes:Array = [];
			for (var i:int = 0; i < _field.length; i++)
			{
				sizes.push(_field.getTextFormat(i, i + 1).size);
			}

			const selection:Array = [_field.caretIndex, _field.selectionBeginIndex, _field.selectionEndIndex];
			trace(label + ": " + _field.text + " " + sizes + " " + _field.defaultTextFormat.size + " " + selection);
		}
	}
}
