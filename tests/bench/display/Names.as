// Names on display objects typed `*`, as code on the timeline reads and
// writes them (`root.clip.x`): the player's own properties and methods,
// children by the names their clip keeps them under, dynamic properties,
// and names no clip has, on 20 of the library's "ball" (a MovieClip of one
// frame, linked to Ball), each holding another as its `body`. The sections
// loop over the clips in place; handler calls a function of its own for
// each, as an ENTER_FRAME listener is, with no loop in it. Each section runs
// a tenth of its rounds to warm up, as display/Display.as's do.
package
{
	import flash.display.MovieClip;
	import flash.display.Sprite;

	// The library's "ball", dynamic, as Flash makes a symbol's class.
	public dynamic class Ball extends MovieClip
	{
	}

	public class Main extends Sprite
	{
		public function Main()
		{
			var layer:Sprite = new Sprite();
			addChild(layer);
			fill(layer);
			bench("position", 10000, position, layer);
			bench("child", 10000, child, layer);
			bench("dynamic", 10000, dynamics, layer);
			bench("missing", 10000, missing, layer);
			bench("goto", 10000, gotos, layer);
			bench("handler", 10000, handlers, layer);
			trace("players: done");
		}
	}
}

import flash.display.Sprite;

function fill(layer:Sprite):void
{
	for (var i:int = 0; i < 20; i++)
	{
		var c:* = new Ball();
		c.name = "clip" + i;
		c.vx = (i % 5) - 2;
		c.turns = 0;
		// As the timeline sets a clip's property of a child's name.
		c.body = new Ball();
		c.addChild(c.body);
		layer.addChild(c);
	}
}

function bench(name:String, rounds:int, f:Function, layer:Sprite):void
{
	trace(name + " " + f(layer, rounds / 10));
	var started:Number = new Date().time;
	var s:Number = f(layer, rounds);
	trace("time: " + name + " " + (new Date().time - started));
	trace(name + " " + s);
}

function position(layer:*, rounds:int):Number
{
	var s:Number = 0;
	for (var r:int = 0; r < rounds; r++)
	{
		for (var i:int = 0; i < layer.numChildren; i++)
		{
			var c:* = layer.getChildAt(i);
			c.x = c.x + 1;
			c.y = c.x > 100 ? 0 : c.y + 1;
			c.alpha = c.alpha == 1 ? 0.5 : 1;
			c.visible = !c.visible;
			s += c.x + c.y + c.alpha;
		}
	}
	for (i = 0; i < layer.numChildren; i++)
	{
		layer.getChildAt(i).x = 0;
	}

	return s;
}

function child(layer:*, rounds:int):Number
{
	var s:Number = 0;
	for (var r:int = 0; r < rounds; r++)
	{
		for (var i:int = 0; i < layer.numChildren; i++)
		{
			var c:* = layer.getChildAt(i);
			c.body.x = r & 63;
			c.body.y = c.body.x + i;
			s += c.body.x + c.body.y + c.body.parent.numChildren;
		}
	}

	return s;
}

function dynamics(layer:*, rounds:int):Number
{
	var s:Number = 0;
	for (var r:int = 0; r < rounds; r++)
	{
		for (var i:int = 0; i < layer.numChildren; i++)
		{
			var c:* = layer.getChildAt(i);
			c.turns = c.turns + 1;
			if (c.turns > 10)
			{
				c.vx = -c.vx;
				c.turns = 0;
			}
			s += c.vx + c.turns;
		}
	}

	return s;
}

// Names neither a clip nor its prototypes have, as a flag never set.
function missing(layer:*, rounds:int):Number
{
	var s:Number = 0;
	for (var r:int = 0; r < rounds; r++)
	{
		for (var i:int = 0; i < layer.numChildren; i++)
		{
			var c:* = layer.getChildAt(i);
			if (c.selected)
			{
				s += 2;
			}
			if (c.locked == undefined)
			{
				s++;
			}
		}
	}

	return s;
}

function gotos(layer:*, rounds:int):Number
{
	var s:Number = 0;
	for (var r:int = 0; r < rounds; r++)
	{
		for (var i:int = 0; i < layer.numChildren; i++)
		{
			var c:* = layer.getChildAt(i);
			c.gotoAndStop(1);
			c.body.gotoAndStop(1);
			s += c.currentFrame + c.body.currentFrame;
		}
	}

	return s;
}

function handlers(layer:Sprite, rounds:int):Number
{
	for (var r:int = 0; r < rounds; r++)
	{
		for (var i:int = 0; i < layer.numChildren; i++)
		{
			moved(layer.getChildAt(i));
		}
	}
	return moves;
}

var moves:Number = 0;

function moved(c:*):void
{
	c.x = c.x + c.vx;
	if (c.x > 100 || c.x < -100)
	{
		c.vx = -c.vx;
	}
	c.body.alpha = c.x > 50 ? 0.5 : 1;
	moves += c.body.alpha;
}
