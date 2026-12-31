// How the renderer draws text: where a field clips what it lays out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TextObject } from "../../../../packages/player/dist/display/display.js";
import { DeviceGlyphs } from "../../../../packages/player/dist/scene/device-glyphs.js";
import {
  deviceRasterScale,
  deviceTextResolution,
  fieldItems,
  overruns,
} from "../../../../packages/player/dist/scene/text.js";
import { FontSet } from "../../../../packages/player/dist/text/fonts.js";
import { Textures } from "../../../../packages/render/dist/index.js";

test("blank, declined and incomplete glyphs alone keep neither a page nor font tables", () => {
  const glyphs = new DeviceGlyphs(new Textures());
  const state = glyphs as unknown as { page: Uint8Array; cells: Map<string, unknown> };
  let calls = 0;
  const provider = {
    measureText: (_font: string, char: string) => {
      calls++;
      return {
        width: 248,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: char === " " ? 0 : 248,
        actualBoundingBoxAscent: 248,
        actualBoundingBoxDescent: 0,
      };
    },
    rasterize: (_font: string, char: string) =>
      char === "A" ? null : char === "B" ? new Uint8Array(4) : new Uint8Array(250 * 250 * 4),
  };
  const font = "248px serif";
  for (let i = 0; i < 80; i++) {
    const key = `${i}:${font}`;
    assert.equal(glyphs.cell(provider, key, font, 0, " "), null);
    assert.equal(glyphs.cell(provider, key, font, 0, " "), null);
    assert.equal(glyphs.cell(provider, key, font, 1, i % 2 ? "A" : "B"), undefined);
  }

  // Reuse a blank in the same font. A new provider measures it itself.
  assert.equal(calls, 160);
  assert.equal(state.cells.size, 0);
  assert.equal(glyphs.rasterized, 0);
  assert.equal(glyphs.full, false);
  assert.equal(state.page.byteLength, 0);
  const first = glyphs.cell(provider, font, font, 0, "C");
  assert.ok(first);
  assert.deepEqual([first.x, first.y], [0, 0]);
  assert.equal(state.page.byteLength, 1024 * 256 * 4);
  assert.equal(state.cells.size, 1);
  assert.equal(glyphs.cell(provider, "other", font, 0, " "), null);
  assert.equal(glyphs.cell(provider, font, font, 0, "C"), first);
  assert.equal(state.cells.size, 1);

  glyphs.clear();
  assert.equal(state.cells.size, 0);
  assert.notEqual(glyphs.cell(provider, font, font, 0, "C"), first);
});

test("a full glyph page remains readable by both backends until the draw ends", () => {
  const textures = new Textures();
  textures.share(() => {});
  const glyphs = new DeviceGlyphs(textures);
  const pixels = new Uint8Array(256 * 256 * 4);
  const provider = {
    measureText: () => ({
      width: 254,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 254,
      actualBoundingBoxAscent: 254,
      actualBoundingBoxDescent: 0,
    }),
    rasterize: () => pixels,
  };
  const cell = (i: number) => glyphs.cell(provider, "font", "254px serif", 0, String(i));

  pixels[3] = 123;
  for (let i = 0; i < 64; i++) {
    assert.ok(cell(i));
  }
  const first = glyphs.texture();
  textures.use(first.id);
  textures.endFrame();
  glyphs.endDraw();

  // The GPU took the upload. A CPU pass still names the first
  // texture when a new character no longer fits beside the others.
  const data = textures.get(first.id);
  assert.ok(data);
  data.pixels = null;
  textures.use(first.id);
  pixels[3] = 45;
  assert.equal(cell(64), undefined);
  assert.equal(glyphs.full, true);
  assert.equal(glyphs.rollover(), true);
  assert.ok(cell(64));
  const next = glyphs.texture();
  textures.use(next.id);
  assert.notEqual(first.id, next.id);
  assert.equal(textures.read(first.id)?.pixels?.[3], 123);
  assert.equal(textures.read(next.id)?.pixels?.[3], 45);
  assert.equal(data.pixels, null);
  textures.endReads();

  // At most one extra page may be live, even when this one fills too.
  for (let i = 65; i < 128; i++) {
    assert.ok(cell(i));
  }
  assert.equal(cell(128), undefined);
  assert.equal(glyphs.rollover(), false);
  textures.executed();
  glyphs.endDraw();
  assert.equal(textures.alive(first), false);
  assert.equal(textures.alive(next), true);
  assert.equal(glyphs.full, false);
  assert.ok(cell(128));
});

