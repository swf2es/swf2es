// Static text's glyphs placed, and its text as StaticText.text reads it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFont, readStaticText, readSwf } from "../../../../packages/format/dist/index.js";
import type {
  Character,
  StaticTextCharacter,
} from "../../../../packages/player/dist/display/timeline.js";
import { hitsGlyph, placeGlyphs } from "../../../../packages/player/dist/text/static.js";
import { probeFont } from "../../../player/cases.ts";
import * as w from "../../../swf-writer.ts";

/** The text's character, and the SWF's characters with Probe, whose glyphs are " ", "W", "a", "b", "c". */
function read(records: w.TextRecordSpec[]): [StaticTextCharacter, Map<number, Character>] {
  const swf = readSwf(
    w.swf({
      width: 100,
      height: 50,
      frameRate: 12,
      frameCount: 1,
      tags: [w.staticText({ id: 1, bounds: [0, 100, 0, 100], records }), probeFont(5)],
    }),
  );
  const definition = readStaticText(swf.bytes, swf.tags[0]);
  const font = readFont(swf.bytes, swf.tags[1]);
  const characters = new Map<number, Character>([
    [5, { type: "font", id: 5, name: font.name, bold: false, italic: false, font }],
  ]);
  return [{ type: "static", id: 1, definition }, characters];
}

test("a record keeps the font, height, colour and pen of the one before, and advances the pen", () => {
  const [text, characters] = read([
    {
      font: 5,
      height: 400,
      color: 0x0000cc,
      x: 10,
      y: 20,
      glyphs: [
        [2, 300],
        [3, 100],
      ],
    },
    { y: 600, glyphs: [[1, 50]] },
  ]);
  const { glyphs, text: chars } = placeGlyphs(text, characters);
  assert.equal(chars, "ab\nW");
  assert.deepEqual(
    glyphs.map((g) => [String.fromCharCode(g.glyph.code), g.x, g.y, g.height, g.color]),
    [
      ["a", 10, 20, 400, 0xff0000cc],
      ["b", 310, 20, 400, 0xff0000cc],
      ["W", 410, 600, 400, 0xff0000cc],
    ],
  );
});

test("its text is null where a glyph has no font or one the SWF lacks, or where there are none", () => {
  const text = (records: w.TextRecordSpec[]) => placeGlyphs(...read(records)).text;
  assert.equal(text([{ glyphs: [[2, 0]] }, { font: 5, height: 100, glyphs: [[3, 0]] }]), null);
  assert.equal(text([{ font: 9, height: 100, glyphs: [[2, 0]] }]), null);
  assert.equal(text([{ font: 5, height: 100, glyphs: [] }]), null);
  assert.equal(
    text([
      {
        font: 5,
        height: 0,
        glyphs: [
          [4, 0],
          [0, 0],
        ],
      },
    ]),
    "c ",
  );

  const [, characters] = read([]);
  const missing = read([
    { font: 9, height: 100, glyphs: [[2, 0]] },
    { font: 5, glyphs: [[3, 0]] },
  ]);
  assert.deepEqual(
    placeGlyphs(missing[0], characters).glyphs.map((g) => String.fromCharCode(g.glyph.code)),
    ["b"],
  );
});

test("a legacy font without a character table draws and advances its glyphs but has null text", () => {
  const [text, characters] = read([
    {
      font: 5,
      height: 400,
      color: 0x00ff00,
      glyphs: [
        [2, 300],
        [3, 200],
      ],
    },
  ]);
  const font = characters.get(5);
  assert.ok(font?.type === "font");
  font.font.glyphs[2].code = -1;
  font.font.glyphs[3].code = -1;
  const placed = placeGlyphs(text, characters);
  assert.equal(placed.text, null);
  assert.equal(placed.glyphs.length, 2);
  assert.deepEqual(
    placed.glyphs.map((g) => g.x),
    [0, 300],
  );
  assert.ok(placed.glyphs.every((g) => g.glyph.records.length > 0));
});

test("a record on the same line adds no line feed; one on another line does, by the rule adl showed going down", () => {
  const text = (records: w.TextRecordSpec[]) => placeGlyphs(...read(records)).text;
  assert.equal(
    text([
      { font: 5, height: 100, y: 0, glyphs: [[2, 50]] },
      { x: 400, glyphs: [[3, 0]] },
    ]),
    "ab",
  );
  assert.equal(
    text([
      { font: 5, height: 100, y: 0, glyphs: [[2, 0]] },
      { y: 600, glyphs: [] },
      { y: 1200, glyphs: [[3, 0]] },
      { y: 0, glyphs: [[4, 0]] },
    ]),
    "a\nb\nc",
  );
});

test("a text that sets no colour is transparent, and a glyph past its font moves no pen", () => {
  const { glyphs, text } = placeGlyphs(
    ...read([
      {
        font: 5,
        height: 400,
        glyphs: [
          [2, 300],
          [40, 600],
          [3, 0],
        ],
      },
    ]),
  );
  assert.equal(text, null);
  assert.deepEqual(
    glyphs.map((g) => [String.fromCharCode(g.glyph.code), g.x, g.color]),
    [
      ["a", 0, 0],
      ["b", 300, 0],
    ],
  );
});

test("a glyph is hit by the non-zero rule, a contour in another of its direction leaving no hole", () => {
  const box = (at: number, size: number): [number, number][] => [
    [at, -at],
    [at + size, -at],
    [at + size, -at - size],
    [at, -at - size],
  ];
  const glyph = (char: string, inner: [number, number][]) => ({
    char,
    advance: 1024,
    boxes: [],
    contours: [box(0, 1024), inner],
  });
  const swf = readSwf(
    w.swf({
      width: 40,
      height: 20,
      frameCount: 1,
      tags: [
        w.staticText({
          id: 1,
          bounds: [0, 800, 0, 400],
          records: [
            {
              font: 5,
              height: 400,
              color: 0,
              x: 0,
              y: 400,
              glyphs: [
                [0, 400],
                [1, 400],
              ],
            },
          ],
        }),
        w.font3({
          id: 5,
          name: "Wound",
          ascent: 1024,
          descent: 0,
          glyphs: [glyph("a", box(256, 512)), glyph("b", box(256, 512).reverse())],
        }),
      ],
    }),
  );
  const text: StaticTextCharacter = {
    type: "static",
    id: 1,
    definition: readStaticText(swf.bytes, swf.tags[0]),
  };
  const font = readFont(swf.bytes, swf.tags[1]);
  const { glyphs } = placeGlyphs(
    text,
    new Map([[5, { type: "font", id: 5, name: "Wound", bold: false, italic: false, font }]]),
  );
  // In the first glyph's ring and middle, then in the second's.
  assert.deepEqual(
    [2, 10, 22, 30].map((x) => hitsGlyph(text, glyphs, x, 10)),
    [true, true, true, false],
  );
});
