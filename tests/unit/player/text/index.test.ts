// What @swf2es/player/text gives of a text is what a field of the player's makes of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TextObject } from "../../../../packages/player/dist/display/display.js";
import {
  DEFAULT_FORMAT,
  GUTTER,
  layoutText,
  TWIPS,
} from "../../../../packages/player/dist/text/index.js";
import { maxScrollV } from "../../../../packages/player/dist/text/layout.js";

const text = "The first line, of some length\rand a second, which is longer than it";
const format = { ...DEFAULT_FORMAT, font: "_sans", size: 14, leading: 3 };

/** A field of the player's with the text, as big as told. */
function field(wordWrap: boolean, width: number, height: number): TextObject {
  const o = new TextObject(null);
  o.wordWrap = wordWrap;
  o.width = width;
  o.height = height;
  o.model.defaultFormat = format;
  o.model.setText(text);
  return o;
}

for (const wordWrap of [false, true]) {
  test(`a box of the layout's size and its gutters holds the text${wordWrap ? ", wrapped" : ""}`, () => {
    const layout = layoutText({
      text,
      formats: Array(text.length).fill(format),
      defaultFormat: format,
      width: 100,
      wordWrap,
      embedFonts: false,
      fonts: null,
      input: false,
    });
    assert.equal(layout.lines.length > 2, wordWrap);
    const width = wordWrap ? 100 : (layout.width + 2 * GUTTER) / TWIPS;
    const height = (layout.height + 2 * GUTTER) / TWIPS;

    const fitted = field(wordWrap, 100, 100);
    fitted.autoSize = "left";
    fitted.fit();
    assert.deepEqual([fitted.width, fitted.height], [width, height]);

    const fixed = field(wordWrap, width, height);
    assert.equal(maxScrollV(fixed), 1);
    fixed.height = height - 1 / TWIPS;
    assert.ok(maxScrollV(fixed) > 1, "a twip less does not");
  });
}
