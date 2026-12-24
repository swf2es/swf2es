// Advanced text's layout: the pen in fractions of a twip, truncated only
// where a character lands. The numbers are adl's, for the font of bars
// the player case text-advanced draws (tests/player/cases.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { type Font, readFont, tags } from "../../../../packages/format/dist/index.js";
import { TextObject } from "../../../../packages/player/dist/display/display.js";
import { fieldItems, type TextOmissions } from "../../../../packages/player/dist/scene/text.js";
import { FontSet } from "../../../../packages/player/dist/text/fonts.js";
import { maxScrollV, type TextLayout } from "../../../../packages/player/dist/text/layout.js";
import {
  applied,
  emptyFormat,
  type PartialFormat,
} from "../../../../packages/player/dist/text/text.js";
import { stemFont } from "../../../player/cases.ts";
import { font3 } from "../../../swf-writer.ts";
import { numbers } from "../display/random-drawing.ts";

function field(antiAliasType: string, gridFitType: string, size: number, text: string): TextObject {
  const bytes = stemFont(1);
  const fonts = new FontSet();
  fonts.add(
    readFont(bytes, { code: tags.DefineFont3, offset: 6, length: bytes.length - 6, long: true }),
  );
  const o = new TextObject(null);
  o.fonts = fonts;
  o.embedFonts = true;
  o.antiAliasType = antiAliasType;
  o.gridFitType = gridFitType;
  o.model.defaultFormat = { ...o.model.defaultFormat, font: "Stem", size };
  o.model.setText(text);
  return o;
}

/** Each character's advance, as getCharBoundaries gives its width, in twips. */
const widths = (o: TextObject) => o.layout.lines[0].chars.map((c) => c.advance);

// adl's getCharBoundaries widths and textWidth of "lmalmaW 1ll2".
const ADL: Record<string, [number[], number]> = {
  "normal 10": [[44, 175, 104, 44, 175, 104, 195, 48, 58, 44, 44, 58], 1093],
  "normal 12": [[53, 210, 125, 53, 210, 125, 234, 58, 70, 53, 53, 70], 1314],
  "normal 14": [[62, 246, 146, 62, 246, 146, 273, 68, 82, 62, 62, 82], 1537],
  "normal 20": [[89, 351, 209, 89, 351, 209, 390, 97, 117, 89, 89, 117], 2197],
  "normal 24": [[107, 421, 251, 107, 421, 251, 468, 117, 140, 107, 107, 140], 2637],
  "advanced 10": [[44, 176, 105, 45, 176, 105, 195, 49, 58, 45, 45, 59], 1102],
  "advanced 12": [[53, 211, 126, 54, 211, 126, 234, 59, 70, 54, 54, 70], 1322],
  "advanced 14": [[62, 246, 147, 63, 246, 147, 274, 68, 82, 63, 63, 82], 1543],
  "advanced 20": [[89, 352, 210, 90, 351, 210, 390, 98, 117, 90, 90, 117], 2204],
  "advanced 24": [[107, 422, 252, 108, 422, 251, 469, 117, 141, 108, 108, 140], 2645],
};

test("normal text truncates each advance to twips, advanced text only where each character lands", () => {
  for (const [key, [expected, width]] of Object.entries(ADL)) {
    const [aa, size] = key.split(" ");
    for (const fit of aa === "normal" ? ["pixel"] : ["none", "pixel", "subpixel"]) {
      const o = field(aa, fit, Number(size), "lmalmaW 1ll2");
      assert.deepEqual(widths(o), expected, `${key} ${fit}`);
      assert.equal(o.layout.width, width, `${key} ${fit}`);
    }
  }
});

test("advanced text wraps by where its characters land", () => {
  const text = "lma 1lm 2am3 lll4 mm5 al6 lmaml 13 am2m lamla m4m5 6lam l2l3 malm";
  // adl: two lines either way, 170.9 and 172.1 pixels at the widest.
  for (const [aa, width] of [
    ["normal", 3418],
    ["advanced", 3442],
  ] as const) {
    const o = field(aa, "pixel", 12, text);
    o.wordWrap = true;
    o.width = 196;
    assert.equal(o.layout.lines.length, 2, aa);
    assert.equal(o.layout.width, width, aa);
  }
});

