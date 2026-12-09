// TextFields placed by a timeline, and how the renderer lays their text out.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TextObject } from "../../../../packages/player/dist/display/display.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { fieldItems, type TextOmissions } from "../../../../packages/player/dist/scene/text.js";
import { emptyFormat, TextModel } from "../../../../packages/player/dist/text/text.js";
import { probeFont } from "../../../player/cases/common.ts";
import * as w from "../../../swf-writer.ts";

/** What a field's drawing leaves out, as fieldItems tells it. */
const omissions = (): TextOmissions => ({ advanced: false, clip: null, clipFrom: 0, clipTo: 0 });

function placed(...definitions: Uint8Array[]): TextObject {
  const player = new Player(
    w.swf({
      width: 200,
      height: 100,
      frameCount: 1,
      tags: [...definitions, w.place({ depth: 1, character: 3 }), w.showFrame(), w.end()],
    }),
  );
  return player.root.depths.get(1) as TextObject;
}

test("a field's tag text is read as HTML where the tag says so, in the tag's font and format", () => {
  const field = placed(
    w.fontName(5, "Verdana", true),
    w.editText(3, "<p>one <font color='#ff0000'>two</font></p><p>three</p>", 4000, 1000, 2, {
      html: true,
      multiline: true,
      color: 0x336699,
      font: 5,
      fontHeight: 280,
    }),
  );
  assert.equal(field.text, "one two\rthree\r");
  assert.deepEqual([field.width, field.height, field.align], [200, 50, "center"]);
  const first = field.model.formats[0];
  assert.deepEqual(
    [first.font, first.bold, first.size, first.color],
    ["Verdana", false, 14, 0x336699],
  );
  assert.equal(field.model.formats[4].color, 0xff0000);
});

test("HTML line breaks, list items and font attributes follow the field's SWF version", () => {
  for (const version of [6, 7, 8]) {
    const model = new TextModel(version);
    const html = "a<br>b</br>c<li><font kerning='1' letterspacing='3'>d</font></li>e";
    model.setHtml(html, false);
    assert.equal(model.text, version === 6 ? "a\rbc\rd\re" : "abcde");
    model.setHtml(html, true);
    assert.equal(model.text, "a\rbc\rd\re");
    assert.equal(model.formats[5].kerning, version >= 8);
    assert.equal(model.formats[5].letterSpacing, version >= 8 ? 3 : 0);
  }
});

test("a centred field's text is drawn where its layout centres it, past the 2 pixel gutter", () => {
  const field = placed(w.editText(3, "Loading", 4000, 400, 2));
  const [text] = fieldItems(field, omissions());
  const line = field.layout.lines[0];
  assert.equal(text.kind, "device");
  assert.equal(text.x, field.left + line.x / 20);
  // Centred in the 196 pixels past the gutters: as far from the right edge as the left.
  assert.equal(line.x / 20 - 2, 200 - 2 - (line.x + line.width) / 20);
});

test("SWF 7 and 8 measure justified text before stretching its spaces", () => {
  for (const [version, width] of [
    [7, 681],
    [8, 487],
  ]) {
    const player = new Player(
      w.swf({
        version,
        width: 100,
        height: 100,
        frameCount: 1,
        tags: [
          probeFont(1),
          w.editText(3, "a a  b", 700, 1000, 3, {
            font: 1,
            fontHeight: 400,
            useOutlines: true,
            multiline: true,
            wordWrap: true,
          }),
          w.place({ depth: 1, character: 3 }),
          w.showFrame(),
          w.end(),
        ],
      }),
    );
    const field = player.root.depths.get(1) as TextObject;
    assert.equal(field.layout.lines[0].width, width);
    assert.equal(field.layout.lines[0].chars[1].advance, 230);
  }
});

test("a long append keeps a format for every character", () => {
  const model = new TextModel();
  model.setText("ab");
  model.replace(2, 2, "x".repeat(200_000));
  assert.equal(model.text.length, 200_002);
  assert.equal(model.formats.length, 200_002);
  model.replace(1, 199_000, "y");
  assert.deepEqual([model.text.length, model.formats.length], [1_004, 1_004]);
});

test("HTML keeps an inline style across changes to paragraph formatting", () => {
  const model = new TextModel();
  model.setHtml("<i>ab<textformat leftmargin='10'>cd</textformat>ef</i>", false);
  assert.equal(model.formats[2].leftMargin, 10);
  assert.match(model.toHtml(), /<I>abcdef<\/I><\/FONT>/);
  model.setFormat({ ...emptyFormat(), underline: true }, 2, 4);
  assert.match(model.toHtml(), /<U>cd<\/U>/);
  model.defaultFormat = { ...model.defaultFormat, align: "right" };
  for (const [attrs, align] of [
    ["", "right"],
    [" align=''", "left"],
    [" align='end'", "left"],
    [" align='CENTER'", "center"],
  ]) {
    model.setHtml(`<p${attrs}>a</p>`, false);
    assert.equal(model.formats[0].align, align);
  }
});

test("compact HTML removes only the final line break", () => {
  const model = new TextModel();
  const html = "first<br>second<br>";

  model.setHtml(html, true);
  assert.equal(model.text, "first\rsecond\r");

  model.setHtml(html, true, true);
  assert.equal(model.text, "first\rsecond");
  assert.equal(model.formats.length, "first\rsecond".length);
});

test("a long unterminated HTML tag ends the text at its opening bracket", () => {
  const model = new TextModel();
  model.setHtml("abc<" + "9".repeat(100_000), false);
  assert.equal(model.text, "abc");
});

