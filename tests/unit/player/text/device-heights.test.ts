// The heights of device text's lines: Flash's in the fonts it was measured
// with, whatever face the host has, and the host's in any other.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TextObject } from "../../../../packages/player/dist/display/display.js";
import type { DeviceFontProvider } from "../../../../packages/player/dist/index.js";
import { fieldItems } from "../../../../packages/player/dist/scene/text.js";
import { flashHeights } from "../../../../packages/player/dist/text/device-heights.js";
import { deviceMetrics, FontSet } from "../../../../packages/player/dist/text/fonts.js";
import { maxScrollV, shownLines } from "../../../../packages/player/dist/text/layout.js";

/** A canvas whose faces all have Arial's ratios, rounded as a browser on Windows rounds them. */
const rounding: DeviceFontProvider = {
  measureText(font, text) {
    const size = Number(/([\d.]+)px/.exec(font)?.[1]);
    return {
      width: (text.length * size) / 2,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: (text.length * size) / 2,
      actualBoundingBoxAscent: size * 0.7,
      actualBoundingBoxDescent: 0,
      fontBoundingBoxAscent: Math.round(size * 0.905),
      fontBoundingBoxDescent: Math.round(size * 0.212),
    };
  },
  rasterize: () => null,
};

interface Asked {
  font?: string;
  size?: number;
  bold?: boolean;
  leading?: number;
  height?: number;
  provider?: DeviceFontProvider;
}

function field(
  text: string,
  { font = "Arial", size = 12, bold = false, leading = 0, height = 100, provider }: Asked = {},
): TextObject {
  const o = new TextObject(null);
  o.fonts = new FontSet(provider);
  o.multiline = true;
  o.width = 240;
  o.height = height;
  o.model.defaultFormat = { ...o.model.defaultFormat, font, size, bold, leading };
  o.model.setText(text);
  return o;
}

/** A field's first line's ascent and descent, in pixels. */
function line(o: TextObject): [number, number] {
  const { ascent, descent } = o.layout.lines[0];
  return [ascent / 20, descent / 20];
}

test("a measured font has Flash's heights by its name in any case, and at the sizes measured alone", () => {
  assert.deepEqual(flashHeights("Arial", 12, false, false), { ascent: 12, descent: 3 });
  assert.deepEqual(flashHeights("ARIAL", 12, false, false), { ascent: 12, descent: 3 });
  assert.deepEqual(flashHeights("_Sans", 12, false, false), { ascent: 12, descent: 3 });
  assert.deepEqual(flashHeights("Arial", 26, true, false), { ascent: 24, descent: 6 });
  assert.deepEqual(flashHeights("Arial", 26, false, false), { ascent: 25, descent: 6 });
  assert.deepEqual(flashHeights("Arial", 127, false, false), { ascent: 113, descent: 28 });
  assert.equal(flashHeights("Arial", 128, false, false), null);
  assert.equal(flashHeights("Arial", 12.5, false, false), null);
  assert.equal(flashHeights("Arial", 0, false, false), null);

  // A space beside a name is part of it, and an object's own names are no fonts.
  assert.equal(flashHeights(" Arial", 12, false, false), null);
  assert.equal(flashHeights("constructor", 12, false, false), null);
  assert.equal(flashHeights("", 12, false, false), null);
});

test("of a list Flash takes the first font there is, which only the first name tells", () => {
  assert.deepEqual(flashHeights("Verdana,Arial", 12, false, false), { ascent: 12, descent: 2 });
  assert.deepEqual(flashHeights("Arial,Verdana", 12, false, false), { ascent: 12, descent: 3 });
  assert.equal(flashHeights("Unmeasured,Arial", 12, false, false), null);
});

test("lines are Flash's heights with a browser's rounded faces, a host's and none", () => {
  for (const provider of [rounding, undefined]) {
    for (const [size, ascent, descent] of [
      [11, 11, 3],
      [12, 12, 3],
      [14, 13, 3],
      [26, 25, 6],
    ]) {
      const o = field("Hg", { size, provider });
      assert.deepEqual(line(o), [ascent, descent]);
      assert.equal(o.layout.height / 20, ascent + descent);
    }

    // As small as 1, which Flash measures any size below at.
    assert.deepEqual(line(field("Hg", { size: 0, provider })), [1, 0]);
    assert.deepEqual(line(field("Hg", { size: -3, provider })), [1, 0]);
  }

  assert.ok(Number.isFinite(field("Hg", { size: 0, provider: rounding }).layout.width));
});