test("word wrap follows the movie version and Flash's punctuation and space rules", () => {
  const fonts = new FontSet();
  const bytes = font3({
    id: 1,
    name: "Equal",
    ascent: 800,
    descent: 200,
    glyphs: Array.from(" a-一〔〗ぁا\u00a0\u2011", (char) => ({ char, advance: 512, boxes: [] })),
  });
  fonts.add(
    readFont(bytes, { code: tags.DefineFont3, offset: 6, length: bytes.length - 6, long: true }),
  );

  for (const version of [6, 7, 8]) {
    const o = new TextObject(null, true, null, version);
    o.fonts = fonts;
    o.embedFonts = o.wordWrap = true;
    o.model.defaultFormat = { ...o.model.defaultFormat, font: "Equal", size: 10 };
    o.width = 26;
    o.model.setText("a aa-aaa");
    assert.deepEqual(
      o.layout.lines.map((l) => l.end - l.start),
      version < 8 ? [4, 4] : [2, 3, 3],
    );
    if (version === 8) {
      for (const [text, end] of [
        ["a a-ぁ", 2],
        ["a a-〗", 2],
        ["a a一\u00a0a", 3],
        ["a a-\u00a0\u00a0a", 6],
        ["a a-\u2011a", 4],
        ["a a〔aaa", 3],
        ["a aaاa", 4],
      ] as const) {
        o.model.setText(text);
        assert.equal(o.layout.lines[0].end, end, text);
      }
    }
  }
});

test("antiAliasType lays a field's text out again", () => {
  const o = field("normal", "pixel", 10, "llllllll");
  assert.equal(o.layout.width, 8 * 44);
  o.antiAliasType = "advanced";
  // 230 of 1024 at 10 pixels, 44.92 twips each: the eighth lands at 359.
  assert.equal(o.layout.width, 359);
});

/** A field of `text` in the given format changes, set before the text. */
function formatted(aa: string, size: number, text: string, format: object): TextObject {
  const o = field(aa, "none", size, "");
  o.model.defaultFormat = { ...o.model.defaultFormat, ...format };
  o.model.setText(text);
  return o;
}

test("advanced text's letter spacing lands where adl puts it", () => {
  const spaced = (aa: string, spacing: number) =>
    widths(formatted(aa, 12, "lmalmaW 1ll2", { letterSpacing: spacing }));
  assert.deepEqual(spaced("normal", 0.3), [59, 216, 131, 59, 216, 131, 240, 64, 76, 59, 59, 76]);
  assert.deepEqual(spaced("advanced", 0.3), [59, 217, 132, 60, 217, 132, 240, 65, 76, 60, 60, 76]);
  assert.deepEqual(spaced("advanced", -0.6), [41, 199, 114, 42, 199, 114, 222, 47, 58, 42, 42, 58]);
});

test("a kerned advance is summed with its pair's adjustment in the font's units, then truncated", () => {
  // "a" then "l" kern by -77 units: 230 - 77 at 11 pixels is 32 twips, not 49 - 16.
  const kerned = (aa: string, size: number) =>
    widths(formatted(aa, size, "lmal", { kerning: true }));
  assert.deepEqual(kerned("normal", 11), [49, 193, 115, 32]);
  assert.deepEqual(kerned("advanced", 11), [49, 193, 116, 33]);
  assert.deepEqual(kerned("advanced", 22), [98, 387, 231, 66]);
});

test("a run of another size starts where the last one's text landed", () => {
  const html = "<font size='10'>lma</font><font size='13'>lma</font><font size='17'>lmW</font>";
  for (const [aa, expected, width] of [
    ["normal", [44, 175, 104, 58, 228, 136, 76, 298, 332], 1451],
    ["advanced", [44, 176, 105, 58, 228, 137, 76, 299, 332], 1455],
  ] as const) {
    const o = field(aa, "none", 12, "");
    o.model.setHtml(html, false);
    assert.deepEqual(widths(o), expected, aa);
    assert.equal(o.layout.width, width, aa);
  }
});

