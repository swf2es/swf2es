// Text as the renderer draws it, worked out apart from any
// GPU: a TextField's or a StaticText's items in order, glyphs of embedded
// fonts placed and coloured, coloured rectangles for a field's background,
// border, selection and caret, and runs of a device font for a canvas to
// rasterize; and the rules for device text's resolution and clipping.
import type { Glyph } from "@swf2es/format";
import type { StaticTextObject, TextObject } from "../display/display.js";
import type { shapeLayers } from "../display/shapes.js";
import { same } from "../display/value-lists.js";
import { type DeviceItem, deviceMetrics } from "../text/fonts.js";
import { GUTTER, type LaidChar, type Line, shownLines, type TextLayout } from "../text/layout.js";
import { plainText } from "./device-glyphs.js";

/**
 * Steps of a canvas pixel a text pixel that device text is placed at: a
 * run 4096 texels wide then lands within a pixel of where it should end,
 * and rounding error, as a turn's, does not move it to another.
 */
const RESOLUTION_STEPS = 4096;

/** The least resolution device text is placed at, for a text scaled to nothing. */
const LEAST_RESOLUTION = 1 / 64;

/**
 * Canvas pixels a pixel of device text is shown at, `pixels` a stage pixel
 * at the largest stretch of its linear transform on the stage (a b c d,
 * from `world[at]`): below 1 too, where the stage is shown
 * smaller, as Flash rasterizes a device font at the size it is shown;
 * 8 times the screen's at most.
 */
export function deviceTextResolution(world: ArrayLike<number>, pixels: number, at = 0): number {
  const a = world[at];
  const b = world[at + 1];
  const c = world[at + 2];
  const d = world[at + 3];
  const x = a * a + b * b;
  const y = c * c + d * d;
  const cross = a * c + b * d;
  const stretch = Math.sqrt((x + y + Math.hypot(x - y, 2 * cross)) / 2);
  const base = Number.isFinite(pixels) && pixels > 0 ? pixels : 1;
  if (!Number.isFinite(stretch)) {
    return base;
  }

  const shown = Math.min(8 * base, stretch * base);
  return Math.max(LEAST_RESOLUTION, Math.round(shown * RESOLUTION_STEPS) / RESOLUTION_STEPS);
}

/** Steps of a canvas pixel a device font's size is rasterized at. */
const FONT_STEPS = 2;

/**
 * Texels a text pixel a device font of `size` pixels is rasterized at, for
 * `resolution`: its size in canvas pixels to a half, so that a text
 * whose scale changes a little, as a window is dragged or a tween runs,
 * finds its glyphs rasterized already. Drawn at `resolution`, a texel a
 * canvas pixel, its glyphs are then at most a quarter of a pixel larger
 * or smaller, each where the layout put it. Flash steps by whole pixels.
 */
export function deviceRasterScale(size: number, resolution: number): number {
  const steps = Math.round(size * resolution * FONT_STEPS);
  return size > 0 && steps > 0 ? steps / FONT_STEPS / size : resolution;
}

/**
 * Whether text laid out at (x, y), `width` by `height`, reaches outside its
 * field, which then clips it: where it lies, as a margin or an indent puts
 * it, not its size alone.
 */
export function overruns(
  field: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  // Within a millionth of a pixel, the field's own size in pixels from its text's in twips
  // rounds off: advanced text, thickened, would be clipped where it only meets the edge.
  const e = 1e-6;
  return (
    x < field.left - e ||
    y < field.top - e ||
    x + width > field.left + field.width + e ||
    y + height > field.top + field.height + e
  );
}

/** A glyph of an embedded font: its outline in the font's units over 20, placed by a matrix in the text's pixels. */
export interface GlyphItem {
  kind: "glyph";
  glyph: Glyph;
  em: number;
  m: Affine;
  /** Its colour, ARGB straight. */
  color: number;
}

/** A rectangle in the text's pixels, of one colour, ARGB straight. */
export interface RectItem {
  kind: "rect" | "underline";
  x: number;
  y: number;
  width: number;
  height: number;
  color: number;
}

interface HighlightItem {
  kind: "highlight";
  m: Affine;
  color: number;
}

export type TextItem = GlyphItem | RectItem | DeviceItem | HighlightItem;

type Affine = { a: number; b: number; c: number; d: number; tx: number; ty: number };

