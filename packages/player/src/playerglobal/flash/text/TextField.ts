// flash.text.TextField and TextFormat: a field's text and formats as a
// TextModel (text/text.ts), its properties as adl reports them; a TextFormat's
// values stored as Flash converts them, null for one it does not set.
import { avm2 } from "@swf2es/runtime";
import { CONTENT, pickWork, scrollMoved, type TextObject } from "../../../display/display.js";
import { dispatchEvent, heard } from "../../../scripting/events.js";
import type { Scripting } from "../../../scripting.js";
import { GUTTER, lineOf, maxScrollH, maxScrollV, shownLines, TWIPS } from "../../../text/layout.js";
import { applied, emptyFormat, type PartialFormat, scriptFormat } from "../../../text/text.js";
import { embeddedFonts } from "./Font.js";
import { useSheet } from "./StyleSheet.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

const ALIGNS = ["left", "center", "right", "justify", "start", "end"];

/** A number Flash keeps as an int: rounded, a half to even (12.7 is 13, -3.5 is -4, 10.5 is 10, 11.5 is 12). */
function rounded(v: number): number {
  // What is no number, or past an int, is the least int, as x86's conversion gives (the corpus's
  // `stylesheet_transform` and `textformat`).
  if (!Number.isFinite(v)) {
    return -2147483648;
  }

  const r = Math.round(v);
  const even = r - v === 0.5 && r % 2 !== 0 ? r - 1 : r;
  return (even | 0) === even ? even : -2147483648;
}

/**
 * Where adl takes a point given to a field's hit tests, in twips in the
 * field's box: a pixel right of where it is, and a field placed from a
 * DefineEditText tag another two right and one down, wherever its bounds
 * start.
 */
function hitPoint(field: TextObject, x: number, y: number): [number, number] {
  return field.definition ? [x + 3 * TWIPS, y + TWIPS] : [x + TWIPS, y];
}

/**
 * The line a point in the field is on, the point as hitPoint takes it, as
 * adl finds it: inside the gutters, both ends in, among the lines as
 * scrolled, below the last one the last; -1 outside, or for NaN.
 */
function lineAtPoint(field: TextObject, x: number, y: number): number {
  const lines = field.layout.lines;
  const [fx, fy] = hitPoint(field, x, y);
  if (
    lines.length === 0 ||
    !(fx >= GUTTER && fx <= field.width * TWIPS - GUTTER) ||
    !(fy >= GUTTER && fy <= field.height * TWIPS - GUTTER)
  ) {
    return -1;
  }

  const first = Math.min(Math.max(0, field.scrollV - 1), lines.length - 1);
  // Where it is in the text unscrolled.
  const at = fy + lines[first].y - GUTTER;
  let i = first;
  while (i + 1 < lines.length && lines[i + 1].y <= at) {
    i++;
  }

  return i;
}

/** The start and length of the paragraph `i` is in, as Flash gives them (Ruffle's edit_text.rs); [-1, -1] outside the text. */
function paragraphAt(text: string, i: number): [number, number] {
  if (i < 0 || i > text.length) {
    return [-1, -1];
  }

  let start = i;
  while (start > 0 && text[start - 1] !== "\r" && text[start - 1] !== "\n") {
    start--;
  }

  if (i === text.length) {
    return [start, text.length - start + 1];
  }

  let end = i;
  while (end < text.length && text[end] !== "\r" && text[end] !== "\n") {
    end++;
  }

  return [start, Math.min(end + 1, text.length) - start];
}