test("a pen a negative spacing takes left of 0 lands at 0, not -0", () => {
  // 44.92 twips less 45 a character: the first lands at -0.08.
  const o = formatted("advanced", 10, "ll", { letterSpacing: -2.27 });
  for (const c of o.layout.lines[0].chars) {
    assert.ok(!Object.is(c.x, -0) && !Object.is(c.advance, -0));
  }
});

test("an autosized input reserves room from its default embedded font", () => {
  function extra(o: TextObject): number {
    o.autoSize = "left";
    o.fit();
    const dynamic = o.width;
    o.type = "input";
    o.fit();
    return Math.round((o.width - dynamic) * 20);
  }

  // Stem at 10 px: 175 twips of ascent and 48 of descent.
  assert.equal(extra(field("normal", "pixel", 10, "")), 55);
  const larger = field("normal", "pixel", 10, "");
  larger.model.setHtml("<font size='24'>a</font>", false);
  assert.equal(extra(larger), 55);
  assert.equal(extra(formatted("normal", 10, "", { italic: true })), 111);
  assert.equal(extra(formatted("normal", 10, "a", { italic: true })), 55);
  assert.equal(extra(formatted("normal", 10, "a\r", { italic: true })), 110);
  const trailing = formatted("normal", 10, "", { italic: true });
  trailing.model.setHtml("<font size='24'>a<br></font>", true);
  assert.equal(extra(trailing), 55 + 134);
  assert.equal(extra(formatted("normal", 10, "", { font: "Missing" })), 0);
});

test("a hard break contributes its own font height to the preceding line", () => {
  const o = field("normal", "pixel", 20, "a\ra");
  o.model.setFormat({ ...emptyFormat(), size: 10 }, 0, 1);
  assert.deepEqual([o.layout.lines[0].ascent, o.layout.lines[0].descent], [351, 97]);
  o.model.setFormat({ ...emptyFormat(), size: 10 }, 1, 2);
  assert.deepEqual([o.layout.lines[0].ascent, o.layout.lines[0].descent], [175, 48]);

  o.embedFonts = false;
  o.model.setFormat({ ...emptyFormat(), size: 0 }, 1, 2);
  assert.ok(Number.isFinite(o.layout.height));
  assert.ok(o.layout.lines[0].ascent > 0);
});

/** A field whose text is laid out anew each time it is asked for. */
class Anew extends TextObject {
  override get layout(): TextLayout {
    Reflect.set(this, "laid", null);
    return super.layout;
  }
}

/** A font of a few characters, some pairs of them kerned, `wide` units each and more. */
function fuzzFont(name: string, wide: number): Font {
  const bytes = font3({
    id: 1,
    name,
    ascent: 800,
    descent: 200,
    glyphs: Array.from(" abl-W一〔〗.\u00a0", (char, i) => ({
      char,
      advance: wide + i * 37,
      boxes: [],
    })),
    kerning: [
      ["a", "l", -77],
      ["b", "a", 45],
      ["W", "W", -200],
    ],
  });
  return readFont(bytes, {
    code: tags.DefineFont3,
    offset: 6,
    length: bytes.length - 6,
    long: true,
  });
}

const LETTERS = [..."abl  WW--\t一〔〗ぁ.\u00a0\u2011", "\u{20000}"];

/**
 * A change that a script or typing makes to a text of `letters`, its formats or its field,
 * `random`ly chosen: to each of `fields` alike.
 */