test("device text resolves its largest stretch, including skew, reflection and screen pixels", () => {
  assert.equal(deviceTextResolution([1, 0, 0, 1], 1), 1);
  assert.equal(deviceTextResolution([3, 0, 0, 3], 1), 3);
  assert.equal(deviceTextResolution([1, 0, 0, -3], 2), 6);
  assert.equal(deviceTextResolution([1, 0, 2, 1], 1), Math.round((1 + Math.SQRT2) * 4096) / 4096);
  const angle = 0.2;
  assert.equal(
    deviceTextResolution([Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle)], 1),
    1,
  );
  assert.equal(deviceTextResolution([0.25, 0, 0, 0.25], 4), 1);
});

test("device text is placed at the scale it is shown, below a canvas pixel too, to a 4096th", () => {
  assert.equal(deviceTextResolution([1, 0, 0, 1], 0.9), 3686 / 4096);
  assert.equal(deviceTextResolution([1, 0, 0, 1], 1.95), 7987 / 4096);
  assert.equal(deviceTextResolution([0.5, 0, 0, 0.5], 1.5), 0.75);
  assert.equal(deviceTextResolution([0, 0, 0, 0], 1), 1 / 64);
});

test("device text caps magnification and rejects non-finite stretch without requesting huge textures", () => {
  assert.equal(deviceTextResolution([1000, 0, 0, 1000], 1), 8);
  assert.equal(deviceTextResolution([1000, 0, 0, 1000], 2), 16);
  assert.equal(deviceTextResolution([Number.POSITIVE_INFINITY, 0, 0, 1], 2), 2);
  assert.equal(deviceTextResolution([1, 0, 0, 1], Number.NaN), 1);
});

test("a device font is rasterized at its shown size to half a canvas pixel", () => {
  // 10 pixels shown at 0.9 are 9; at 0.92 and 0.88 still 9, as 9.2 and 8.8 round to it.
  assert.equal(deviceRasterScale(10, 0.9), 0.9);
  assert.equal(deviceRasterScale(10, 0.92), 0.9);
  assert.equal(deviceRasterScale(10, 0.88), 0.9);
  assert.equal(deviceRasterScale(10, 1.95), 1.95);
  assert.equal(deviceRasterScale(12, 1.95), 23.5 / 12);
  // A size of nothing, or a scale that rounds it to nothing, is rasterized as placed.
  assert.equal(deviceRasterScale(0, 1.5), 1.5);
  assert.equal(deviceRasterScale(10, 0.02), 0.02);
});

test("text a margin moves past its field's edge is clipped, though it is narrower than the field", () => {
  const field = { left: 0, top: 0, width: 100, height: 20 };
  // 30 pixels of text from an 80 pixel margin, past the 2 pixel gutter: out to 112.
  assert.equal(overruns(field, 82, 2, 30, 14), true);
  assert.equal(overruns(field, 2, 2, 30, 14), false);
  assert.equal(overruns(field, 2, -1, 30, 14), true);
});

test("text that only meets its field's edge, the field's size rounded off from twips, is not clipped", () => {
  // An autosized field of 1202 twips of text and its gutters: advanced text, thickened, had its
  // last glyph clipped by a rounding error of the field's width in pixels.
  const width = (1202 + 80) / 20;
  const inner = { left: 2, top: 2, width: width - 4, height: 20 };
  assert.equal(overruns(inner, 2, 2, 1202 / 20, 14), false);
  assert.equal(overruns(inner, 2, 2, 1203 / 20, 14), true);
});

test("device text resumes in a new run at a tab stop", () => {
  const field = new TextObject(null);
  field.model.defaultFormat = { ...field.model.defaultFormat, tabStops: [30] };
  field.model.setText("a\tb");
  const items = fieldItems(field, { advanced: false, clip: null, clipFrom: 0, clipTo: 0 });
  assert.deepEqual(
    items.filter((item) => item.kind === "device").map((item) => [item.text, item.x]),
    [
      ["a", 2],
      ["b", 32],
    ],
  );
});

