// The fonts a field's text is laid out in (docs/architecture/text.md, "Text"):
// a SWF's embedded fonts, found by name, and the host's for a device font.
import type { Font } from "@swf2es/format";
import { canvasFonts, type DeviceFontProvider } from "./device-fonts.js";
import { flashHeights } from "./device-heights.js";

/** A SWF's embedded fonts: DefineFont through 3, by name. */
export class FontSet {
  private readonly byName = new Map<string, Font[]>();
  /** Counts its fonts, for a text laid out before one came. */
  added = 0;

  constructor(readonly deviceFonts?: DeviceFontProvider) {}

  add(font: Font): void {
    this.added++;
    const fonts = this.byName.get(font.name);
    if (fonts) {
      fonts.push(font);
    } else {
      this.byName.set(font.name, [font]);
    }
  }

  /** Prefer a font with layout metrics when a library has more than one of the same name. */
  find(name: string, bold: boolean, italic: boolean): Font | null {
    const fonts = this.byName.get(name);
    if (!fonts) {
      return null;
    }

    return (
      fonts.find((f) => f.bold === bold && f.italic === italic && f.layout) ??
      fonts.find((f) => f.layout) ??
      fonts.find((f) => f.bold === bold && f.italic === italic) ??
      fonts[0]
    );
  }
}

/**
 * The system fonts SWFs name that are not serif ones, in lower case: a
 * machine without one draws its text in a font of its kind, as a browser
 * does for a page's, not in the serif one an unknown name gets.
 */
const SANS = new Set([
  "arial",
  "arial black",
  "arial narrow",
  "calibri",
  "century gothic",
  "comic sans ms",
  "geneva",
  "helvetica",
  "helvetica neue",
  "impact",
  "lucida grande",
  "lucida sans",
  "lucida sans unicode",
  "microsoft sans serif",
  "microsoft yahei",
  "ms sans serif",
  "segoe ui",
  "tahoma",
  "trebuchet ms",
  "verdana",
  "\u5fae\u8f6f\u96c5\u9ed1",
]);
const MONOSPACE = new Set([
  "andale mono",
  "consolas",
  "courier",
  "courier new",
  "lucida console",
  "monaco",
]);

/** Flash's own device fonts, in any case, as the browser has them: their CSS kind last. */
const GENERICS = new Map([
  ["_sans", ["Arial", "Helvetica", "sans-serif"]],
  ["_serif", ["Times New Roman", "Times", "serif"]],
  ["_typewriter", ["Courier New", "Courier", "monospace"]],
]);

/**
 * A device font as the browser has it: one of Flash's own as its kind, any
 * other by name, then the CSS kind its name is known for, or serif, as
 * Flash's default is. Of names between commas Flash takes the first there
 * is, a space beside one part of it (adl), as CSS does.
 */
function fontFamily(font: string): string[] {
  const families: string[] = [];
  let kind = "";
  for (const name of font.split(",")) {
    const key = name.toLowerCase();
    const generic = GENERICS.get(key);
    if (generic) {
      return [...families, ...generic];
    }

    families.push(name);
    kind ||= SANS.has(key) ? "sans-serif" : MONOSPACE.has(key) ? "monospace" : "";
  }

  return [...families, kind || "serif"];
}

/** A device font's metrics at a size, in pixels: an advance for each character, the ascents and descents. */
export interface DeviceMetrics {
  advance(char: string): number;
  /** How far below the baseline a character's ink reaches, in pixels; infinite where not known. */
  inkBelow(char: string): number;
  /** The face's own, as the host has it, which its runs are rasterized by. */
  ascent: number;
  descent: number;
  /** A TextField's line's: Flash's where they are known (device-heights.ts), else the face's. */
  lineAscent: number;
  lineDescent: number;
  /** Average character width in pixels, for the default tab grid. */
  readonly averageWidth: number;
}

/** The browser's canvas, where present. Node needs no substitute global document. */
export function browserFonts(): DeviceFontProvider | null {
  if (typeof document === "undefined") {
    return null;
  }

  return canvasFonts((width, height) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  });
}

let browserMetrics: DeviceFontProvider | null | undefined;
function measurer(): DeviceFontProvider | null {
  if (browserMetrics === undefined) {
    browserMetrics =
      typeof OffscreenCanvas === "undefined"
        ? browserFonts()
        : canvasFonts((width, height) => new OffscreenCanvas(width, height));
  }

  return browserMetrics;
}

/**
 * Metrics measured, by font, then size, then style: bold 1 and italic 2 of
 * four slots. Layout asks for them for every character, mostly of the
 * format it asked for last, which `last` answers before any map.
 */
class Measurements {
  readonly measured = new Map<string, Map<number, (DeviceMetrics | undefined)[]>>();
  readonly last = { font: "", size: Number.NaN, style: -1, metrics: null as DeviceMetrics | null };
  constructor(readonly id: number) {}
}

const defaults = new Measurements(0);
const byProvider = new WeakMap<DeviceFontProvider, Measurements>();
let nextId = 1;

