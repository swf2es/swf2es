class SlotReader
{
	public var input:Number;
	public var output:Number;

	public function calculate():Number
	{
		output = input * input;
		return output + this.input;
	}

	public function overwrite():Number
	{
		var before:Number = input + input;
		input = before * 2;
		return before + input;
	}

	public function alias(other:SlotReader):Number
	{
		var before:Number = input + input;
		other.input = 11;
		return before + input + other.input;
	}

	public function different(other:SlotReader):Number
	{
		return input + other.input + input + other.input + this.input;
	}

	public function callback(f:Function):Number
	{
		var before:Number = input + input;
		f();
		return before + input;
	}

	public function convert(value:*):Number
	{
		var before:Number = input + input;
		return before + Number(value) + input;
	}
}

var first:SlotReader = new SlotReader();
var second:SlotReader = new SlotReader();
first.input = 2.5;
second.input = -4;
trace(first.calculate(), first.output, first.different(second));
trace(first.overwrite(), first.input);
trace(first.alias(first), first.input);
trace(first.alias(second), second.input);
trace(first.callback(function():void { first.input = 7; }));
trace(first.convert({valueOf: function():Number { first.input = 3; return 0.25; }}));
first.input = NaN;
trace(first.calculate());