export function textFieldNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  const formatOf = (o: AsObject): PartialFormat => {
    o.$format ??= emptyFormat();
    return o.$format;
  };
  /** What a field takes of a TextFormat, which keeps all 32 bits of its colour: a field's has 24. */
  const fieldFormat = (o: AsObject): PartialFormat => {
    const format = formatOf(o);
    return format.color === null ? format : { ...format, color: format.color & 0xffffff };
  };
  /** A TextFormat object of `values`. */
  const textFormat = (values: PartialFormat): AsObject => {
    const o = s.rt.construct(s.rt.classNamed("flash.text::TextFormat")) as AsObject;
    o.$format = scriptFormat(values);
    return o;
  };
  /**
   * The text or the field changed: drawn again, and under autoSize fitted to
   * its text once its place is asked or the frame drawn, as after a set size.
   * So a field given its text as it grows rightwards and then told to grow
   * leftwards keeps the right edge it had with no text, as a label placed
   * left of what it names does (adl).
   */
  const changed = (o: { $display: TextObject }) => {
    o.$display.invalidate(CONTENT);
    o.$display.deferFit();
  };
  /** A line's index, or RangeError 2006 past the lines. */
  const lineAt = (field: TextObject, v: Value): number => {
    const i = s.rt.toInt(v);
    if (i < 0 || i >= field.layout.lines.length) {
      throw s.rt.error("RangeError", 2006);
    }

    return i;
  };

  /** Both defaults mean the whole field. A start alone selects a single character. */
  const range = (field: TextObject, begin: Value, end: Value): [number, number] => {
    const length = field.model.text.length;
    const from = s.rt.toInt(begin);
    const to = s.rt.toInt(end);
    if (from === -1 && to === -1) {
      return [0, length];
    }

    const b = from === -1 ? 0 : from;
    const e = to === -1 ? b + 1 : to;
    if (b < 0 || b >= length || e <= 0 || e > length) {
      throw s.rt.error("RangeError", 2006);
    }

    // One that ends before it begins is empty (Flash Player 32).
    return [b, Math.max(b, e)];
  };
  /** A string a setter or method takes: null is TypeError 2007 (Flash Player 32). */
  const nonNullText = (v: Value, name: string): string => {
    if (v === null || v === undefined) {
      throw s.rt.error("TypeError", 2007, name);
    }

    return s.rt.toString(v);
  };
  const choice = (v: Value, allowed: string[], name: string): string => {
    const value = nonNullText(v, name);
    if (!allowed.includes(value)) {
      throw s.rt.error("ArgumentError", 2008, name);
    }

    return value;
  };

  class TextFormatNatives {
    declare $format: PartialFormat | undefined;

    get font(): Value {
      return formatOf(this).font;
    }
    set font(v: Value) {
      // Flash keeps the first 64 characters; HTML's `face` is whole (Flash Player 32).
      formatOf(this).font = v === null || v === undefined ? null : s.rt.toString(v).slice(0, 64);
    }
    get size(): Value {
      return formatOf(this).size;
    }
    set size(v: Value) {
      formatOf(this).size = v === null || v === undefined ? null : rounded(s.rt.toNumber(v));
    }
    get color(): Value {
      return formatOf(this).color;
    }
    set color(v: Value) {
      formatOf(this).color = v === null || v === undefined ? null : s.rt.toInt(v);
    }
    get bold(): Value {
      return formatOf(this).bold;
    }
    set bold(v: Value) {
      formatOf(this).bold = v === null || v === undefined ? null : !!v;
    }
    get italic(): Value {
      return formatOf(this).italic;
    }
    set italic(v: Value) {
      formatOf(this).italic = v === null || v === undefined ? null : !!v;
    }
    get underline(): Value {
      return formatOf(this).underline;
    }
    set underline(v: Value) {
      formatOf(this).underline = v === null || v === undefined ? null : !!v;
    }
    get url(): Value {
      return formatOf(this).url;
    }
    set url(v: Value) {
      formatOf(this).url = v === null || v === undefined ? null : s.rt.toString(v);
    }
    get target(): Value {
      return formatOf(this).target;
    }
    set target(v: Value) {
      formatOf(this).target = v === null || v === undefined ? null : s.rt.toString(v);
    }
    get align(): Value {
      return formatOf(this).align;
    }
    set align(v: Value) {
      formatOf(this).align = v === null || v === undefined ? null : choice(v, ALIGNS, "align");
    }
    get leftMargin(): Value {
      return formatOf(this).leftMargin;
    }
    set leftMargin(v: Value) {
      formatOf(this).leftMargin = v === null || v === undefined ? null : rounded(s.rt.toNumber(v));
    }
    get rightMargin(): Value {
      return formatOf(this).rightMargin;
    }
    set rightMargin(v: Value) {
      formatOf(this).rightMargin = v === null || v === undefined ? null : rounded(s.rt.toNumber(v));
    }
    get indent(): Value {
      return formatOf(this).indent;
    }
    set indent(v: Value) {
      formatOf(this).indent = v === null || v === undefined ? null : rounded(s.rt.toNumber(v));
    }
    get leading(): Value {
      return formatOf(this).leading;
    }
    set leading(v: Value) {
      formatOf(this).leading = v === null || v === undefined ? null : rounded(s.rt.toNumber(v));
    }
    get blockIndent(): Value {
      return formatOf(this).blockIndent;
    }
    set blockIndent(v: Value) {
      formatOf(this).blockIndent = v === null || v === undefined ? null : rounded(s.rt.toNumber(v));
    }
    get letterSpacing(): Value {
      return formatOf(this).letterSpacing;
    }
    set letterSpacing(v: Value) {
      formatOf(this).letterSpacing = v === null || v === undefined ? null : s.rt.toNumber(v);
    }
    get kerning(): Value {
      return formatOf(this).kerning;
    }
    set kerning(v: Value) {
      formatOf(this).kerning = v === null || v === undefined ? null : !!v;
    }
    get bullet(): Value {
      return formatOf(this).bullet;
    }
    set bullet(v: Value) {
      formatOf(this).bullet = v === null || v === undefined ? null : !!v;
    }
    get tabStops(): Value {
      const stops = formatOf(this).tabStops;
      return stops === null ? null : s.rt.array(stops);
    }
    set tabStops(v: Value) {
      const values = ((v as AsObject | null)?.$a as Value[] | undefined) ?? null;
      formatOf(this).tabStops =
        values?.map((n) => {
          const stop = rounded(s.rt.toNumber(n));
          return stop >= -0x80000000 && stop <= 0x7fffffff ? stop : -0x80000000;
        }) ?? null;
    }
    // An unknown display is null, as adl leaves it, and null is refused.
    get display(): Value {
      return formatOf(this).display;
    }
    set display(v: Value) {
      if (v === null || v === undefined) {
        throw s.rt.error("TypeError", 2007, "display");
      }

      const value = s.rt.toString(v);
      formatOf(this).display =
        value === "block" || value === "inline" || value === "none" ? value : null;
    }
  }

  // Only oversized HTML fonts need the executing script's SWF version.
  const legacyFontCap = () => (s.code.runningLibrary()?.version ?? s.rt.swfVersion) < 13;

  class TextFieldNatives {
    declare $display: TextObject;

    get text(): string {
      return this.$display.model.visibleText;
    }
    set text(v: Value) {
      const field = this.$display;
      const text = nonNullText(v, "text");
      if (!field.retakesDefault && field.model.samePlainText(text)) {
        return;
      }

      field.defaultFormatPending = false;
      if (field.styleSheet) {
        setStyledHtml(field, text);
        htmlMoves(field);
      } else {
        field.model.setText(text);
        // One with the focus keeps its selection (Flash Player 32).
        if (!field.focused) {
          field.select(0, 0, null);
        }
      }

      changed(this);
    }
    get htmlText(): string {
      const field = this.$display;
      return field.styleSheet && field.htmlSource !== null
        ? field.htmlSource
        : field.model.toHtml();
    }
    set htmlText(v: Value) {
      const field = this.$display;
      const html = nonNullText(v, "text");
      field.model.images = s.sandboxType !== "application";
      if (field.styleSheet) {
        if (html !== field.htmlSource) {
          field.defaultFormatPending = false;
          setStyledHtml(field, html);
          htmlMoves(field);
          changed(this);
        }

        return;
      }

      if (!field.defaultFormatPending && field.model.sameHtml(html)) {
        field.model.unlinkDefault();
        return;
      }

      field.defaultFormatPending = false;
      field.resetHtmlDefault();
      field.model.setHtml(html, field.multiline, s.trimTrailingHtmlBreak, null, legacyFontCap);
      htmlMoves(field);
      changed(this);
    }
    get length(): number {
      return this.$display.model.text.length;
    }
    getRawText(): string {
      return this.$display.model.visibleText.replaceAll("\r", "\n");
    }
    appendText(v: Value): void {
      if (this.$display.styleSheet) {
        throw s.rt.error("Error", 2009);
      }

      const model = this.$display.model;
      this.$display.replaceText(model.text.length, model.text.length, nonNullText(v, "text"));
      // A field with the focus keeps its selection; another's caret follows the text.
      if (!this.$display.focused) {
        caretAtEnd(this.$display);
      }

      changed(this);
    }
    replaceText(begin: Value, end: Value, v: Value): void {
      if (this.$display.styleSheet) {
        throw s.rt.error("Error", 2009);
      }

      const model = this.$display.model;
      const b = Math.max(0, Math.min(model.text.length, s.rt.toInt(begin)));
      const e = Math.max(b, Math.min(model.text.length, s.rt.toInt(end)));
      const text = nonNullText(v, "text");
      this.$display.replaceText(b, e, text);
      // A field with the focus keeps its selection; another's caret follows what
      // came in. Either is scrolled to where it went in (adl).
      if (this.$display.focused) {
        this.$display.scrollTo(b);
      } else {
        this.$display.select(b + text.length, b + text.length, b);
      }

      changed(this);
    }
    get textColor(): number {
      const model = this.$display.model;
      return (model.formats[0] ?? model.defaultFormat).color >>> 0;
    }
    /** Every character's colour and the default's, as adl sets them. */
    set textColor(v: Value) {
      const color = s.rt.toUint(v) & 0xffffff;
      const model = this.$display.model;
      model.defaultFormat = { ...model.defaultFormat, color };
      const change = emptyFormat();
      change.color = color;
      model.setFormat(change, 0, model.text.length);
      changed(this);
    }
    get defaultTextFormat(): Value {
      return textFormat(this.$display.model.defaultFormat);
    }
    set defaultTextFormat(v: Value) {
      if (v === null || v === undefined) {
        throw s.rt.error("TypeError", 2007, "format");
      }

      if (this.$display.styleSheet) {
        throw s.rt.error("Error", 2009);
      }

      const field = this.$display;
      field.setDefault(applied(field.model.defaultFormat, fieldFormat(v as AsObject)));
    }
    getTextFormat(begin: Value = -1, end: Value = -1): Value {
      const field = this.$display;
      const [b, e] = range(field, begin, end);
      return b === e
        ? s.rt.construct(s.rt.classNamed("flash.text::TextFormat"))
        : textFormat(field.model.formatOf(b, e));
    }
    setTextFormat(format: Value, begin: Value = -1, end: Value = -1): void {
      if (format === null || format === undefined) {
        throw s.rt.error("TypeError", 2007, "format");
      }

      const field = this.$display;
      const [b, e] = range(field, begin, end);
      field.model.setFormat(fieldFormat(format as AsObject), b, e);
      changed(this);
    }

    get type(): string {
      return this.$display.type;
    }
    set type(v: Value) {
      this.$display.type = choice(v, ["dynamic", "input"], "type");
      changed(this);
    }
    get autoSize(): string {
      return this.$display.autoSize;
    }
    set autoSize(v: Value) {
      this.$display.autoSize = choice(v, ["none", "left", "right", "center"], "autoSize");
      // Its fit waits for its size to be asked, or the frame, as one a set width leaves (adl).
      this.$display.deferFit();
    }
    get antiAliasType(): string {
      return this.$display.antiAliasType;
    }
    // An unknown one is left as it was, as adl leaves it.
    set antiAliasType(v: Value) {
      const value = nonNullText(v, "antiAliasType");
      if ((value === "normal" || value === "advanced") && value !== this.$display.antiAliasType) {
        this.$display.antiAliasType = value;
        changed(this);
      }
    }
    get gridFitType(): string {
      return this.$display.gridFitType;
    }
    // An unknown one is none, as adl makes it.
    set gridFitType(v: Value) {
      const value = nonNullText(v, "gridFitType");
      this.$display.gridFitType = value === "pixel" || value === "subpixel" ? value : "none";
      this.$display.invalidate(CONTENT);
    }

    get border(): boolean {
      return this.$display.border;
    }
    set border(v: Value) {
      this.$display.border = !!v;
      changed(this);
    }
    get borderColor(): number {
      return this.$display.borderColor;
    }
    set borderColor(v: Value) {
      this.$display.borderColor = s.rt.toUint(v) & 0xffffff;
      changed(this);
    }
    get background(): boolean {
      return this.$display.background;
    }
    set background(v: Value) {
      this.$display.background = !!v;
      changed(this);
    }
    get backgroundColor(): number {
      return this.$display.backgroundColor;
    }
    set backgroundColor(v: Value) {
      this.$display.backgroundColor = s.rt.toUint(v) & 0xffffff;
      changed(this);
    }
    get multiline(): boolean {
      return this.$display.multiline;
    }
    set multiline(v: Value) {
      this.$display.multiline = !!v;
      changed(this);
    }
    get wordWrap(): boolean {
      return this.$display.wordWrap;
    }
    set wordWrap(v: Value) {
      this.$display.wordWrap = !!v;
      changed(this);
    }
    get embedFonts(): boolean {
      return this.$display.embedFonts;
    }
    set embedFonts(v: Value) {
      this.$display.embedFonts = !!v;
      changed(this);
    }
    get selectable(): boolean {
      return this.$display.selectable;
    }
    set selectable(v: Value) {
      const field = this.$display;
      if (field.wasStatic && field.selectable !== !!v) {
        pickWork.changes++;
      }

      field.selectable = !!v;
    }
    get displayAsPassword(): boolean {
      return this.$display.displayAsPassword;
    }
    set displayAsPassword(v: Value) {
      this.$display.displayAsPassword = !!v;
      changed(this);
    }
    get condenseWhite(): boolean {
      return this.$display.condenseWhite;
    }
    set condenseWhite(v: Value) {
      this.$display.condenseWhite = !!v;
    }
    get maxChars(): number {
      return this.$display.maxChars;
    }
    set maxChars(v: Value) {
      this.$display.maxChars = s.rt.toInt(v);
    }
    get restrict(): Value {
      return this.$display.restrict;
    }
    set restrict(v: Value) {
      this.$display.restrict = v === null || v === undefined ? null : s.rt.toString(v);
    }
    get sharpness(): number {
      return this.$display.sharpness;
    }
    set sharpness(v: Value) {
      this.$display.sharpness = Math.fround(Math.max(-400, Math.min(400, s.rt.toNumber(v))));
      this.$display.invalidate(CONTENT);
    }
    get thickness(): number {
      return this.$display.thickness;
    }
    set thickness(v: Value) {
      this.$display.thickness = Math.fround(Math.max(-200, Math.min(200, s.rt.toNumber(v))));
      this.$display.invalidate(CONTENT);
    }
    get mouseWheelEnabled(): boolean {
      return this.$display.mouseWheelEnabled;
    }
    set mouseWheelEnabled(v: Value) {
      this.$display.mouseWheelEnabled = !!v;
    }
    get alwaysShowSelection(): boolean {
      return this.$display.alwaysShowSelection;
    }
    set alwaysShowSelection(v: Value) {
      const field = this.$display;
      if (field.alwaysShowSelection !== !!v) {
        field.alwaysShowSelection = !!v;
        field.airSelection = s.air;
        field.invalidate(CONTENT);
      }
    }
    get useRichTextClipboard(): boolean {
      return this.$display.useRichTextClipboard;
    }
    set useRichTextClipboard(v: Value) {
      this.$display.useRichTextClipboard = !!v;
    }

    get textWidth(): number {
      return this.$display.layout.width / 20;
    }
    get textHeight(): number {
      return this.$display.layout.height / 20;
    }
    // Laid out now: adl's count can lag a relayout until the next.
    get numLines(): number {
      return this.$display.layout.lines.length;
    }
    getLineMetrics(lineIndex: Value): Value {
      const line = this.$display.layout.lines[lineAt(this.$display, lineIndex)];
      return s.rt.construct(
        s.rt.classNamed("flash.text::TextLineMetrics"),
        line.x / 20,
        line.width / 20,
        (line.ascent + line.descent + line.leading) / 20,
        line.ascent / 20,
        line.descent / 20,
        line.leading / 20,
      );
    }
    getLineLength(lineIndex: Value): number {
      const line = this.$display.layout.lines[lineAt(this.$display, lineIndex)];
      return line.end - line.start;
    }
    getLineOffset(lineIndex: Value): number {
      return this.$display.layout.lines[lineAt(this.$display, lineIndex)].start;
    }
    getLineText(lineIndex: Value): string {
      const line = this.$display.layout.lines[lineAt(this.$display, lineIndex)];
      return this.$display.model.lineText(line.start, line.end);
    }
    getLineIndexOfChar(charIndex: Value): number {
      const i = s.rt.toInt(charIndex);
      const field = this.$display;
      if (i < 0 || i >= field.model.text.length) {
        return -1;
      }

      return lineOf(field.layout, i);
    }
    /**
     * Flash gives bounds through the line after the last one shown whole.
     * From SWF 13 it measures y from the first visible line.
     */
    getCharBoundaries(charIndex: Value): Value {
      const i = s.rt.toInt(charIndex);
      const field = this.$display;
      if (i < 0 || i >= field.model.text.length) {
        return null;
      }

      const layout = field.layout;
      const at = lineOf(layout, i);
      const first = field.scrollV - 1;
      if (at < first || at > first + shownLines(field, first)) {
        return null;
      }

      const line = layout.lines[at];
      const c = line.chars[i - line.start];
      // Justifying a space can give it bounds even if its embedded font lacks a space.
      if (!c || (!c.shown && c.advance === 0)) {
        return null;
      }

      // A field placed from a DefineEditText tag gives them from its origin and two pixels on (adl).
      const dx = field.left + (field.definition ? 2 : 0);
      const dy = field.top + (field.definition ? 2 : 0);
      const scroll = field.swfVersion >= 13 ? layout.lines[first].y - GUTTER : 0;
      return s.rt.construct(
        s.rt.classNamed("flash.geom::Rectangle"),
        c.x / TWIPS + dx,
        (line.y - scroll) / TWIPS + dy,
        c.advance / TWIPS,
        (line.ascent + line.descent) / TWIPS,
      );
    }
    getLineIndexAtPoint(x: Value, y: Value): number {
      return lineAtPoint(this.$display, s.rt.toNumber(x) * TWIPS, s.rt.toNumber(y) * TWIPS);
    }
    /**
     * The character at a point, as hitPoint takes it, on its line
     * (lineAtPoint) and scrolled sideways too, as adl finds it (Flash Player
     * 32 did not scroll it sideways): one whose left edge is before the
     * point and whose right edge is not; at the line's own left edge, the
     * line's first, even an empty line's newline or an empty field's end.
     */
    getCharIndexAtPoint(x: Value, y: Value): number {
      const field = this.$display;
      const px = s.rt.toNumber(x) * TWIPS;
      const py = s.rt.toNumber(y) * TWIPS;
      const i = lineAtPoint(field, px, py);
      if (i < 0) {
        return -1;
      }

      const line = field.layout.lines[i];
      const at = hitPoint(field, px, py)[0] + field.scrollH * TWIPS;
      if (at === line.x) {
        return line.start;
      }

      for (const c of line.chars) {
        if (c.shown && c.x < at && at <= c.x + c.advance) {
          return c.index;
        }
      }

      return -1;
    }
    get scrollV(): number {
      return this.$display.scrollV;
    }
    set scrollV(v: Value) {
      const field = this.$display;
      field.scrollV = Math.max(1, Math.min(s.rt.toInt(v), maxScrollV(field)));
      changed(this);
    }
    get maxScrollV(): number {
      return maxScrollV(this.$display);
    }
    get bottomScrollV(): number {
      const field = this.$display;
      return field.scrollV + shownLines(field, field.scrollV - 1) - 1;
    }
    get scrollH(): number {
      return Math.trunc(this.$display.scrollH);
    }
    set scrollH(v: Value) {
      const field = this.$display;
      // A negative scroll is taken as its size (adl; the corpus's `edittext_scrollh`).
      field.scrollH = Math.min(Math.abs(s.rt.toInt(v)), Math.trunc(maxScrollH(field) / 20));
      field.invalidate(CONTENT);
    }
    get maxScrollH(): number {
      return Math.trunc(maxScrollH(this.$display) / 20);
    }
    get selectionBeginIndex(): number {
      return this.$display.selection[0];
    }
    get selectionEndIndex(): number {
      return this.$display.selection[1];
    }
    get selectedText(): string {
      const [begin, end] = this.$display.selection;
      return this.$display.model.visibleText.slice(begin, end);
    }
    get caretIndex(): number {
      return this.$display.caret;
    }
    setSelection(begin: Value, end: Value): void {
      this.$display.selectByScript(s.rt.toInt(begin), s.rt.toInt(end));
    }
    /** The selection replaced, as typing would, and the caret after what came in. */
    replaceSelectedText(v: Value): void {
      if (this.$display.styleSheet) {
        throw s.rt.error("Error", 2009);
      }

      const field = this.$display;
      const text = nonNullText(v, "text");
      const begin = field.replaceSelected(text, field.focused);
      if (begin === null) {
        return;
      }

      // Scrolled to where it went in, not to the caret after it (adl).
      if (field.selectionStays) {
        field.scrollTo(begin);
      } else {
        field.select(begin + text.length, begin + text.length, begin);
      }

      changed(this);
    }
    /** The runs of [begin, end) in one format each, as TextRuns. */
    getTextRuns(begin: Value = 0, end: Value = 0x7fffffff): Value {
      const model = this.$display.model;
      const b = Math.max(0, s.rt.toInt(begin));
      const e = Math.min(model.text.length, s.rt.toInt(end));
      const runs: Value[] = [];
      for (const [from, to] of model.runs(b, e)) {
        runs.push(
          s.rt.construct(
            s.rt.classNamed("flash.text::TextRun"),
            from,
            to,
            textFormat(model.formatOf(from, to)),
          ),
        );
      }

      return s.rt.array(runs);
    }
    /** The first index of the paragraph `charIndex` is in; the text's length counts as in its last. */
    getFirstCharInParagraph(charIndex: Value): number {
      return paragraphAt(this.$display.model.text, s.rt.toInt(charIndex))[0];
    }
    /** That paragraph's length, its line end in it; at the text's length, one past the last's. */
    getParagraphLength(charIndex: Value): number {
      return paragraphAt(this.$display.model.text, s.rt.toInt(charIndex))[1];
    }
    /**
     * The Loader of the IMG of this id, or null. The player loads no IMG
     * and gives null for every id, as AIR's application sandbox does.
     */
    getImageReference(id: Value): Value {
      if (id === null || id === undefined) {
        throw s.rt.error("TypeError", 2007, "name");
      }

      return null;
    }
    /**
     * Whether a field can draw `fontName` in `fontStyle` from an embedded
     * font: the name in any case, a CFF font never, and a style other than
     * "bold", "italic" or "boldItalic", in that case, regular, as adl has it.
     */
    static isFontCompatible(fontName: Value, fontStyle: Value): boolean {
      if (fontName === null || fontName === undefined) {
        return false;
      }

      const name = s.rt.toString(fontName).toLowerCase();
      const style = fontStyle === null || fontStyle === undefined ? "" : s.rt.toString(fontStyle);
      const bold = style === "bold" || style === "boldItalic";
      const italic = style === "italic" || style === "boldItalic";
      return embeddedFonts(s).some(
        (font) =>
          font.type === "font" &&
          font.name.toLowerCase() === name &&
          font.bold === bold &&
          font.italic === italic,
      );
    }
    /** A desktop player's: no touch selection. */
    get textInteractionMode(): string {
      return "normal";
    }
    get styleSheet(): Value {
      return this.$display.styleSheet;
    }
    /**
     * A sheet styles the HTML set from then on, and a change to the sheet
     * styles it again; the HTML set keeps its source for htmlText. Taken
     * off, the text keeps the styles it had (the corpus's
     * `edittext_stylesheet`), and its source: the next sheet styles that
     * again, in place of whatever text was set without one (Flash Player 32).
     */
    set styleSheet(v: Value) {
      const field = this.$display;
      const sheet = (v as AsObject | null | undefined) ?? null;
      field.styleSheet = sheet;
      if (!sheet) {
        field.restyle = null;
        return;
      }

      field.defaultFormatPending = false;
      // The first sheet reads the field's current HTML, even if it was set
      // as plain text. Subsequent sheets also subscribe it to style changes.
      if (field.htmlSource === null) {
        field.restyle = null;
        if (field.model.text.length) {
          setStyledHtml(field, field.model.toHtml());
          htmlMoves(field);
          changed(this);
        } else {
          field.htmlSource = "";
        }

        return;
      }

      useSheet(sheet, field);
      field.restyle = () => {
        if (field.htmlSource !== null) {
          setStyledHtml(field, field.htmlSource);
          changed({ $display: field });
        }
      };
      setStyledHtml(field, field.htmlSource, true);
      changed(this);
      htmlMoves(field);
    }
  }

  const caretAtEnd = (field: TextObject): void => {
    const end = field.model.text.length;
    field.select(end, end, null);
  };

  /**
   * After htmlText, a field without the focus has its caret after the text,
   * and one with it keeps its selection, as for text (Flash Player 32).
   */
  const htmlMoves = (field: TextObject): void => {
    if (!field.focused) {
      caretAtEnd(field);
    }
  };

  /**
   * `html` as the field's text, styled by its sheet's TextFormats by
   * selector, in the default htmlText reads it in or, with `inDefault`, in
   * the one an edit since has left, as a sheet set again reads it.
   */
  const setStyledHtml = (field: TextObject, html: string, inDefault = false): void => {
    // Its private _styles, which StyleSheet's natives keep.
    const styles = ((field.styleSheet as AsObject).$styles as AsObject | null | undefined) ?? null;
    field.htmlSource = html;
    if (!inDefault) {
      field.resetHtmlDefault();
    }

    field.model.setHtml(
      html,
      field.multiline,
      s.trimTrailingHtmlBreak,
      (selector) => {
        const style = styles ? s.rt.getProperty(styles, s.rt.publicName(selector)) : null;
        return style && typeof style === "object" ? formatOf(style as AsObject) : null;
      },
      legacyFontCap,
    );
  };

  /**
   * `change` made to a field, and Event.SCROLL dispatched to it at once if
   * that moved its scrollV, maxScrollV, scrollH or maxScrollH (adl), which
   * are measured only while something hears it.
   */
  const scrolling = (o: TextFieldNatives, change: () => unknown): unknown => {
    const field = o.$display;
    const target = o as unknown as AsObject;
    const before = heard(target, "scroll") ? field.scrollState() : null;
    const result = change();
    if (before && scrollMoved(before, field.scrollState())) {
      dispatchEvent(s, target, s.event("scroll"));
    }

    return result;
  };

  // What a script changes that adl dispatches SCROLL for. A new size it measures only later.
  for (const name of [
    "text",
    "htmlText",
    "appendText",
    "replaceText",
    "replaceSelectedText",
    "setTextFormat",
    "scrollV",
    "scrollH",
  ]) {
    const d = Object.getOwnPropertyDescriptor(
      TextFieldNatives.prototype,
      name,
    ) as PropertyDescriptor;
    const key = d.set ? "set" : "value";
    const inner = d[key] as (...args: unknown[]) => unknown;
    d[key] = function (this: TextFieldNatives, ...args: unknown[]) {
      return scrolling(this, () => inner.apply(this, args));
    };
    Object.defineProperty(TextFieldNatives.prototype, name, d);
  }

  avm2.registerNativeClass(natives, "flash.text::TextFormat", TextFormatNatives);
  avm2.registerNativeClass(natives, "flash.text::TextField", TextFieldNatives);
  return natives;
}