/**
 * What a text's drawing leaves out for now, Saffron's anti-aliasing, drawn
 * as normal; and, where its text runs over, the rectangle inside the
 * field's gutter that clips it, and the items that are its text, from
 * `clipFrom` up to `clipTo`.
 */
export interface TextOmissions {
  advanced: boolean;
  clip: { x: number; y: number; width: number; height: number } | null;
  clipFrom: number;
  clipTo: number;
}

/** `omitted` as nothing is left out, for another text's items. */
export function clearOmissions(omitted: TextOmissions): void {
  omitted.advanced = false;
  omitted.clip = null;
  omitted.clipFrom = 0;
  omitted.clipTo = 0;
}

/** A glyph's outline as a shape of one white fill, in the font's units over 20, as shapeLayers takes twips. */
export function glyphShape(glyph: Glyph): Parameters<typeof shapeLayers>[0] {
  return {
    id: 0,
    bounds: { xMin: 0, xMax: 0, yMin: 0, yMax: 0 },
    edgeBounds: null,
    fills: [{ type: "solid", color: 0xffffffff }],
    lines: [],
    records: glyph.records,
    nonZero: true,
    strokes: null,
    truncated: false,
  };
}

/**
 * A TextField's items: its background and border; each line from the
 * first scrolled to that fits, a character of an embedded font as its
 * glyph at its size and in its colour, a run of a device font in one
 * format as one item on the line's baseline, what is selected in one
 * colour over its highlight; then, focused, its caret. `omitted` learns
 * what is left out.
 */
export function fieldItems(o: TextObject, omitted: TextOmissions): TextItem[] {
  const items: TextItem[] = [];
  if (o.background) {
    items.push(rect(o.left, o.top, o.width, o.height, 0xff000000 | o.backgroundColor));
  }

  // A border covers the pixels at both edges, x and x + width, as adl draws it.
  if (o.border) {
    const color = 0xff000000 | o.borderColor;
    items.push(
      rect(o.left, o.top, o.width + 1, 1, color),
      rect(o.left, o.top + o.height, o.width + 1, 1, color),
      rect(o.left, o.top + 1, 1, o.height - 1, color),
      rect(o.left + o.width, o.top + 1, 1, o.height - 1, color),
    );
  }

  if (!o.model.text) {
    caret(o, items);
    return items;
  }

  const layout = o.layout;
  const first = Math.min(Math.max(0, o.scrollV - 1), layout.lines.length - 1);
  // The lines that fit the field from there, one at least: adl draws no line part of the way.
  const last = first + shownLines(o, first) - 1;
  const dx = o.left * 20 - o.scrollH * 20;
  const dy = o.top * 20 - (layout.lines[first].y - GUTTER);
  omitted.advanced ||= o.antiAliasType === "advanced";
  let bottom = 0;
  let right = 0;
  let left = Number.POSITIVE_INFINITY;
  const selected = shownSelection(o);
  if (selected) {
    highlight(o, selected, first, last, dx, dy, items);
  }

  const textFrom = items.length;

  for (let l = first; l <= last; l++) {
    const line = layout.lines[l];
    const chars = line.chars;
    const baseline = (dy + line.y + line.ascent) / 20;
    // The run of a device font's characters in one format gathered so far, from chars[from]; -1
    // for none.
    let from = -1;
    let underline: RectItem | null = null;
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      if (!c.shown) {
        continue;
      }

      if (c.format.underline && c.advance > 0) {
        const color = (0xff000000 | c.format.color) >>> 0;
        const x = (dx + c.x) / 20;
        if (!underline || underline.color !== color) {
          // A one-pixel rule halfway down the descent, including under spaces.
          const y = baseline + line.descent / 40;
          underline = { kind: "underline", x, y, width: 0, height: 1, color };
          items.push(underline);
        }

        underline.width = (dx + c.x + c.advance) / 20 - underline.x;
      } else {
        underline = null;
      }

      // A device font's character joins the run; a tab ends it, unless a password shows it as *.
      const device = !c.font && (o.displayAsPassword || o.model.text.charCodeAt(c.index) !== 9);
      // It ends where the selection does or starts too, whose text is of another colour.
      if (
        from >= 0 &&
        (!device ||
          chars[from].format !== c.format ||
          within(chars[from], selected) !== within(c, selected))
      ) {
        items.push(deviceRun(o, layout, l, chars, from, i, dx, baseline, selected));
        from = -1;
      }

      if (device) {
        if (from < 0) {
          from = i;
        }
      } else if (c.font && c.glyph) {
        const s = (Math.max(0, c.format.size) * 20) / c.font.em;
        items.push({
          kind: "glyph",
          glyph: c.glyph,
          em: c.font.em,
          m: { a: s, b: 0, c: 0, d: s, tx: (dx + c.x + c.kern) / 20, ty: baseline },
          color: inked(c, selected),
        });
      }
    }

    if (from >= 0) {
      items.push(deviceRun(o, layout, l, chars, from, chars.length, dx, baseline, selected));
    }

    bottom = Math.max(bottom, dy + line.y + line.ascent + line.descent);
    right = Math.max(right, dx + line.x + line.width);
    left = Math.min(left, dx + line.x);
  }

  // Clipped inside the gutter, as adl clips it: 2 pixels in from each edge.
  const inner = {
    left: o.left + GUTTER / 20,
    top: o.top + GUTTER / 20,
    width: o.width - (2 * GUTTER) / 20,
    height: o.textClipBottom(first) - GUTTER / 20,
  };
  const top = (dy + layout.lines[first].y) / 20;
  const height = bottom / 20 - top;
  const width = (right - left) / 20;
  // A clip ends the draw the texts around it share. A field a pixel or two lower than its line,
  // as many are, needs none while no ink is down there.
  if (
    overruns(inner, left / 20, top, width, height) &&
    overruns(inner, left / 20, top, width, Math.min(height, inkBottom(items, textFrom) - top))
  ) {
    omitted.clip = {
      x: inner.left,
      y: inner.top,
      width: Math.max(0, inner.width),
      height: Math.max(0, inner.height),
    };
    omitted.clipFrom = textFrom;
    omitted.clipTo = items.length;
  }

  caret(o, items);
  return items;
}