test("link hit testing follows the visible line after a width change reduces the line count", () => {
  const field = placed(w.editText(3, "", 1000, 400, 0));
  field.wordWrap = true;
  field.model.setHtml("<a href='event:open'>a b c d e f g h i j k l</a>", true);
  field.scrollV = field.layout.lines.length;
  assert.ok(field.scrollV > 1);
  field.width = 500;
  assert.equal(field.layout.lines.length, 1);
  assert.equal(field.linkAt(4, 5), "event:open");
  assert.equal(field.linkAt(400, 5), "");
});

test("a long unbroken word wraps between its characters in time that grows with it, not its square", async () => {
  const { layoutText } = await import("../../../../packages/player/dist/text/layout.js");
  const { DEFAULT_FORMAT } = await import("../../../../packages/player/dist/text/text.js");
  const n = 64_000;
  const started = performance.now();
  const layout = layoutText({
    text: "x".repeat(n),
    formats: new Array(n).fill(DEFAULT_FORMAT),
    defaultFormat: DEFAULT_FORMAT,
    width: 60,
    wordWrap: true,
    embedFonts: false,
    fonts: null,
    input: false,
  });
  // Node's stand-in device font: 6 pixels a character at 12, 9 to the 56 pixels inside the gutters.
  assert.equal(layout.lines.length, Math.ceil(n / 9));
  assert.ok(layout.lines.every((line, i) => line.start === i * 9));
  // Some 40 ms; measured again for each line it took seconds.
  assert.ok(performance.now() - started < 2000);
});

test("a password field is laid out, and so drawn, as asterisks, in an embedded font too", async () => {
  const { TextObject } = await import("../../../../packages/player/dist/display/display.js");
  const { FontSet } = await import("../../../../packages/player/dist/text/fonts.js");
  const { readFont, tags } = await import("../../../../packages/format/dist/index.js");
  const bytes = w.font3({
    id: 1,
    name: "Probe",
    ascent: 800,
    descent: 200,
    glyphs: [
      { char: "a", advance: 500, boxes: [[0, -500, 400, 0]] },
      { char: "*", advance: 300, boxes: [[0, -500, 200, -300]] },
    ],
  });
  const fonts = new FontSet();
  fonts.add(
    readFont(bytes, { code: tags.DefineFont3, offset: 6, length: bytes.length - 6, long: true }),
  );
  const field = new TextObject(null);
  field.fonts = fonts;
  field.embedFonts = true;
  field.model.defaultFormat = { ...field.model.defaultFormat, font: "Probe", size: 20 };
  field.model.setText("aa");
  assert.equal(field.layout.width, 2 * 195);

  field.displayAsPassword = true;
  const chars = field.layout.lines[0].chars;
  assert.deepEqual(
    chars.map((c) => c.glyph?.code),
    [42, 42],
  );
  // 300 of 1024 at 20 pixels, 117 twips each, truncated.
  assert.equal(field.layout.width, 2 * 117);
});

test("an embedded field uses a same-name font with metrics when one was loaded earlier without them", async () => {
  const { TextObject } = await import("../../../../packages/player/dist/display/display.js");
  const { FontSet } = await import("../../../../packages/player/dist/text/fonts.js");
  const { readFont, tags } = await import("../../../../packages/format/dist/index.js");
  const bytes = w.font3({
    id: 1,
    name: "Menu",
    ascent: 800,
    descent: 200,
    glyphs: [{ char: "A", advance: 500, boxes: [[0, -500, 400, 0]] }],
  });
  const font = readFont(bytes, {
    code: tags.DefineFont3,
    offset: 6,
    length: bytes.length - 6,
    long: true,
  });
  const fonts = new FontSet();
  fonts.add({ ...font, layout: false });
  fonts.add(font);
  const field = new TextObject(null);
  field.fonts = fonts;
  field.embedFonts = true;
  field.model.defaultFormat = { ...field.model.defaultFormat, font: "Menu", size: 20 };
  field.model.setText("A");

  assert.equal(field.layout.width, 195);
  assert.equal(field.layout.lines[0].chars[0].glyph?.code, 65);
});

test("text a horizontal scroll moves past the gutter is clipped", async () => {
  const { TextObject } = await import("../../../../packages/player/dist/display/display.js");
  const field = new TextObject(null);
  field.model.setText("abc");
  const clip = () => {
    const omitted = omissions();
    fieldItems(field, omitted);
    return omitted.clip;
  };
  assert.equal(clip(), null);

  field.scrollH = 30;
  assert.ok(clip());
});

test("crossed inline ends keep the innermost format until it closes", () => {
  const model = new TextModel();
  model.setHtml("<b>a<i>b</b>c</i>d</b>e", true);
  assert.equal(model.text, "abcde");
  assert.deepEqual(
    model.formats.map((f) => [f.bold, f.italic]),
    [
      [true, false],
      [true, true],
      [true, true],
      [true, false],
      [false, false],
    ],
  );

  model.setHtml("<p align='right'>a<textformat indent='4'>b</p>c</textformat>d</p>e", true);
  assert.equal(model.text, "ab\rcde");
  assert.deepEqual(
    model.formats.map((f) => f.indent),
    [0, 4, 4, 4, 0, 0],
  );

  model.setHtml("<b>a<unknown>b</b>c</unknown>d", true, false, () => null);
  assert.deepEqual(
    model.formats.map((f) => f.bold),
    [true, true, false, false],
  );
});