/** Render caches can hold the id without keeping a player or its provider alive. */
export function measurements(provider?: DeviceFontProvider): Measurements {
  if (!provider) {
    return defaults;
  }

  let m = byProvider.get(provider);
  if (!m) {
    m = new Measurements(nextId++);
    byProvider.set(provider, m);
  }

  return m;
}

// Canvas has no average character width. Estimate it with the legacy OpenType
// OS/2 xAvgCharWidth weights for lowercase Latin letters and a space.
const AVERAGE_WEIGHTS = [
  64, 14, 27, 35, 100, 20, 14, 42, 63, 3, 6, 35, 20, 56, 56, 17, 4, 49, 56, 71, 31, 10, 18, 3, 18,
  2, 166,
];

/** The CSS font a device format is measured and drawn in. */
export function cssFont(font: string, size: number, bold: boolean, italic: boolean): string {
  const families = fontFamily(font)
    .map((f) => (/^[a-z-]+$/.test(f) ? f : `"${f}"`))
    .join(", ");
  return `${italic ? "italic " : ""}${bold ? "bold " : ""}${size}px ${families}`;
}

/**
 * A device font's metrics: the host's, from its provider, where there is
 * one; else (node) a stand-in, half the size a character, ascent 0.9 and
 * descent 0.2 of it. Flash's system fonts are neither.
 */
export function deviceMetrics(
  font: string,
  size: number,
  bold: boolean,
  italic: boolean,
  provider?: DeviceFontProvider,
): DeviceMetrics {
  const { measured, last } = measurements(provider);
  const style = (bold ? 1 : 0) | (italic ? 2 : 0);
  if (last.metrics !== null && last.style === style && last.size === size && last.font === font) {
    return last.metrics;
  }

  let sizes = measured.get(font);
  if (!sizes) {
    sizes = new Map();
    measured.set(font, sizes);
  }

  let styles = sizes.get(size);
  if (!styles) {
    styles = [undefined, undefined, undefined, undefined];
    sizes.set(size, styles);
  }

  let metrics = styles[style];
  if (metrics) {
    remember(last, font, size, style, metrics);
    return metrics;
  }

  const line = flashHeights(font, size, bold, italic);
  const c = provider ?? measurer();
  const css = c && cssFont(font, size, bold, italic);
  const box = c && css ? c.measureText(css, "Mg", 0) : null;
  if (c && css && box) {
    const widths = new Map<string, number>();
    const inks = new Map<string, number>();
    let average: number | undefined;
    const ascent = box.fontBoundingBoxAscent ?? size * 0.9;
    const descent = box.fontBoundingBoxDescent ?? size * 0.2;
    metrics = {
      advance: (char) => {
        let w = widths.get(char);
        if (w === undefined) {
          w = c.measureText(css, char, 0)?.width ?? size / 2;
          // A combining sequence in a TextLine can be an arbitrary
          // string. Keep only the single-character advances across SWFs.
          if (char.length === 1) {
            widths.set(char, w);
          }
        }

        return w;
      },
      // Apart from the widths: only text that overruns its field asks, and layout asks for the
      // widths of every character.
      inkBelow: (char) => {
        let below = inks.get(char);
        if (below === undefined) {
          below = c.measureText(css, char, 0)?.actualBoundingBoxDescent ?? Number.POSITIVE_INFINITY;
          if (char.length === 1) {
            inks.set(char, below);
          }
        }

        return below;
      },
      get averageWidth() {
        if (average === undefined) {
          let sum = 0;
          for (let i = 0; i < AVERAGE_WEIGHTS.length; i++) {
            sum += this.advance("abcdefghijklmnopqrstuvwxyz "[i]) * AVERAGE_WEIGHTS[i];
          }

          average = sum / 1000;
        }

        return average;
      },
      ascent,
      descent,
      lineAscent: line?.ascent ?? ascent,
      lineDescent: line?.descent ?? descent,
    };
  } else {
    metrics = {
      advance: () => size / 2,
      inkBelow: () => Number.POSITIVE_INFINITY,
      averageWidth: size / 2,
      ascent: size * 0.9,
      descent: size * 0.2,
      lineAscent: line?.ascent ?? size * 0.9,
      lineDescent: line?.descent ?? size * 0.2,
    };
  }

  styles[style] = metrics;
  remember(last, font, size, style, metrics);
  return metrics;
}

function remember(
  last: Measurements["last"],
  font: string,
  size: number,
  style: number,
  metrics: DeviceMetrics,
): void {
  last.font = font;
  last.size = size;
  last.style = style;
  last.metrics = metrics;
}

/**
 * A run of a device font's characters in one format, for a canvas to draw
 * white and its row to colour, as a glyph is: its top at `x`, `top`.
 */
export interface DeviceItem {
  kind: "device";
  provider?: DeviceFontProvider;
  /** Resolved by the Text Engine for mixed-direction lines. */
  rtl?: boolean;
  text: string;
  /** The device font's name, size, weight and style, as deviceMetrics measures it. */
  family: string;
  size: number;
  bold: boolean;
  italic: boolean;
  color: number;
  letterSpacing: number;
  ascent: number;
  descent: number;
  x: number;
  top: number;
  /** Where the layout put each character's pen, in pixels from x. */
  pens: number[];
}