/**
 * How far down the ink of a field's text, items[from] on, may reach, in
 * the text's pixels, a pixel more than measured for its anti-aliasing;
 * infinite where that is not known a character at a time: an embedded
 * font's outlines, and runs a browser shapes.
 */
function inkBottom(items: readonly TextItem[], from: number): number {
  let bottom = Number.NEGATIVE_INFINITY;
  for (let i = from; i < items.length; i++) {
    const item = items[i];
    if (item.kind === "underline") {
      bottom = Math.max(bottom, item.y + item.height);
      continue;
    }

    if (item.kind !== "device" || !plainText(item.text)) {
      return Number.POSITIVE_INFINITY;
    }

    const metrics = deviceMetrics(item.family, item.size, item.bold, item.italic, item.provider);
    for (let k = 0; k < item.text.length; k++) {
      const below = Math.max(0, metrics.inkBelow(item.text[k]));
      bottom = Math.max(bottom, item.top + item.ascent + below + 1);
    }
  }

  return bottom;
}

/**
 * A StaticText's items: each glyph at its height and in its colour, its
 * alpha too, under the text's matrix. Where CSMTextSettings ask for
 * advanced anti-aliasing, `omitted` learns it is drawn as normal.
 */
export function staticItems(o: StaticTextObject, omitted: TextOmissions): TextItem[] {
  const m = o.definition.definition.matrix;
  omitted.advanced ||= Boolean(o.definition.csm?.useFlashType);
  const items: TextItem[] = [];

  const layout = o.glyphs;
  const bits = layout.selected;
  if (bits) {
    for (let i = bits.indexOf(1); i >= 0 && i < layout.glyphs.length; i = bits.indexOf(1, i + 1)) {
      const g = layout.glyphs[i];
      const unit = g.height / g.font.em / 20;
      const x = g.x / 20;
      const y = g.y / 20 - g.font.ascent * unit;
      const w = g.glyph.advance * unit;
      const h = (g.font.ascent + g.font.descent) * unit;
      items.push({
        kind: "highlight",
        color: layout.selectColor ?? 0xffffff00,
        m: {
          a: m.a * w,
          b: m.b * w,
          c: m.c * h,
          d: m.d * h,
          tx: m.a * x + m.c * y + m.tx / 20,
          ty: m.b * x + m.d * y + m.ty / 20,
        },
      });
    }
  }

  for (const placed of layout.glyphs) {
    // The fill is in the font's units over 20: a height in twips over the em puts it in pixels.
    const s = placed.height / placed.font.em;
    const x = placed.x / 20;
    const y = placed.y / 20;
    items.push({
      kind: "glyph",
      glyph: placed.glyph,
      em: placed.font.em,
      m: {
        a: m.a * s,
        b: m.b * s,
        c: m.c * s,
        d: m.d * s,
        tx: m.a * x + m.c * y + m.tx / 20,
        ty: m.b * x + m.d * y + m.ty / 20,
      },
      color: placed.color,
    });
  }

  return items;
}

