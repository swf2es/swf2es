import { avm2 } from "@swf2es/runtime";
import { toStage } from "../../../../display/bounds.js";
import { apply, invert } from "../../../../display/geometry.js";
import { TextLineObject } from "../../../../display/textline.js";
import type { Scripting } from "../../../../scripting.js";
import { type ComposedLine, interval } from "./compose.js";

type Value = avm2.Value;

/** Replacing a line in place removes its predecessor at this position
 * from the chain, but AIR keeps the old line's block and measurements. */
export function makeLine(s: Scripting, block: Value, previous: Value, data: ComposedLine): Value {
  const display = new TextLineObject(data);
  const line = s.constructAs(display, s.rt.classNamed("flash.text.engine::TextLine"));
  line.$tabChildren = false;
  line.$line = data;
  line.$validity = "valid";
  line.$textBlock = block;

  const old = previous ? previous.$next : block.$firstLine;
  const next = old?.$next ?? null;
  if (old) {
    old.$validity = "invalid";
    old.$next = old.$previous = null;
  }

  line.$previous = previous;
  line.$next = next;
  if (previous) {
    previous.$next = line;
  } else {
    block.$firstLine = line;
  }

  if (next) {
    next.$previous = line;
  } else {
    block.$lastLine = line;
  }

  if (data.graphics) {
    const sprite = s.rt.classNamed("flash.display::Sprite");
    const add = s.rt.publicName("addChild");
    for (const [atom, graphic] of data.graphics) {
      // A wrapper places the graphic without overwriting its own transform.
      const holder = s.rt.construct(sprite);
      s.rt.setProperty(holder, s.rt.publicName("x"), data.edges[atom]);
      s.rt.setProperty(holder, s.rt.publicName("y"), -graphic.height);
      s.rt.callProperty(line, add, holder);
      s.rt.callProperty(holder, add, graphic.object);
    }
  }

  return line;
}

export function textLineNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  function check(data: ComposedLine, index: number): void {
    if (index < 0 || index >= data.count) {
      throw s.rt.error("RangeError", 2006);
    }
  }

  class TextLineNatives {
    declare $line: ComposedLine;
    declare $display: TextLineObject;
    declare $validity: string;
    declare $textBlock: Value;
    declare $next: Value;
    declare $previous: Value;

    get textBlock(): Value {
      return this.$textBlock;
    }

    get previousLine(): Value {
      return this.$previous;
    }

    get nextLine(): Value {
      return this.$next;
    }

    get validity(): string {
      return this.$validity;
    }

    set validity(value: string | null) {
      if (value == null) {
        throw s.rt.error("TypeError", 2007, "validity");
      }

      // Custom validity strings are allowed on a valid line. Once
      // invalid, a line needs recomposition before it can be valid again.
      if (
        value === "possiblyInvalid" ||
        (value !== "static" &&
          (this.$validity === "static" || (this.$validity === "invalid" && value !== "invalid")))
      ) {
        throw s.rt.error("ArgumentError", 2008, "validity");
      }

      if (value === "static") {
        this.$textBlock = null;
      }

      this.$validity = value;
    }

    get textBlockBeginIndex(): number {
      return this.$line.starts[0];
    }

    get rawTextLength(): number {
      return this.$line.end - this.$line.starts[0];
    }

    get specifiedWidth(): number {
      return this.$line.specified;
    }

    get textWidth(): number {
      return this.$line.width;
    }

    get unjustifiedTextWidth(): number {
      return this.$line.width;
    }

    get ascent(): number {
      return this.$line.ascent;
    }

    get descent(): number {
      return this.$line.descent;
    }

    get textHeight(): number {
      return this.$line.ascent + this.$line.descent;
    }

    get totalAscent(): number {
      return this.$line.totalAscent;
    }

    get totalDescent(): number {
      return this.$line.descent;
    }

    get totalHeight(): number {
      return this.$line.totalAscent + this.$line.descent;
    }

    get hasTabs(): boolean {
      return this.$line.hasTabs;
    }

    get hasGraphicElement(): boolean {
      return this.$line.graphics !== undefined;
    }

    get atomCount(): number {
      return this.$line.count;
    }

    getAtomIndexAtCharIndex(index: number): number {
      return interval(this.$line.starts, index);
    }

    getAtomIndexAtPoint(stageX: number, stageY: number): number {
      const matrix = invert(toStage(this.$display, s.stage));
      if (!matrix) {
        return -1;
      }

      const [x, y] = apply(matrix, stageX, stageY);
      const data = this.$line;
      const atom = interval(data.edges, x);
      const ascent = data.graphics?.get(atom)?.height ?? data.ascent;
      return y >= -ascent && y < data.descent ? atom : -1;
    }

    getAtomBounds(index: number): Value {
      const data = this.$line;
      check(data, index);
      const ascent = data.graphics?.get(index)?.height ?? data.ascent;
      return s.rt.construct(
        s.rt.classNamed("flash.geom::Rectangle"),
        data.edges[index],
        -ascent,
        data.edges[index + 1] - data.edges[index],
        ascent + data.descent,
      );
    }

    getAtomCenter(index: number): number {
      check(this.$line, index);
      return (this.$line.edges[index] + this.$line.edges[index + 1]) / 2;
    }

    getAtomGraphic(index: number): Value {
      check(this.$line, index);
      return this.$line.graphics?.get(index)?.object ?? null;
    }

    getAtomTextBlockBeginIndex(index: number): number {
      check(this.$line, index);
      return this.$line.starts[index];
    }

    getAtomTextBlockEndIndex(index: number): number {
      check(this.$line, index);
      return this.$line.starts[index + 1];
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::TextLine", TextLineNatives);
  return natives;
}