test("a field lower than its device text's line is clipped only where ink is in the way", () => {
  // Arial 12 is 12+3 in Flash; ink a pixel below the baseline, but p's 2.5.
  const fonts = {
    measureText: (_font: string, text: string) => ({
      width: 6 * text.length,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 5,
      actualBoundingBoxAscent: 9,
      actualBoundingBoxDescent: text.includes("p") ? 2.5 : 0.2,
      fontBoundingBoxAscent: 11,
      fontBoundingBoxDescent: 3,
    }),
    rasterize: () => null,
  };
  const clips = (text: string, height: number, underline = false, width = 100) => {
    const field = new TextObject(null);
    field.fonts = new FontSet(fonts);
    field.width = width;
    field.height = height;
    field.model.defaultFormat = {
      ...field.model.defaultFormat,
      font: "Arial",
      size: 12,
      underline,
    };
    field.model.setText(text);
    const omitted = { advanced: false, clip: null, clipFrom: 0, clipTo: 0 };
    fieldItems(field, omitted);
    return omitted.clip !== null;
  };

  // The whole line inside the gutters, then a pixel too low for it.
  assert.equal(clips("count", 19), false);
  assert.equal(clips("tap", 19), false);
  assert.equal(clips("count", 18), false);
  assert.equal(clips("tap", 18), true);
  // Its ink and the pixel for its edges fill 14 to 15.2, which 18 leaves room for, 17 not.
  assert.equal(clips("count", 17), true);

  // A rule under it is a row of its own; wider text and shaped runs are clipped as before.
  assert.equal(clips("count", 18, true), true);
  assert.equal(clips("count count count count", 18), true);
  assert.equal(clips("cou\u0301nt", 18), true);

  // Ink the host does not measure may be anywhere.
  fonts.measureText = () => null as never;
  assert.equal(clips("ruled", 19), false);
  assert.equal(clips("ruled", 18), true);
});

test("what is selected is of one colour on its highlight, a line's leading in it where the selection goes on", () => {
  // As Flash Player 32 fills the rows of Arial 14, 16 pixels high and 6 of leading.
  const field = new TextObject(null);
  field.width = 120;
  field.height = 110;
  field.type = "input";
  field.multiline = true;
  field.model.defaultFormat = {
    ...field.model.defaultFormat,
    font: "Arial",
    size: 14,
    leading: 6,
    color: 0xff0000,
    underline: true,
  };
  field.model.setText("one two\rthree\r\rfour");
  const drawn = () => {
    const items = fieldItems(field, { advanced: false, clip: null, clipFrom: 0, clipTo: 0 });
    return {
      rows: items.flatMap((i) => (i.kind === "rect" ? [[i.y, i.height, i.color]] : [])),
      runs: items.flatMap((i) => (i.kind === "device" ? [[i.text, i.color]] : [])),
      rules: items.flatMap((i) => (i.kind === "underline" ? [i.color] : [])),
      first: items.find((i) => i.kind === "device"),
      kinds: items.map((i) => i.kind),
    };
  };
  const RED = 0xffff0000;
  const whole = [
    ["one two", RED],
    ["three", RED],
    ["four", RED],
  ];

  // Without the focus none shows, unless it is to show always.
  field.select(1, 12);
  assert.deepEqual([drawn().rows, drawn().runs], [[], whole]);
  field.alwaysShowSelection = true;
  const split = (ink: number) => [
    ["o", RED],
    ["ne two", ink],
    ["thre", ink],
    ["e", RED],
    ["four", RED],
  ];
  const rows = (fill: number) => [
    [2, 22, fill],
    [24, 16, fill],
  ];
  assert.deepEqual([drawn().rows, drawn().runs], [rows(0xff555555), split(0xffffffff)]);
  field.focused = true;
  assert.deepEqual([drawn().rows, drawn().runs], [rows(0xff000000), split(0xffffffff)]);
  // Its highlight is below the text, and a rule keeps its format's colour.
  assert.deepEqual(drawn().kinds.slice(0, 2), ["rect", "rect"]);
  assert.deepEqual(drawn().rules, [RED, RED, RED]);
  // Its runs are made once while the selection stands.
  assert.equal(drawn().first, drawn().first);
  field.airSelection = true;
  assert.deepEqual([drawn().rows, drawn().runs], [rows(0xffb5d5ff), split(0xff000000)]);
  field.airSelection = false;

  // To a line's end, its break selected; an empty line has nothing to fill; the last has no leading.
  field.select(0, 8);
  assert.deepEqual(drawn().rows, [[2, 22, 0xff000000]]);
  field.select(8, 19);
  assert.deepEqual(drawn().rows, [
    [24, 22, 0xff000000],
    [68, 16, 0xff000000],
  ]);
  // A field lower than its line cuts it off at the gutter.
  field.height = 12;
  field.scrollV = 1;
  field.select(0, 3);
  field.scrollV = 1;
  assert.deepEqual(drawn().rows, [[2, 8, 0xff000000]]);

  // A caret alone has the text's colour, where it shows and the field is selectable.
  field.height = 110;
  field.select(3, 3);
  assert.deepEqual([drawn().rows, drawn().runs], [[[2, 16, RED]], whole]);
  field.blinkCaret();
  assert.deepEqual(drawn().rows, []);
  field.select(4, 4);
  assert.deepEqual(drawn().rows, [[2, 16, RED]]);
  field.selectable = false;
  assert.deepEqual(drawn().rows, []);
});