function rect(x: number, y: number, width: number, height: number, color: number): RectItem {
  return { kind: "rect", x, y, width, height, color: color >>> 0 };
}

/** What of a field's text is selected, [begin, end) of it, and its colours, ARGB straight. */
interface ShownSelection {
  begin: number;
  end: number;
  /** The highlight's. */
  fill: number;
  /** The selected text's, whatever its format's; its underline keeps that. */
  ink: number;
}

/**
 * The selection a field shows: with the focus, or without it where it
 * shows it always, one that cannot be selected by hand too, white on black
 * and on dark grey (Flash Player 32). AIR's is black on a light blue and on
 * a light grey: adl draws the grey, its window being hidden.
 */
function shownSelection(o: TextObject): ShownSelection | null {
  if (!o.focused && !o.alwaysShowSelection) {
    return null;
  }

  const [begin, end] = o.selection;
  if (begin === end) {
    return null;
  }

  return o.airSelection
    ? { begin, end, fill: o.focused ? 0xffb5d5ff : 0xffd4d4d4, ink: 0xff000000 }
    : { begin, end, fill: o.focused ? 0xff000000 : 0xff555555, ink: 0xffffffff };
}

/** Whether a character is selected. */
function within(c: LaidChar, selected: ShownSelection | null): boolean {
  return selected !== null && c.index >= selected.begin && c.index < selected.end;
}

/** The colour a character is drawn in, ARGB straight. */
function inked(c: LaidChar, selected: ShownSelection | null): number {
  return selected && within(c, selected) ? selected.ink : (0xff000000 | c.format.color) >>> 0;
}

/** The line that place `i` of the text is on, and how far along it, in twips in the field's text. */
function placeOf(lines: readonly Line[], i: number): { line: number; x: number } {
  let l = lines.findIndex((line) => i < line.end);
  if (l < 0) {
    l = lines.length - 1;
  }

  const c = lines[l].chars[i - lines[l].start];
  return { line: l, x: c ? c.x : endOf(lines[l]) };
}

/** Where a line's shown characters end, those it wraps after too. */
function endOf(line: Line): number {
  for (let i = line.chars.length - 1; i >= 0; i--) {
    const c = line.chars[i];
    if (c.shown) {
      return c.x + c.advance;
    }
  }

  return line.x;
}

/**
 * The highlight of the selection's lines among those shown, `first` to
 * `last`, inside the field's gutters: each its line's height, with its
 * leading where the selection goes on to the next (Flash Player 32).
 */
function highlight(
  o: TextObject,
  selected: ShownSelection,
  first: number,
  last: number,
  dx: number,
  dy: number,
  items: TextItem[],
): void {
  const lines = o.layout.lines;
  const from = placeOf(lines, selected.begin);
  const to = placeOf(lines, selected.end);
  const left = o.left + GUTTER / 20;
  const right = o.left + o.width - GUTTER / 20;
  const bottom = o.top + o.textClipBottom(first);
  for (let l = Math.max(from.line, first); l <= Math.min(to.line, last); l++) {
    const line = lines[l];
    const a = Math.max(left, (dx + (l === from.line ? from.x : line.x)) / 20);
    const b = Math.min(right, (dx + (l === to.line ? to.x : endOf(line))) / 20);
    const y = (dy + line.y) / 20;
    const height = (line.ascent + line.descent + (l < to.line ? line.leading : 0)) / 20;
    if (b > a) {
      items.push(rect(a, y, b - a, Math.max(0, Math.min(height, bottom - y)), selected.fill));
    }
  }
}

/**
 * A focused input field's caret while its blinking shows it, a pixel wide
 * and its line's height, in the colour of the text before it; none while
 * it has a selection, nor in a field that is not selectable (Flash Player
 * 32).
 */