function changed(fields: TextObject[], random: () => number, letters: readonly string[]): void {
  const below = (n: number) => Math.floor(random() * n);
  const some = <T>(of: readonly T[]): T => of[below(of.length)];
  const both = (change: (o: TextObject) => void) => {
    for (const o of fields) {
      change(o);
    }
  };
  const [o] = fields;
  const { length } = o.model.text;
  const words = () => {
    let text = "";
    for (let k = 1 + below(random() < 0.1 ? 60 : 6); k > 0; k--) {
      text += random() < 0.04 ? "\n" : some(letters);
    }

    return text;
  };
  const range = (): [number, number] => {
    const at = below(length + 1);
    return [at, Math.min(length, at + below(random() < 0.2 ? 80 : 5))];
  };
  const format = (): PartialFormat => {
    const maybe = <T>(value: T): T | null => (random() < 0.25 ? value : null);
    return {
      ...emptyFormat(),
      size: maybe(some([8, 11, 12, 20, -3])),
      font: maybe(some(["Stem", "Late", "_sans"])),
      bold: maybe(random() < 0.5),
      color: maybe(below(0xffffff)),
      align: maybe(some(["left", "center", "right", "justify"])),
      leftMargin: maybe(below(30)),
      rightMargin: maybe(below(30)),
      indent: maybe(below(60) - 30),
      blockIndent: maybe(below(20)),
      leading: maybe(below(9) - 3),
      letterSpacing: maybe(below(8) / 2 - 1.5),
      kerning: maybe(random() < 0.5),
      bullet: maybe(random() < 0.5),
      tabStops: maybe(some([[], [20, 60, 90], [70, 10]])),
    };
  };

  switch (below(24)) {
    case 0: {
      const text = o.model.text.slice(0, below(length + 1)) + words();
      both((f) => f.model.setText(text));
      break;
    }
    case 1: {
      const html = `<p align="center">${words()}<b>${words()}</b></p><li>${words()}</li>`;
      both((f) => f.model.setHtml(html, true));
      break;
    }
    case 2:
    case 3: {
      const [begin, end] = range();
      both((f) => f.model.replace(begin, end, ""));
      break;
    }
    case 4:
    case 5: {
      const [[begin, end], text] = [range(), words()];
      both((f) => f.model.replace(begin, end, text));
      break;
    }
    case 6:
    case 7: {
      const [[begin, end], change] = [range(), format()];
      both((f) => f.model.setFormat(change, begin, end));
      break;
    }
    case 8: {
      const base =
        random() < 0.3 ? o.model.defaultFormat : applied(o.model.defaultFormat, format());
      both((f) => {
        f.model.defaultFormat = base;
      });
      break;
    }
    case 9: {
      const width = some([60, 100, 140.35, 200, 20, Number.NaN]);
      both((f) => {
        f.width = width;
        f.deferFit();
      });
      break;
    }
    case 10: {
      const autoSize = some(["none", "left", "center", "right"]);
      both((f) => {
        f.autoSize = autoSize;
        f.deferFit();
      });
      break;
    }
    case 11: {
      const at = below(8);
      both((f) => {
        switch (at) {
          case 0:
          case 1:
            f.wordWrap = !f.wordWrap;
            break;
          case 2:
            f.embedFonts = !f.embedFonts;
            break;
          case 3:
            f.antiAliasType = f.antiAliasType === "normal" ? "advanced" : "normal";
            break;
          case 4:
            f.displayAsPassword = !f.displayAsPassword;
            break;
          case 5:
            f.type = f.type === "input" ? "dynamic" : "input";
            break;
          default:
            f.height = 30 + at * 10;
        }
      });
      break;
    }
    case 12: {
      const [v, h] = [1 + below(maxScrollV(o)), below(50)];
      both((f) => {
        f.scrollV = v;
        f.scrollH = h;
      });
      break;
    }
    case 13: {
      const caret = below(length + 1);
      both((f) => {
        f.focused = true;
        f.select(caret, caret);
      });
      break;
    }
    default: {
      const text = words();
      both((f) => f.model.replace(f.model.text.length, f.model.text.length, text));
    }
  }

  both((f) => f.settle());
}

