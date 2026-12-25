// The line heights Flash gives the device fonts it was measured with on
// Windows' GDI (docs/architecture/text.md, "Device fonts' line heights"),
// which reads them, whole pixels for each size, from a list in the font.
// Canvas gives the font's ratios rounded, which often are a pixel other.
import { FONTS, SERIES } from "./device-heights.generated.js";

/** A line's ascent and descent in a font, in pixels. */
export interface LineHeights {
  ascent: number;
  descent: number;
}

/**
 * What Flash measured of `font`, by its name in any case, or, of a list of
 * names, by its first; null for a font or a size it was not measured with.
 */
export function flashHeights(
  font: string,
  size: number,
  bold: boolean,
  italic: boolean,
): LineHeights | null {
  const comma = font.indexOf(",");
  const styles = FONTS.get((comma < 0 ? font : font.slice(0, comma)).toLowerCase());
  if (!styles) {
    return null;
  }

  const style = (bold ? 1 : 0) | (italic ? 2 : 0);
  const series = SERIES[styles.length === 1 ? styles[0] : styles[style]];
  if (!Number.isInteger(size) || size < 1 || size > series.length) {
    return null;
  }

  // A character a size: how much each grew from the size before, as tools/device-heights.ts
  // writes them. Its callers keep what they ask for.
  let ascent = 0;
  let descent = 0;
  for (let i = 0; i < size; i++) {
    const step = series.charCodeAt(i) - 35;
    ascent += (step >> 3) - 1;
    descent += (step & 7) - 1;
  }

  return { ascent, descent };
}