test("any other font keeps the host's heights, and every font's runs its face's", () => {
  assert.deepEqual(line(field("Hg", { font: "Tahoma", provider: rounding })), [11, 3]);
  assert.deepEqual(line(field("Hg", { size: 128, provider: rounding })), [116, 27]);

  const face = deviceMetrics("Arial", 12, false, false, rounding);
  assert.deepEqual([face.ascent, face.descent], [11, 3]);
  const omitted = { advanced: false, clip: null, clipFrom: 0, clipTo: 0 };
  const [run] = fieldItems(field("Hg", { provider: rounding }), omitted);
  assert.ok(run.kind === "device");
  // Rasterized by the face's ascent, on the baseline Flash's gives.
  assert.deepEqual([run.ascent, run.descent], [11, 3]);
  assert.equal(run.top + run.ascent, 2 + 12);
});

test("a field scrolls and shows its lines at the heights Flash's do", () => {
  // Two lines of 12+3 and a leading of 1 between: 31 pixels, and the gutters' 4 (adl). Rounded
  // they would be 29, which fits a field 33 high.
  const scrolls = (height: number, bold = true) => {
    const o = field("One line\rand another", { bold, leading: 1, height, provider: rounding });
    assert.equal(o.layout.height / 20, 31);
    return [maxScrollV(o), shownLines(o, 0)];
  };
  assert.deepEqual(scrolls(20), [2, 1]);
  assert.deepEqual(scrolls(33), [2, 1]);
  assert.deepEqual(scrolls(34), [2, 1]);
  assert.deepEqual(scrolls(35), [1, 2]);
  assert.deepEqual(scrolls(36), [1, 2]);
  assert.deepEqual(scrolls(34, false), [2, 1]);
  assert.deepEqual(scrolls(35, false), [1, 2]);
});

test("Microsoft YaHei has the heights Flash gave on Windows (#1697)", () => {
  const two = "\u5916\u89c2\r\u65f6\u95f4 12:34";
  const yahei = { font: "Microsoft YaHei", bold: true, provider: rounding };
  // Two lines' textHeight by size and leading, from Flash Player 20 and 35.
  for (const [size, leading, height] of [
    [11, 1, 33],
    [12, 0, 34],
    [12, 1, 35],
    [12, 2, 36],
    [13, 1, 39],
    [14, 1, 39],
    [16, 1, 45],
  ]) {
    assert.equal(field(two, { ...yahei, size, leading }).layout.height / 20, height);
    const chinese = field(two, { ...yahei, font: "\u5fae\u8f6f\u96c5\u9ed1", size, leading });
    assert.equal(chinese.layout.height / 20, height);
  }

  for (let height = 34; height <= 41; height++) {
    const o = field(two, { ...yahei, leading: 1, height });
    assert.deepEqual([maxScrollV(o), shownLines(o, 0)], height < 39 ? [2, 1] : [1, 2]);
  }

  // Its regular's list is another.
  assert.deepEqual(flashHeights("Microsoft YaHei", 16, false, false), { ascent: 17, descent: 4 });
  assert.deepEqual(flashHeights("Microsoft YaHei", 16, true, true), { ascent: 17, descent: 5 });
});

test("a device font's characters are whole pixels wide, a half up and by 64ths", () => {
  const widths: Record<string, number> = {
    a: 6.67,
    b: 3.49,
    c: 4.5,
    d: 4.4925,
    e: 4.49,
    f: 0,
    g: 0.3,
  };
  const provider: DeviceFontProvider = {
    ...rounding,
    measureText: (font, text, spacing) => ({
      ...rounding.measureText(font, text, spacing)!,
      width: widths[text] ?? 5,
    }),
  };
  const o = field("abcdefg", { provider });
  assert.deepEqual(
    o.layout.lines[0].chars.slice(0, 7).map((c) => c.advance),
    // 4.4925 is 4.5 to a 64th.
    [140, 60, 100, 100, 80, 0, 0],
  );

  o.model.defaultFormat = { ...o.model.defaultFormat, letterSpacing: 0.5 };
  o.model.setText("ab");
  assert.deepEqual(
    o.layout.lines[0].chars.slice(0, 2).map((c) => c.advance),
    [150, 70],
  );
});