/** What is drawn of `o`, runs of the device font kept with their lines. */
function drawn(o: TextObject): unknown {
  const omitted: TextOmissions = { advanced: false, clip: null, clipFrom: 0, clipTo: 0 };
  return [fieldItems(o, omitted), omitted];
}

test("a line that looked further than the one after it is laid out anew with what it saw", () => {
  // A tab goes to a stop: past a letter that a spacing takes left it fits further on, or no more.
  for (const [text, tabStops] of [
    ["-l\t\ta", [30, 70]],
    ["  \t\t\t", []],
    ["Wa-b\t\t", [30, 70]],
    ["al \tb\t\tab", [30, 70]],
  ] as const) {
    for (const width of [20, 26, 45]) {
      for (let at = 0; at < text.length; at++) {
        const [o, twin] = [TextObject, Anew].map((Field) => {
          const field = new Field(null);
          field.fonts = new FontSet();
          field.multiline = field.wordWrap = true;
          field.width = width;
          const format = { font: "_sans", size: 12, letterSpacing: -14, tabStops: [...tabStops] };
          field.model.defaultFormat = { ...field.model.defaultFormat, ...format };
          field.model.setText(text);
          assert.ok(field.layout.lines.length > 0);
          field.model.replace(at, at + 1, "b");
          return field;
        });
        assert.deepEqual(o.layout.lines, twin.layout.lines, `${JSON.stringify(text)} at ${at}`);
      }
    }
  }
});

test("a text changed anywhere is laid out and drawn as one laid out anew, on lines that it keeps", () => {
  const steps = Number(process.env.SWF2ES_FUZZ_STEPS ?? 10000);
  const seed = Number(process.env.SWF2ES_FUZZ_SEED ?? 1);
  const random = numbers(seed);
  let fields: TextObject[] = [];
  let letters = LETTERS;
  let kept = 0;
  let made = 0;
  for (let step = 0; step < steps; step++) {
    if (step % 250 === 0) {
      const version = random() < 0.3 ? 7 : 8;
      // Letters that go back over the last, between tabs that go on to a stop.
      const tight = random() < 0.3 ? { letterSpacing: -9, tabStops: [30, 70] } : null;
      letters = tight ? [..."ab W-\t\t\t"] : LETTERS;
      const fonts = new FontSet();
      fonts.add(fuzzFont("Stem", 400));
      fields = [TextObject, Anew].map((Field) => {
        const o = new Field(null, true, null, version);
        o.fonts = fonts;
        o.multiline = o.wordWrap = true;
        o.width = tight ? 26 : 140;
        o.height = 60;
        o.embedFonts = version === 8;
        o.model.defaultFormat = { ...o.model.defaultFormat, font: "Stem", ...tight };
        return o;
      });
    } else if (step % 250 === 125) {
      // A font that the text names may come late, and shows as the text is next changed.
      const late = { ...emptyFormat(), font: "Late" };
      for (const o of fields) {
        o.model.setFormat(late, 0, o.model.text.length >> 1);
        assert.ok(o.layout);
      }

      fields[0].fonts?.add(fuzzFont("Late", 700));
      for (const o of fields) {
        o.model.replace(0, 0, "");
      }
    }

    const [o, twin] = fields;
    const before = new Set(o.layout.lines);
    changed(fields, random, letters);

    const a = o.layout;
    const b = twin.layout;
    const same =
      isDeepStrictEqual([a.lines, a.width, a.height], [b.lines, b.width, b.height]) &&
      isDeepStrictEqual([o.left, o.width, o.height], [twin.left, twin.width, twin.height]) &&
      isDeepStrictEqual(o.scrollState(), twin.scrollState()) &&
      // As another object, which nothing is kept for.
      isDeepStrictEqual(drawn(o), drawn(Object.create(twin)));
    assert.ok(same, `step ${step} of seed ${seed}: ${JSON.stringify(o.model.text)}`);

    made += a.lines.length;
    for (const line of a.lines) {
      kept += before.has(line) ? 1 : 0;
    }
  }

  assert.ok(kept > made / 3, `${kept} of ${made} lines kept`);
});
