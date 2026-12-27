package
{
	import flash.display.*;
	import flash.filters.*;
	import flash.geom.*;
	import flash.text.*;
	import flash.text.engine.*;

	public class Nulls extends Sprite
	{
		public function Nulls()
		{
			const field:TextField = new TextField();
			field.text = "ab";
			setNull(field, ["autoSize", "type", "antiAliasType", "gridFitType", "text", "htmlText"]);
			attempt("appendText", function():void { field.appendText(null); });
			attempt("replaceText", function():void { field.replaceText(0, 0, null); });
			attempt("replaceSelectedText", function():void { field.replaceSelectedText(null); });
			trace(field.text, field.antiAliasType, field.gridFitType);

			setNull(new Bitmap(), ["pixelSnapping"]);
			setNull(new GradientGlowFilter(), ["colors", "alphas", "ratios"]);
			setNull(new DisplacementMapFilter(), ["mapBitmap", "mapPoint", "mode"]);
			setNull(new PerspectiveProjection(), ["projectionCenter"]);
			setNull(new GraphicsGradientFill(), ["type", "spreadMethod", "interpolationMethod"]);
			attempt("fill", function():void { new GraphicsGradientFill("Linear"); });
			attempt("fill", function():void { new GraphicsGradientFill("linear", null, null, null, null, "x", "y"); });
			attempt("stroke", function():void { new GraphicsStroke(1, false, "x", "y"); });

			const g:Graphics = graphics;
			attempt("null type", function():void { g.beginGradientFill(null, null, null, null); });
			attempt("null colors", function():void { g.lineGradientStyle("x", null, null, null); });
			attempt("type", function():void { g.lineGradientStyle("x", [1], [1], [1]); });
			attempt("null winding", function():void { g.drawPath(new <int>[1, 2], new <Number>[0, 0, 1, 1], null); });
			attempt("null culling", function():void { g.drawTriangles(new <Number>[0, 0, 9, 0, 0, 9], null, null, null); });
			attempt("winding", function():void { g.drawPath(new <int>[1, 2], new <Number>[0, 0, 1, 1], "x"); });

			new Justifier();
		}

		private function setNull(o:*, names:Array):void
		{
			for each (var name:String in names)
			{
				attempt(name, function():void { o[name] = null; });
			}
		}

		private function attempt(name:String, f:Function):void
		{
			try
			{
				f();
				trace(name, "taken");
			}
			catch (e:Error)
			{
				trace(name, e.message);
			}
		}
	}
}

import flash.text.engine.TextJustifier;

class Justifier extends TextJustifier
{
	public function Justifier()
	{
		trace(locale);
		super("ja", "unjustified");
		trace(locale);
	}
}