function caret(o: TextObject, items: TextItem[]): void {
  const has = o.focused && o.type === "input" && o.selectable;
  if (!has || !o.caretShown || o.anchor !== o.caret) {
    return;
  }

  const lines = o.layout.lines;
  if (lines.length === 0) {
    return;
  }

  const first = Math.min(Math.max(0, o.scrollV - 1), lines.length - 1);
  const last = first + shownLines(o, first) - 1;
  const at = placeOf(lines, o.caret);
  const x = o.left - o.scrollH + at.x / 20;
  if (
    at.line >= first &&
    at.line <= last &&
    x >= o.left + GUTTER / 20 &&
    x <= o.left + o.width - GUTTER / 20
  ) {
    const line = lines[at.line];
    const y = o.top + (line.y - lines[first].y + GUTTER) / 20;
    const format = o.model.formats[Math.max(0, o.caret - 1)] ?? o.model.defaultFormat;
    const height = Math.max(1, (line.ascent + line.descent) / 20);
    items.push(rect(x, y, 1, height, 0xff000000 | format.color));
  }
}

/**
 * A field's device runs as last made, of its layout then, by line, then by
 * the index of the run's first character on it: an unchanged line's runs
 * are those of the frame before, their text and pens made once, not joined
 * again each frame. Kept by field, not by layout, so that a field that
 * takes new text each frame adds no entry each frame.
 */
const deviceRuns = new WeakMap<TextObject, KeptRuns>();

interface KeptRuns {
  layout: TextLayout;
  lines: (DeviceItem | undefined)[][];
  /** The selection they were made with, at whose ends they stop. */
  begin: number;
  end: number;
  ink: number;
}

/**
 * The runs kept of `o`'s lines: from the first that another layout does not
 * share forgotten (layoutText), or all once another selection shows.
 */
function runsOf(
  o: TextObject,
  layout: TextLayout,
  selected: ShownSelection | null,
): (DeviceItem | undefined)[][] {
  const begin = selected?.begin ?? 0;
  const end = selected?.end ?? 0;
  const ink = selected?.ink ?? 0;
  const kept = deviceRuns.get(o);
  if (!kept || kept.begin !== begin || kept.end !== end || kept.ink !== ink) {
    const lines: (DeviceItem | undefined)[][] = [];
    deviceRuns.set(o, { layout, lines, begin, end, ink });
    return lines;
  }

  if (kept.layout !== layout) {
    const before = kept.layout.lines;
    const most = Math.min(kept.lines.length, layout.lines.length);
    let shared = 0;
    while (shared < most && layout.lines[shared] === before[shared]) {
      shared++;
    }

    kept.lines.length = shared;
    kept.layout = layout;
  }

  return kept.lines;
}

/**
 * The run of a device font's characters in one format, the shown ones of
 * chars[from, to) on the layout's line `l`, from where the layout put its
 * first, its top at its ascent above the baseline; the one made before
 * where it lies there still.
 */
function deviceRun(
  o: TextObject,
  layout: TextLayout,
  l: number,
  chars: LaidChar[],
  from: number,
  to: number,
  dx: number,
  baseline: number,
  selected: ShownSelection | null,
): DeviceItem {
  const first = chars[from];
  const x = (dx + first.x) / 20;
  const runs = runsOf(o, layout, selected);
  let line = runs[l];
  if (!line) {
    line = [];
    runs[l] = line;
  }

  const made = line[from];
  if (made && same(made.x, x) && same(made.top, baseline - made.ascent)) {
    return made;
  }

  const f = first.format;
  // As layout sizes it: a size below nothing is none.
  const size = Math.max(0, f.size);
  const provider = o.fonts?.deviceFonts;
  const metrics = deviceMetrics(f.font, size, f.bold, f.italic, provider);
  let text = made?.text;
  let pens = made?.pens;
  if (text === undefined || pens === undefined) {
    const model = o.model.text;
    text = "";
    pens = [];
    for (let i = from; i < to; i++) {
      const c = chars[i];
      if (c.shown) {
        text += o.displayAsPassword ? "*" : model[c.index];
        pens.push((c.x - first.x) / 20);
      }
    }
  }

  const item: DeviceItem = {
    kind: "device",
    provider,
    text,
    family: f.font,
    size,
    bold: f.bold,
    italic: f.italic,
    color: inked(first, selected),
    letterSpacing: Number.isFinite(f.letterSpacing) ? f.letterSpacing : 0,
    ascent: metrics.ascent,
    descent: metrics.descent,
    x,
    top: baseline - metrics.ascent,
    pens,
  };
  line[from] = item;
  return item;
}
